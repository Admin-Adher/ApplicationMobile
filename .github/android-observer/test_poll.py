"""Simulate delayed frames, real selectors and the optional logcat signal offline."""
import os
from types import SimpleNamespace
import unittest
from unittest.mock import patch, Mock
import device_reader as dr
import run
import test_direct as ui
import test_hooks as hooks

def mark(name):
    return b'BT_TEST_CLOCK_'+name+b'_1798330000000\n'

class Delayed(hooks.Harness):
    def __init__(self,delay=4.12):
        super().__init__()
        self.adb=['adb','-s','emulator-5554']
        self.ready=0
        self.delay=delay
        self.scheduled=[]
        self.tap_total=.03
        self.arrivals=[]
        self.snapshots=0
    def click(self,n):
        super().click(n)
        if self.page in ('reader','result'):
            self.ready=self.now+self.delay
            event=b'decoded' if self.page=='reader' else b'second'
            self.scheduled=[(self.now,mark(b'fetch')),(self.ready,mark(b'headers')+mark(event))]
            self.arrivals.append(self.ready)
    def ui(self):
        if self.page in ('reader','result') and self.now<self.ready:
            self.dumps+=1
            self.last_dump=.16
            self.track(self.last_dump)
            self.observed_s+=self.last_dump
            self.peak_dump=max(self.last_dump,self.peak_dump)
            return ui.reader(ui.node('Ouverture du plan…'))
        return super().ui()
    def frame(self):
        self.snapshots+=1
        return super().frame()
    def select(self,read,_,__,delay):
        if self.scheduled and self.scheduled[0][0]<=self.now+delay:
            self.track(max(0,self.scheduled[0][0]-self.now))
            return read,[],[]
        self.track(delay)
        return [],[],[]
    def read(self,fd,size):
        return self.scheduled.pop(0)[1]

