"""Simulate the complete driver including filter, background, relaunch and final tap."""
from types import SimpleNamespace
import os
import unittest
from unittest.mock import patch
import device_reader as dr
import device_filter, device_resume, run
import test_direct as mockui

SPEC={'site':mockui.SITE,'plans':[dict(name=mockui.A.name,building='Tour',level='RDC',revision='R2',against=3),
                                dict(name='Different'),dict(name='B')]+[dict(name=f'Sheet {i}') for i in range(32)]}


class Input:
    count=1
    def __init__(self):
        self.queries=[]
    def __call__(self,**selection):
        assert selection==dict(packageName=dr.PKG,className='android.widget.EditText')
        return self
    def set_text(self,value,timeout=0):
        self.queries.append(value)
    def get_text(self,timeout=0):
        return self.queries[-1]


class Harness(mockui.Drive):
    def __init__(self,mode='normal'):
        super().__init__()
        self.mode=mode
        self.fast=Input()
        self.taps=[]
        self.homes=[]
        self.resumed=0
        self.post_wake=0
        self.stops=0
        self.restarts=0
    def call(self,*args):
        if args==('get-serialno',):return b'emulator-5554'
        if args==('shell','getprop','ro.kernel.qemu'):return b'1'
        if args==('shell','pidof','-s',dr.PKG):return b'999'
        if args==('shell','input','keyevent','KEYCODE_HOME'):
            self.homes.append(self.page)
            return b''
        if args==('shell','am','force-stop',dr.PKG):
            self.stops+=1
            return b''
        if args[:3]==('shell','am','start'):
            if '-f' not in args:
                assert self.stops>0
                self.restarts+=1
                self.resumed=0
                self.page='nav'
                return b''
            self.resumed+=1
            return b''
        if args in [('logcat','-c'),('shell','svc','power','stayon','true')]:return b''
        raise AssertionError('unexpected command')
    def ui(self):
        if self.page=='picker' and not self.resumed:
            self.picker=mockui.pbuttons()
            if self.mode!='scanner':
                self.picker.one(dr.PSEARCH).kind='android.widget.EditText'
        if self.page=='picker' and self.resumed==1:
            self.post_wake+=1
            kw=dict(loc=(542,308,680,416),x=52)
            if self.mode=='missing':kw.update(action='Lire')
            if self.mode=='missing_classic':kw.update(regular='Wrong')
            if self.mode=='duplicate':kw.update(extra=mockui.node(mockui.DIRECT,True))
            if self.mode=='unaligned':kw.update(loc=(542,467,680,550))
            if self.mode=='shift_first' and self.post_wake==1:kw.update(x=45)
            if self.mode=='shift_read' and self.post_wake==1:kw.update(loc=(530,298,685,412))
            if self.mode=='last_frame' and self.post_wake>=3:kw.update(loc=(539,300,684,418))
            self.picker=mockui.pbuttons(**kw)
            if self.mode=='missing_title':
                self.picker.nodes.remove(self.picker.title(dr.PICK))
            if self.mode=='missing_search':
                self.picker.nodes.remove(self.picker.one(dr.PSEARCH))
        return super().ui()
    def click(self,n):
        self.taps.append((n.labels[0],n.box,self.resumed,self.post_wake))
        super().click(n)
        if self.mode=='tap_ignored' and n.istext(mockui.DIRECT):
            self.page='picker'


