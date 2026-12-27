"""Offline-only diagnostics. Fake logcat, UI and query inputs, no device."""
from pathlib import Path
import io
import json
import os
import re
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import device_reader as dr
import instrument_d1
import run
import test_direct as ui

BASE=Path(__file__).resolve().parent
ENV={'BUILD':'candidate','GITHUB_ACTIONS':'true','QA_COLD_BUILD_CHECKED':'1','QA_D1_LOAD':'1',
     'PLAN_ORDER':','.join(map(str,range(1,36)))}
TRACE=(b'BT_V3_d1reserves_135_242_1870000000000_1870000000123_0\n'
       b'BT_V3_d1plans_123_234_1870000000000_1870000000111_0\r\n'
       b'BT_QA_ACCESS_denied\nBT_QA_ACCESS_forbidden\nBT_QA_ACCESS_denied\n')


def emulator():
    d=Mock(adb=['adb','-s','emulator-5554'],size=(720,1612))
    d.fast.serial='emulator-5554'
    d.call.side_effect=[b'999\n',TRACE,b'999\n']
    return d


class Access(unittest.TestCase):
    def test_strict_markers_only(self):
        bad=(b'BT_QA_ACCESS_denied arbitrary\nother BT_QA_ACCESS_denied\nBT_QA_ACCESS_rogue\n'
             b'BT_V3_d1plans_135_242_1870000000000_1870000000123_0_12345\n'
             b'BT_QA_ACCESS_\xff\nBT_QA_ACCESS_auth\x00\nBT_V3_sync_1_2_0_0_-1\n')
        self.assertEqual(run.access_flags(bad),{'available':True})
        self.assertEqual(run.access_flags(TRACE+bad),dict(available=True,denied=True,
            forbidden=True,plans_accepted=True,reserves_accepted=True))
        for key in run.ACCESS_EVENTS:
            self.assertEqual(run.access_flags(b'BT_QA_ACCESS_'+key.encode()),{'available':True,key:True})

    def test_process_only(self):
        with patch.dict(os.environ,ENV),patch.object(dr,'DIRECT_READER',True):
            d=emulator()
            self.assertEqual(run.access_trace(d),run.access_flags(TRACE))
            self.assertEqual(d.call.call_args_list[1].args,
                ('logcat','-d','-v','raw','--pid=999','-e',run.ACCESS_FILTER,'-s','ReactNativeJS:I'))
            for calls in ([b'bad'],[b'999',TRACE,b'998'],[b'999',Exception('unavailable')]):
                d=emulator()
                d.call.side_effect=calls
                self.assertEqual(run.access_trace(d),{'available':False})
            for key in ('BUILD','QA_COLD_BUILD_CHECKED','QA_D1_LOAD','GITHUB_ACTIONS'):
                with patch.dict(os.environ,{key:'invalid'}):
                    d=emulator()
                    self.assertEqual(run.access_trace(d),{'available':False})
                    d.call.assert_not_called()
            d=emulator()
            d.fast.serial='unrelated'
            self.assertEqual(run.access_trace(d),{'available':False})
            d.call.assert_not_called()

    def test_failure_does_not_retry_or_certify(self):
        d=emulator()
        d.call.side_effect=[b'',b'999\n',TRACE,b'999\n']
        tab=ui.node('Plans',True,(300,1450,450,1570)).replace('<node ','<node selected="true" ')
        title=ui.node('Plans')
        switch=ui.node(ui.SITE+', arrow',True,(40,220,560,310))
        d.fast.dump_hierarchy.return_value='<hierarchy>'+title+switch+tab+'</hierarchy>'
        d.ui.return_value=ui.ui(title,switch,tab)
        spec={'site':ui.SITE,'plans':[dict(name='Sheet %02d'%i) for i in range(1,36)]}
        events=io.StringIO()
        with patch.dict(os.environ,ENV),patch.object(dr,'DIRECT_READER',True), \
             patch.object(run,'confirm',return_value=('synthetic','fixture',spec)), \
             patch.object(run,'out',events),patch.object(dr,'Device',return_value=d), \
             patch.object(dr,'login',side_effect=dr.Stop('postlogin_tab')) as login, \
             patch.object(dr,'run_one',side_effect=AssertionError('unexpected measure')), \
             patch.object(run.device_filter,'install'),patch.object(run.device_resume,'install'):
            self.assertEqual(run.main(require_full_series=True),2)
        login.assert_called_once()
        d.click.assert_not_called()
        d.fast.dump_hierarchy.assert_called_once()
        d.ui.assert_called_once()
        rows=list(map(json.loads,events.getvalue().splitlines()))
        self.assertEqual([r['stage'] for r in rows],['process_cold','access'])
        view=rows[-1]['view']
        self.assertTrue(view['plans_heading'] and view['plain_site_switch'] and view['tab_selected'])
        self.assertFalse(view['site_matches'] or view['nav'])
        self.assertEqual(view['query'],run.access_flags(TRACE))
        for value in (ui.SITE,'Sheet','synthetic','fixture','arrow','BT_','1870000000'):
            self.assertNotIn(value,events.getvalue())

    def test_disposable_query(self):
        path=BASE.parents[1]/'candidate/hooks/queries/useChantiers.ts'
        if not path.exists():
            if os.environ.get('QA_D1_LOAD')=='1': self.fail('Candidate missing')
            self.skipTest('Observer-only checkout')
        src=path.read_text()
        if 'BT_QA_ACCESS_' not in src:
            src=instrument_d1.instrument_plan_errors(src)
        with self.assertRaises(ValueError): instrument_d1.instrument_plan_errors(src)
        body=src.split('  const sitePlansQuery = useQuery({')[1].split('  const displayedPlans = useMemo(')[0]
        self.assertEqual(set(re.findall(r"BT_QA_ACCESS_([a-z]+)",body)),set(run.ACCESS_EVENTS))
        self.assertEqual(body.count('readNativePlanSyncV3('),1)
        self.assertNotIn('console.warn(',body)
        query=body.split('queryFn: ')[1].split(',\n    enabled:')[0]
        with tempfile.TemporaryDirectory(dir=BASE) as folder:
            Path(folder,'check.mts').write_text(FIXTURE.replace('// REPLACE_QUERY','const query='+query+';'))
            result=subprocess.run(['node','--experimental-strip-types','check.mts'],cwd=folder,
                env={'PATH':os.environ['PATH']},capture_output=True,timeout=10)
        self.assertEqual(result.returncode,0,'Synthetic query diagnostics failed')
        self.assertEqual(result.stdout,b'')


