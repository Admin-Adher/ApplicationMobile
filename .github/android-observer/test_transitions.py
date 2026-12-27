"""Simulate unstable Android accessibility trees with both real selector hooks."""
from copy import deepcopy
from types import SimpleNamespace
import os
import unittest
from unittest.mock import patch
import device_reader as dr
import run
import test_direct as ui
import test_hooks as hooks


class Transition(hooks.Harness):
    def __init__(self,phase='reader',label='Fermer',button=True,iterations=1,start=1):
        super().__init__()
        self.target=phase
        self.label=label
        self.button=button
        self.iterations=iterations
        self.first=start
        self.observed=0
        self.frames=0
        self.unsafe_taps=[]
        self.unstable=False
    def ui(self):
        snap=deepcopy(super().ui())
        phase=self.page
        if self.frames and phase=='result': phase='closing_reader'
        if self.frames and phase=='picker': phase='closing_picker'
        self.unstable=False
        if phase==self.target:
            self.observed+=1
            if self.first<=self.observed<self.first+self.iterations:
                self.unstable=True
                extra=ui.ui(ui.node(self.label,self.button))
                snap.nodes.extend(extra.nodes)
                snap.alltexts.update(extra.alltexts)
        return snap
    def click(self,n):
        if self.unstable: self.unsafe_taps.append(n.labels[0])
        super().click(n)
    def frame(self):
        if self.unstable: raise AssertionError('ambiguous capture')
        self.frames+=1
        return super().frame()


