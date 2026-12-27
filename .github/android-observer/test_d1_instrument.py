"""No network or SDK. Run the actual TS reader and manifest validator on synthetic data."""
from pathlib import Path
import os
import re
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import identity
import instrument_d1 as hook

BASE = Path(__file__).resolve().parent
RELAY = 'https://bt-qa-0123456789abcdef.test.workers.dev'
SCOPE = '11111111-2222-4333-8444-555555555555'


class Delegated(unittest.TestCase):
    def test_scoped_reservation(self):
        with tempfile.TemporaryDirectory(dir=BASE) as folder, patch.dict(os.environ,RUNNER_TEMP=folder):
            path=Path(folder,'qa_d1_org')
            for invalid in ({'ok':True}, {'ok':False,'org':SCOPE}, {'ok':True,'org':'*'},
                            {'ok':True,'org':SCOPE,'token':'untrusted'}, {'ok':True,'org':SCOPE+'\n'}):
                with self.assertRaises(ValueError): identity.save_scope(invalid)
                self.assertFalse(path.exists())
            identity.save_scope({'ok':True,'org':SCOPE})
            self.assertEqual(path.read_text().strip(),SCOPE)
            self.assertEqual(path.stat().st_mode & 0o777,0o600)
            with self.assertRaises(FileExistsError): identity.save_scope({'ok':True,'org':SCOPE})

    def test_origin_guard(self):
        for origin in (RELAY+'/',RELAY+'?q=1',RELAY.replace('https','http'),RELAY+'.other',
                       'https://app.example.org',RELAY.replace('test','t@x')):
            with self.assertRaisesRegex(ValueError,'relay'):hook.instrument('','',origin)
        with self.assertRaisesRegex(ValueError,'candidate'):hook.instrument('','',RELAY)

    def test_native_validator_before_proof(self):
        # The Android job checks out candidate beside .github. Also support
        # running this suite from a developer's separate observer checkout.
        roots=[BASE.parents[1]/'candidate/lib',BASE.parents[1]/'lib',BASE.parents[2]/'lib']
        lib=next((x for x in roots if (x/'nativePlanSyncV3.ts').is_file()),None)
        if not lib:
            if os.environ.get('QA_D1_LOAD') == '1': self.fail('Candidate missing')
            self.skipTest('Observer-only checkout')
        native=(lib/'nativePlanSyncV3.ts').read_text()
        network=(BASE/'v3-network.mjs').read_text()
        if 'qaD1.accepted()' in native:
            # In Actions, verify the very copy Metro compiled. No real API
            # address, real environment or network is supplied to Node.
            native,count=re.subn(hook.RELAY,RELAY,native)
            self.assertEqual(count,1)
            network=(lib/'v3Network.js').read_text()
        else:
            native,network=hook.instrument(native,network,RELAY,load=True)
        self.assertIn('EXPO_PUBLIC_PLAN_SYNC_V3_ORG',native)
        self.assertIn('BT_QA_D1_LOAD',network)
        native = native.replace("from 'react-native'", "from './stubs.mjs'").replace(
            "from './supabaseRest'", "from './stubs.mjs'").replace(
            "from './clientVersion'", "from './stubs.mjs'").replace("from './v3Network'", "from './network.mjs'")
        visible=(lib/'visibleSync.ts').read_text().replace("from './offlineCacheMerge'", "from './stubs.mjs'").replace(
            "from './offlineQueuePendingIds'", "from './stubs.mjs'")
        with tempfile.TemporaryDirectory(dir=BASE) as folder:
            dest=Path(folder)
            (dest/'native.mts').write_text(native)
            (dest/'visible.mts').write_text(visible)
            (dest/'network.mjs').write_text(network)
            (dest/'stubs.mjs').write_text("""
export const Platform={OS:'android'};
export function privateMediaClientHeaders(){return {}}
export async function getSupabaseAuthenticatedSession(){return {userId:'alice',accessToken:'private'}}
export function mergeWithCache(){throw Error('not applicable')}
export function pendingIdsForTable(){throw Error('not applicable')}
""")
            (dest/'check.mjs').write_text(CHECK)
            result=subprocess.run(['node','--experimental-strip-types','check.mjs'],cwd=dest,
                env={'PATH':os.environ['PATH'],'EXPO_PUBLIC_PLAN_SYNC_V3_ORG':SCOPE,'SERVER':RELAY},
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,timeout=10)
            self.assertEqual(result.returncode,0,result.stderr.decode()[-800:])
            self.assertEqual(result.stdout,b'')


CHECK = r"""
import assert from 'node:assert/strict';
import {readNativePlanSyncV3} from './native.mts';
import {createVisibleSync} from './visible.mts';
import {observeFile} from './network.mjs';
const actor={id:'alice',role:'chef_equipe',organizationId:process.env.EXPO_PUBLIC_PLAN_SYNC_V3_ORG};
const trace=[];
console.info=s=>trace.push(s);
const expected={id:'one',organization_id:actor.organizationId};
const kind='reserves';
const page={kind,owner:actor.id,org:actor.organizationId,count:1,items:[['one','abc',expected]]};
let answer=page;
globalThis.fetch=async (url,init)=>{
  assert.equal(url,process.env.SERVER+'/api/plan-sync');
  assert.equal(init.method,'POST');
  assert.equal(init.headers.Authorization,'Bearer private');
  assert.equal(JSON.parse(init.body).p_kind,kind);
  return new Response(JSON.stringify(answer),{status:200,headers:{
    'content-type':'application/json','x-bt-qa-source':'d1','x-bt-qa-start-ms':'1870000000000',
    'x-bt-qa-end-ms':'1870000000133'}});
};
async function read() {
  const list=createVisibleSync(kind);
  return readNativePlanSyncV3(list,actor,new AbortController().signal,()=>true);
}
for (const bad of [{org:'other'},{kind:'site_plans'},{count:2},{owner:'unknown'},{fallback:true},
  {items:[['one','abc',null]]},{items:[['two','abc',expected]]},
  {items:[['one','abc',{id:'one',organization_id:'other'}]]}]) {
  answer={...page,...bad};
  await assert.rejects(read());
}
assert.deepEqual(trace,[]);
answer=page;
assert.deepEqual(await read(),[expected]);
assert.equal(trace.length,1);
assert.match(trace[0],/^BT_V3_d1reserves_\d+_\d+_1870000000000_1870000000133_0$/);
const events=[];
globalThis.require=name=>name==='./queryClient'?
 {queryClient:{async refetchQueries(x,opts){events.push(x.queryKey[0]);}}}:
 {queryKeys:{reserves:()=>['reserves'],sitePlans:()=>['site_plans']}};
await observeFile('/api/copilot/file',{method:'POST',headers:{Authorization:'Bearer dummy',
  Accept:'application/vnd.buildtrack.plan-v2','x-buildtrack-prepared':'1',
  'x-buildtrack-plan-reviews':'1','x-buildtrack-compare':'1'}},
  async()=>{events.push('file');return new Response(null,{status:503});});
assert.deepEqual(events,['file','reserves','site_plans']);
assert.equal(trace.filter(x=>x==='BT_QA_D1_LOAD').length,1);
"""