class Poll(unittest.TestCase):
    passage=hooks.Hooks.passage
    def exercise(self,d,count=1,support=True):
        plans=[dict(name='Sheet %02d'%i,building='Tour',level='RDC',revision='R2',detail='')
               for i in range(1,36)]
        orig=dr.run_one
        buttons=ui.pbuttons
        def row(device,site,a,b,index,timeout):
            direct=dr.joined(dr.OPEN,a.picker)
            regular=a.picker+', 2 réserves ouvertes'
            def current(**kw):
                kw.setdefault('regular',regular)
                kw.setdefault('action',direct)
                return buttons(**kw)
            with patch.multiple(ui,A=a,B=b,DIRECT=direct,CLASSIC=regular,pbuttons=current):
                return orig(device,site,a,b,index,timeout)
        with patch.object(hooks,'SPEC',{'site':ui.SITE,'plans':plans}), \
             patch.object(dr,'run_one',row),patch.object(run.select,'select',side_effect=d.select), \
             patch.object(run.os,'read',side_effect=d.read),patch.object(run.subprocess,'Popen') as proc:
            if not support: proc.side_effect=OSError('unavailable')
            rc,events,_=self.passage(d,order=','.join(str(i) for i in range(1,count+1)))
            records=[e['row'] for e in events if e['stage']=='observation']
            self.assertEqual(len(records),count)
            self.assertEqual([e['index'] for e in events if e['stage']=='timeline'],list(range(1,count+1)))
            self.assertEqual(proc.call_count,count)
            self.assertIn('--pid=999',proc.call_args.args[0])
            self.assertEqual(proc.return_value.terminate.call_count,count if support else 0)
            return rc,records
    def test_thirty_five_cold_processes(self):
        d=Delayed()
        rc,rows=self.exercise(d,35)
        self.assertEqual(rc,6)  # A full set of mocked UI events alone cannot pass.
        self.assertEqual((d.restarts,d.snapshots,len(d.homes)),(34,35,70))
        for i,r in enumerate(rows):
            self.assertEqual((r['index'],r['against']),(i+1,(i+1)%35+1))
            self.assertTrue(r['ui_valid'] and r['returned'])
            self.assertFalse(r['ok'] or r['under_5s'] or r['signal_fallback'])
            self.assertEqual(r['signal_wakes'],2)
            self.assertEqual(r['capture_checks'],1)
            self.assertEqual(r['open_start_epoch_ms'],d.clicks[7*i+1][1])
            self.assertGreaterEqual(r['reader_end_epoch_ms'],round(d.arrivals[2*i]*1000))
            self.assertGreaterEqual(r['compare_end_epoch_ms'],round(d.arrivals[2*i+1]*1000)+110)
    def test_less_work_preserving_elapsed_time(self):
        _,normal=self.exercise(Delayed(),support=False)
        _,live=self.exercise(Delayed())
        self.assertTrue(normal[0]['signal_fallback'])
        for action,timer in [('open','open_total_ms'),('compare','compare_ms')]:
            key=action+'_checks'
            self.assertLess(live[0][key],normal[0][key])
            self.assertGreaterEqual(live[0][timer],4120)
    def test_timeout_budget_never_forgiven(self):
        rc,rows=self.exercise(Delayed(5.1))
        self.assertEqual(rc,6)
        self.assertGreaterEqual(rows[0]['open_total_ms'],5100)
        self.assertGreaterEqual(rows[0]['compare_ms'],5100)
        self.assertFalse(rows[0]['timings_within_budget'])
    def test_marker_never_grants_access_or_replaces_pixels(self):
        for flag,expected in [('wrongsite','wrong_site'),('empty','missing_drawing')]:
            d=Delayed(.51)
            setattr(d,flag,True)
            rc,rows=self.exercise(d)
            self.assertEqual(rows[0]['error'],expected)
            self.assertFalse(rows[0]['ui_valid'])
            self.assertNotEqual(rc,0)
    def test_split_markers_and_unrelated_events(self):
        signal=run.RenderSignal(SimpleNamespace())
        self.assertFalse(signal.consume(b'other\n'+mark(b'fetch'),'open_timeout'))
        self.assertTrue(signal.inflight)
        self.assertFalse(signal.consume(mark(b'panel')+mark(b'decoded')[:17],'open_timeout'))
        self.assertFalse(signal.inflight)
        self.assertTrue(signal.consume(mark(b'decoded')[17:],'open_timeout'))
        self.assertFalse(signal.consume(mark(b'decoded')[:-2]+b'\n','open_timeout'))
        self.assertFalse(signal.consume(mark(b'decoded'),'compare_timeout'))
        self.assertTrue(signal.consume(mark(b'elements'),'explore_not_ready'))
        self.assertTrue(signal.consume(mark(b'panel'),'compare_timeout'))
    def test_ineligible_targets(self):
        d=Delayed()
        with patch.object(run.subprocess,'Popen') as proc,patch.object(dr,'DIRECT_READER',True), \
             patch.dict(os.environ,BUILD='candidate',GITHUB_ACTIONS='true'):
            d.adb=['adb','-s','other']
            self.assertIsNone(run.RenderSignal(d).proc)
            d.adb=['adb','-s','emulator-5554']
            for key in ('BUILD','GITHUB_ACTIONS'):
                with patch.dict(os.environ,{key:'no'}):
                    self.assertIsNone(run.RenderSignal(d).proc)
            with patch.object(d,'call',return_value=b'12 34'):
                with self.assertRaisesRegex(dr.Stop,'wrong_process'):run.RenderSignal(d)
            proc.assert_not_called()
    def test_eof_falls_back_and_cleans_up(self):
        d=Delayed()
        signal=run.RenderSignal(SimpleNamespace())
        p=signal.proc=Mock()
        with patch.object(dr,'CLOCK',lambda:d.now),patch.object(run.time,'sleep',d.track), \
             patch.object(run.select,'select',return_value=([1],[],[])),patch.object(run.os,'read',return_value=b''):
            signal.pause('open_timeout',.1,.4,10)
            signal.close()
        self.assertTrue(signal.failed)
        self.assertAlmostEqual(d.now,5.1)
        p.terminate.assert_called_once()
        p.stdout.close.assert_called_once()
    def test_deadline_and_ambiguous_checks(self):
        d=Delayed()
        d.render_signal=signal=run.RenderSignal(SimpleNamespace())
        signal.proc=Mock()
        signal.inflight=True
        with patch.object(dr,'CLOCK',lambda:d.now),patch.object(run.time,'sleep',d.track), \
             patch.object(run.select,'select',side_effect=d.select):
            dr.pause_pending(d)
            self.assertEqual(signal.waits,0)
            dr.pause_pending(d,'open_timeout',5.17)
        self.assertAlmostEqual(d.now,5.17)

if __name__=='__main__':unittest.main()