class Hooks(unittest.TestCase):
    def passage(self,d,direct=True,order='1',login=None,resume=None):
        stream=[]
        def command(args,**kw):
            if 'logcat' in args and '-d' in args and getattr(d,'trace',None):
                self.assertIn('--pid=999',args)
                return SimpleNamespace(stdout=d.trace(d.restarts),returncode=0)
            return SimpleNamespace(stdout=b'',returncode=1)
        with patch.object(dr,'DIRECT_READER',direct),patch.object(dr,'CLOCK',lambda:d.now), \
             patch.object(dr,'epoch',lambda:round(d.now*1000)),patch.object(dr.time,'sleep',d.track), \
             patch.object(dr.time,'monotonic',lambda:d.now),patch.dict(os.environ,PLAN_ORDER=order,BUILD='candidate',GITHUB_ACTIONS='true'), \
             patch.object(run,'confirm',return_value=(None,None,SPEC)) as registration, \
             patch.object(dr,'Device',return_value=d),patch.object(dr,'login',return_value={},side_effect=login), \
             patch.object(dr,'resume_after_restart',return_value={},side_effect=resume), \
             patch.object(run,'emit',side_effect=lambda **x:stream.append(x)), \
             patch.object(run.subprocess,'run',side_effect=command), \
             patch.object(run.urllib.request,'urlopen',side_effect=AssertionError('forbidden network')):
            if not direct:
                with self.assertRaisesRegex(dr.Stop,'direct_mode_required'):run.main()
                self.assertFalse(registration.called)
                return
            rc=run.main()
            self.assertTrue(dr._selector_filter_installed)
            self.assertTrue(dr._wake_hook)
            self.assertEqual(dr.find_row.__name__,'before_tap')
            self.assertIs(dr.find_row.__globals__,device_resume.__dict__)
            self.assertIs(dict(zip(dr.find_row.__code__.co_freevars,
                          (v.cell_contents for v in dr.find_row.__closure__)))['original'].__globals__,
                          device_filter.__dict__)
            return rc,stream,next(e['row'] for e in stream if e['stage']=='observation')
    def test_filter_resume_and_final_click(self):
        for mode in ('normal','scanner','shift_read','shift_first'):
            with self.subTest(mode=mode):
                d=Harness(mode)
                rc,stream,r=self.passage(d)
                self.assertEqual(rc,6,r)  # UI-only simulations cannot establish live overlap.
                self.assertFalse(r['verified_v3'])
                self.assertTrue(r['direct'] and r['ui_valid'])
                self.assertEqual(d.homes,['picker','selectB'])
                self.assertEqual(d.taps[1][:3],(mockui.DIRECT,(542,308,680,416),1))
                self.assertEqual(d.taps[1][3],4 if mode.startswith('shift_') else 3)
                self.assertEqual(d.fast.queries,[] if mode=='scanner' else [mockui.A.name])
                self.assertNotIn(mockui.CLASSIC,[x[0] for x in d.taps])
                self.assertEqual(r['open_start_epoch_ms'],r['reader_start_epoch_ms'])
                self.assertEqual(r['selection_ms'],0)
                self.assertEqual(r['open_start_epoch_ms'],d.clicks[1][1])
                self.assertGreaterEqual(r['open_ms'],720)
                self.assertEqual(d.page,'nav')
                self.assertEqual([x[0] for x in d.taps[-2:]],['Fermer','Fermer'])
                self.assertEqual(stream[-1]['stage'],'completed')
    def test_refuse_any_reversion(self):
        for mode in ('missing','missing_classic','duplicate','unaligned','missing_title','missing_search','last_frame','tap_ignored'):
            with self.subTest(mode=mode):
                d=Harness(mode)
                rc,stream,r=self.passage(d)
                self.assertEqual(rc,6,r)
                self.assertEqual([e['stage'] for e in stream][-5:],['observation','timeline','ui_check','direct_reader_unavailable','completed'])
                self.assertEqual(d.stops,1)
                self.assertFalse(r['ui_valid'])
                self.assertNotIn(mockui.CLASSIC,[t[0] for t in d.taps])
                if mode!='tap_ignored':self.assertEqual([t[0] for t in d.taps],[dr.PICK])
                else:self.assertEqual(r['error'],'open_timeout')
    def test_no_direct_env(self):
        self.passage(Harness(),False)
    def test_old_hook_cannot_tap(self):
        d=Harness()
        with patch.object(dr,'DIRECT_READER',True),patch.object(dr,'CLOCK',lambda:d.now), \
             patch.object(dr.time,'sleep',d.track),patch.object(dr,'find_row',lambda d,s,second:dr.pick_match(s,second)(d.ui())):
            r=dr.run_one(d,mockui.SITE,mockui.A,mockui.B,1,45)
            self.assertEqual(r['error'],'wrong_direct_button')
            self.assertEqual([t[0] for t in d.taps],[dr.PICK])

if __name__=='__main__':
    unittest.main()