class Regression(unittest.TestCase):
    passage=hooks.Hooks.passage
    def test_delayed_transition(self):
        for phase,label,button,start in [
              ('reader','Fermer',True,1),('reader',dr.OPEN,False,1),('reader',dr.EXPLAIN,True,1),
              ('reader',dr.EXPLORE,True,2),('explore',dr.COMPARE,True,1),
              ('selectB',dr.COMPARE,False,1),('result','En commun · 3',False,1),
              ('result',dr.joined('B',ui.B.label,'Page 1'),False,1),
              ('closing_reader','Fermer',True,3),('closing_picker','Fermer',True,1)]:
            with self.subTest(phase=phase,label=label):
                d=Transition(phase,label,button,3,start)
                rc,events,r=self.passage(d)
                self.assertEqual(rc,6,r)  # UI-only simulations cannot establish live overlap.
                self.assertFalse(r['verified_v3'])
                self.assertTrue(r['ui_valid'] and r['returned'])
                self.assertEqual(d.unsafe_taps,[])
                self.assertEqual(r['ambiguous_frames'],3)
                self.assertEqual(r['open_start_epoch_ms'],d.clicks[1][1])
                self.assertEqual(r['open_total_ms'],r['reader_to_explore_ms'])
                self.assertEqual([x[0] for x in d.taps],
                    [dr.PICK,ui.DIRECT,dr.EXPLORE,dr.COMPARE,ui.B.label,'Fermer','Fermer'])
                self.assertEqual(d.frames,1)
                if phase=='reader':self.assertGreaterEqual(r['open_total_ms'],1390)
                if phase=='result':self.assertGreaterEqual(r['compare_ms'],610)
    def test_over_budget_is_never_subtracted(self):
        d=Transition(iterations=31)
        rc,events,r=self.passage(d)
        self.assertEqual(rc,6)
        self.assertTrue(r['ui_complete'])
        self.assertFalse(r['timings_within_budget'])
        self.assertGreater(r['open_total_ms'],5000)
        self.assertEqual(r['ambiguous_frames'],31)
    def test_persistent_last_does_not_close_or_pass(self):
        for phase,label,button,closes in [('reader',dr.OPEN,False,0),('reader','Fermer',True,0),
                ('explore',dr.COMPARE,True,0),('result','En commun · 3',False,0),
                ('closing_reader','Fermer',True,0),('closing_picker','Fermer',True,1)]:
            with self.subTest(phase=phase,label=label):
                d=Transition(phase,label,button,10000)
                rc,events,r=self.passage(d)
                self.assertEqual(rc,6,r)
                self.assertIn(r['error'],dr.AMBIGUOUS)
                self.assertFalse(r['ui_complete'] or r['returned'] or r['ui_valid'])
                self.assertGreater(r['ambiguous_frames'],1)
                self.assertEqual(d.unsafe_taps,[])
                self.assertEqual([t[0] for t in d.taps].count('Fermer'),closes)
                self.assertEqual(d.stops,1)
                self.assertEqual(events[-1],dict(stage='completed',misses=1))
                if phase in ('reader','explore'):
                    self.assertGreaterEqual(r['open_until_error_ms'],45000)
                    self.assertGreater(r['open_checks'],1)
                if phase=='result':self.assertEqual(d.frames,0)
    def test_first_ui_failure_continues_after_force_stop(self):
        d=Transition(iterations=10000)
        original=dr.run_one
        def row(device,site,a,b,index,timeout):
            if index==2:
                self.assertGreaterEqual(d.stops,1)
                self.assertEqual(d.restarts,1)
                return dict(index=2,against=a.against,ui_complete=False,ui_valid=False,
                            returned=False,error='missing_a_row',timings_within_budget=False)
            return original(device,site,a,b,index,timeout)
        with patch.object(dr,'run_one',row):
            rc,events,r=self.passage(d,order='1,2')
        self.assertEqual(rc,6)
        self.assertEqual(r['error'],'ambiguous_control')
        self.assertEqual([e['row']['index'] for e in events if e['stage']=='observation'],[1,2])
        self.assertEqual(events[-1]['misses'],2)
        self.assertEqual([t[0] for t in d.taps],[dr.PICK,ui.DIRECT])
    def test_refusal_session_site(self):
        for message,code in [('Action indisponible pour ce chantier ou ce profil.','forbidden'),
                             ('Reconnectez-vous au chantier.','session_lost'),
                             ('Session expirée','session_expired'),('Other','wrong_site')]:
            with self.subTest(code=code):
                d=Transition('reader',message,False)
                d.wrongsite=code=='wrong_site'
                rc,events,r=self.passage(d,order='1,2')
                self.assertEqual(rc,3,r)
                self.assertEqual(r['error'],code)
                self.assertEqual(r.get('session_trigger'),'reconnect_exact' if code=='session_lost' else None)
                self.assertFalse(r['returned'])
                self.assertEqual(d.unsafe_taps,[])
                self.assertEqual(d.restarts,0)
    def test_loss_is_immediate_and_only_observation_gets_a_closed_code(self):
        reconnect='Reconnectez-vous au chantier.'
        for phase,label,trigger,start in [
                ('explore','PRIVATE_FIXTURE '+reconnect,'reconnect_suffix',1),
                ('explore','Connexion','login_pair',1),
                ('closing_reader',reconnect,'reconnect_exact',3)]:
            with self.subTest(phase=phase,trigger=trigger):
                class Loss(Transition):
                    def ui(self):
                        snap=super().ui()
                        if self.unstable and self.label=='Connexion':
                            extra=ui.ui(ui.node('Se connecter',True))
                            snap.nodes.extend(extra.nodes)
                            snap.alltexts.update(extra.alltexts)
                        return snap
                d=Loss(phase,label,False,start=start)
                rc,events,r=self.passage(d,order='1,2')
                self.assertEqual(rc,3)
                self.assertEqual(r['error'],'session_lost')
                self.assertEqual(r['session_trigger'],trigger)
                self.assertEqual(r['phase'],'return' if phase=='closing_reader' else 'open_a')
                self.assertFalse(r['returned'] or r['verified_v3'] or r['ok'])
                self.assertEqual(d.observed,start)
                self.assertEqual((d.unsafe_taps,d.restarts,d.stops),([],0,0))
                self.assertNotIn('PRIVATE_FIXTURE',str(events))
                self.assertEqual([e['stage'] for e in events if 'session_trigger' in str(e)],['observation'])
        self.assertEqual(dr.session_diagnostic(dr.SessionLost('PRIVATE_FIXTURE')), {})
    def test_session_loss_before_first_tap_never_logs_the_message_or_rereads(self):
        for suffix,trigger in [('', 'reconnect_exact'),(' PRIVATE_FIXTURE','reconnect_prefix')]:
            with self.subTest(trigger=trigger):
                d=hooks.Harness()
                xml='<hierarchy>'+ui.node('Reconnectez-vous au chantier.'+suffix)+'</hierarchy>'
                d.fast.dump_hierarchy=lambda **kw:xml
                rc,events,r=self.passage(d,order='1,2',login=lambda dev,*args:dr._login_view(dev))
                self.assertEqual(rc,2)
                self.assertEqual((r['index'],r['phase'],r['error'],r['session_trigger']),
                                 (1,'access','session_lost',trigger))
                self.assertFalse(r['ok'] or r['verified_v3'] or r['ui_complete'])
                self.assertEqual((d.dumps,d.restarts,d.taps),(0,0,[]))
                self.assertNotIn('PRIVATE_FIXTURE',str(events))
                self.assertEqual([e['stage'] for e in events if 'session_trigger' in str(e)],['observation'])
    def test_restored_login_form_after_restart_stops_without_another_attempt(self):
        d=hooks.Harness()
        def field(y,password):
            return ui.node('',box=(40,y,400,y+60)).replace('/>',
                f' class="android.widget.EditText" password="{password}"/>')
        xml='<hierarchy>'+ui.node('Connexion')+field(210,'false')+field(300,'true')+'</hierarchy>'
        d.fast.dump_hierarchy=lambda **kw:xml
        rc,events,first=self.passage(d,order='1,2,3',resume=dr.resume_after_restart)
        self.assertEqual(rc,2)
        self.assertEqual(d.restarts,1)
        self.assertNotIn('session_trigger',first)
        rows=[e['row'] for e in events if e['stage']=='observation']
        self.assertEqual([r['index'] for r in rows],[1,2])
        self.assertEqual(rows[1]['session_trigger'],'login_form')
        self.assertFalse(rows[1]['verified_v3'] or rows[1]['ok'])
        self.assertEqual([e['stage'] for e in events if 'session_trigger' in str(e)],['observation'])
    def test_third_read_error_stops(self):
        d=hooks.Harness()
        def row(device,site,a,b,index,timeout):
            return dict(index=index,against=a.against,ui_complete=False,ui_valid=False,returned=False,
                        error='read_failed' if index%2 else 'compare_read_failed',timings_within_budget=False)
        with patch.object(dr,'run_one',row):
            rc,events,r=self.passage(d,order='1,2,3,4')
        self.assertEqual(rc,7)
        self.assertEqual(d.restarts,2)
        self.assertEqual(events[-1],dict(stage='service_read_unavailable',index=3))
    def test_no_restart_while_pid_exists(self):
        d=hooks.Harness()
        with patch.dict(os.environ,BUILD='candidate',GITHUB_ACTIONS='true'),patch.object(
                run.subprocess,'run',return_value=SimpleNamespace(stdout=b'999',returncode=0)):
            with self.assertRaisesRegex(dr.Stop,'process_not_stopped'): run.stop_process(d)
        self.assertEqual(d.restarts,0)


if __name__=='__main__':unittest.main()