FIXTURE=r"""
import assert from 'node:assert/strict';
const fake={id:'synthetic'};
const readCache=async()=>[],writeCache=async()=>{},userId='fixture',user={id:userId},
  SITE_PLANS_CACHE_KEY='mock',queueRef={current:[]},queryKeys={sitePlans:()=>[]},
  queryClient={getQueryData:()=>undefined},planRows={local:(_,x)=>x,deny(){}},
  planOwner={current:user},sameOwner=()=>user===planOwner.current,canReadDisk=()=>true,
  scoped=true,delegated=true,wakeRead=()=>null,
  mergeVisiblePlans=x=>x,toSitePlan=x=>x,isVisibleReadDenied=e=>[401,403].includes(e?.status);
let isSupabaseConfigured=true,session=true,queueLoaded=true,calls=0,failure=null,items=[fake];
const isSupabaseSessionValid=async()=>session;
async function readNativePlanSyncV3(){ calls++; if(failure) throw failure; return items; }
// REPLACE_QUERY
async function exercise(markers, count=1, aborted=false) {
  calls=0;
  const trace=[];
  console.info=(...args)=>{assert.equal(args.length,1);trace.push(args[0]);};
  const signal={aborted};
  const task=query({signal});
  if (failure?.name==='AbortError') await assert.rejects(task,e=>e===failure);
  else assert.deepEqual(await task,markers.length?[]:[fake]);
  assert.equal(calls,count);
  assert.deepEqual(trace,markers.map(s=>'BT_QA_ACCESS_'+s));
}
await exercise([]);
queueLoaded=false; await exercise(['queue'],0); queueLoaded=true;
session=false; await exercise(['session'],0); session=true;
isSupabaseConfigured=false; await exercise(['config'],0); isSupabaseConfigured=true;
await exercise(['aborted'],0,true);
items=[]; await exercise(['empty']);
for(const [status,name] of [[401,'auth'],[403,'forbidden'],[429,'limited'],[503,'server'],[451,'other']]) {
  failure=Object.assign(new Error('untrusted'),{status});
  await exercise([name,[401,403].includes(status)?'denied':'cache']);
}
failure=new Error('Plan sync timed out'); await exercise(['timeout','cache']);
failure=new Error('Incomplete delegated list'); await exercise(['invalid','cache']);
failure=Object.assign(new Error('untrusted'),{name:'AbortError'}); await exercise(['aborted']);
console.info=()=>{throw Error('sink failure');};
queueLoaded=false;
assert.deepEqual(await query({signal:{aborted:false}}),[]);
"""
