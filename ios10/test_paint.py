"""Local-only checks. No relay or documents required."""
import pathlib,sys,os,unittest,contextlib,io
from unittest.mock import patch
sys.path.insert(0,str(pathlib.Path(__file__).parent.resolve()))
with patch.dict(os.environ,{'BT_OUTPUT':'','BT_RELAY':''},clear=True):
    import loopback as server
class Receipts(unittest.TestCase):
    def setUp(self):
        self.trace=server.Trace()
        self.msg={'open':50,'compare':70,'plans':2,'index':1,'overlap':True}
        self.t=patch.object(server.time,'monotonic',return_value=1)
        self.time=self.t.start()
        self.addCleanup(self.t.stop)
        c=contextlib.redirect_stdout(io.StringIO())
        c.__enter__()
        self.addCleanup(c.__exit__,None,None,None)
    def paint(self,k,ms=50):
        self.trace.painted(dict(mode=k,index=1,ms=ms),'ios')
    def pair(self,k='open',sync='reserves',id='A',ms=50,offset=0):
        self.time.return_value=1+offset
        self.trace.start(k,id,'ios')
        self.time.return_value=1.010+offset
        self.trace.start(sync,None,'ios')
        self.time.return_value=1.020+offset
        self.trace.end(k)
        self.time.return_value=1.25+offset
        self.paint(k,ms)
        self.time.return_value=1.35+offset
        self.trace.end(sync)
    def complete(self):
        self.pair()
        self.pair('compare','site_plans','B',70,1)
    def test_import_only_retry_policy(self):
        for i in range(5):
            self.assertEqual(server.retry_batch('QA_ORIGIN',i),i<2)
            for code in ('QA_DRIFT','QA_DENY','QA_SCOPE','QA_STEP','QA_ACCESS','QA_STALE','QA_SIGN',''):
                self.assertFalse(server.retry_batch(code,i))
    def test_stricter_of_two_clocks(self):
        self.complete()
        self.trace.accept(self.msg,'ios')
        self.assertEqual(self.trace.rows,[[250,250]])
    def test_wall_over_threshold_cannot_be_hidden(self):
        self.complete()
        self.trace.events['open'][0]-=5
        del self.trace.events['open'][2:]
        self.paint('open',50)
        self.trace.accept(self.msg,'ios')
        self.assertGreater(self.trace.rows[0][0],5000)
    def test_short_wall_does_not_discard_client_measurement(self):
        self.pair(ms=5000)
        self.pair('compare','site_plans','B',70,1)
        self.trace.accept(dict(self.msg,open=5000),'ios')
        self.assertEqual(self.trace.rows,[[5000,250]])
    def test_phases_do_not_discount_the_wall_clock(self):
        self.trace.start('open','A','ios')
        self.time.return_value=5.8
        self.trace.end('open',[200,1000,3500])
        self.time.return_value=6.01
        with contextlib.redirect_stdout(io.StringIO()) as out:self.paint('open',4900)
        self.assertIn('Phases ios 1 open 200 1000 3500',out.getvalue())
        self.assertGreater(self.trace.events['open'][3],5000)
        self.assertEqual(self.trace.parts,{})
    def test_timing_metadata_cannot_carry_text(self):
        self.trace.start('open','A','ios')
        with self.assertRaises(ValueError):self.trace.end('open',['value',10,20])
    def test_duplicated_event(self):
        self.pair()
        with self.assertRaises(ValueError):self.paint('open')
    def test_changed_measurement(self):
        self.complete()
        with self.assertRaises(ValueError):self.trace.accept(dict(self.msg,open=30),'ios')
    def test_without_overlap(self):
        self.complete()
        self.trace.events['reserves'][0]=1.20
        with self.assertRaises(ValueError):self.trace.accept(self.msg,'ios')
    def test_without_receipt(self):
        self.complete()
        self.trace.events['compare']=self.trace.events['compare'][:2]
        with self.assertRaises(ValueError):self.trace.accept(self.msg,'ios')
    def test_timing_too_early(self):
        self.trace.start('open','A','ios')
        with self.assertRaises(ValueError):self.paint('open')
if __name__=='__main__':unittest.main()
