import test from 'node:test';
import assert from 'node:assert/strict';
import {observeList, observeFile} from './v3-network.mjs';
const binary = 'application/vnd.buildtrack.plan-v2';
const path = '/api/copilot/file';
function init(compare=false) {
  return {method:'POST', headers:{
    Accept:binary, Authorization:'Bearer do-not-log',
    'X-BuildTrack-Prepared':'1', 'X-BuildTrack-Plan-Reviews':'1',
    [compare ? 'X-BuildTrack-Compare' : 'X-BuildTrack-Plan-Catalog']:'1',
  }};
}
function reply(override={}, status=200) {
  return new Response('private data', {status, headers:{
    'Content-Type':binary,
    'Server-Timing':'auth;dur=1, cfprojection;dur=87, sign;dur=6',
    'x-bt-qa-start-ms':'1870000000000','x-bt-qa-end-ms':'1870000000133',
    ...override,
  }});
}
async function capture(fn) {
  const prior = console.info;
  const lines = [];
  console.info = msg => { lines.push(msg); };
  try { await fn(); } finally { console.info = prior; }
  for(const l of lines) assert.match(l,/^BT_V3_(?:(?:sync|compare|open)_\d+_\d+_\d+_\d+_-?\d+(?:_\d+_\d+)?|invalid|start_(?:open|compare))$/);
  return lines;
}
test('records only the exact binary response and two valid delegated timings',async()=>{
  for(const b of [true,false]) {
    const response=reply();
    const lines=await capture(async()=>{
      assert.equal(await observeFile(path,init(b),()=>Promise.resolve(response)),response);
      assert.equal(response.bodyUsed,false);
    });
    assert.equal(lines.length,2);
    assert.equal(lines[0],'BT_V3_start_'+(b?'compare':'open'));
    assert.match(lines[1],/_1870000000000_1870000000133_87_1_6$/);
  }
});
test('refuses SQL, malformed, missing relay, error, non-binary, and aborted responses',async()=>{
  for(const r of [reply({'Server-Timing':'plan;dur=1'}), reply({'Server-Timing':'cfprojection;dur=1, resolver;dur=2'}),
    reply({'Content-Type':'application/json'}), reply({},403), reply({'X-Bt-QA-Start-Ms':'not-a-time'})]){
    const lines=await capture(()=>observeFile(path,init(),async()=>r));
    assert.match(lines[1],/_0_(?:0|1870000000133)_-?\d+$/);
  }
  const lines=await capture(()=>observeFile(path,{...init(),signal:AbortSignal.abort()},async()=>reply()));
  assert.match(lines[1],/_0_0_-1$/);
});
test('rejects invalid action and excludes ordinary APIs and unauthenticated lists',async()=>{
  const lines=await capture(async()=>{
    await observeFile('/api/copilot', init(), async()=>reply());
    await observeList(false,async()=>reply());
    const req=init();
    req.headers['X-BuildTrack-Compare']='1';
    await observeFile(path,req,async()=>reply());
  });
  assert.deepEqual(lines,['BT_V3_invalid']);
});
test('records successful JSON sync, preserving the original resolved and rejected values',async()=>{
  const value=reply({'Content-Type':'application/json; charset=utf-8'},206);
  const err=new Error('sensitive');
  const lines=await capture(async()=>{
    assert.equal(await observeList(true,async()=>value),value);
    await assert.rejects(observeList(true,async()=>{throw err;}),e=>e===err);
    await observeList(true,async()=>reply());
  });
  assert.match(lines[0],/^BT_V3_sync_\d+_\d+_1870000000000_1870000000133_0$/);
  assert.match(lines[1],/_0_0_-1$/);
  assert.match(lines[2],/_0_0_-1$/);
});

test('never copies free-form header fields and never labels ordinary sync with plan stages',async()=>{
  const header='auth;dur=3, cfprojection;dur=22, sign;dur=108';
  const lines=await capture(async()=>{
    for (const extra of ['',';description=private',', x=private']) {
      await observeFile(path,init(),async()=>reply({'Server-Timing':header+extra}));
    }
    await observeList(true,async()=>reply({'Content-Type':'application/json'}));
  });
  assert.match(lines[1],/_22_3_108$/);
  for(const n of [3,5]) assert.match(lines[n],/_0_0_-1$/);
  assert.match(lines[6],/_1870000000133_0$/);
});

import {observeD1, refreshActiveLists} from './v3-network.mjs';
const origin='https://qa.invalid';
const syncPath=origin + '/api/plan-sync';
function listInit() {
  return {method:'POST',credentials:'omit', redirect:'error',headers:{
    Authorization:'Bearer do-not-log','content-type':'application/json'}};
}
function syncReply(extra={},status=200) {
  return reply({'Content-Type':'application/json; charset=utf-8','x-bt-qa-source':'d1',...extra},status);
}
async function captureList(fn) {
  const prior = console.info, fetchPrior = globalThis.fetch;
  const lines=[];
  console.info=msg=>{lines.push(msg);};
  try {await fn(lines);} finally {console.info=prior;globalThis.fetch=fetchPrior;}
  return lines;
}
test('D1 markers only after visible manifest acceptance, one per receipt, no body consumed',async()=>{
  for (const [kind,label] of [['reserves','d1reserves'],['site_plans','d1plans']]) {
    const value=syncReply();
    const lines=await captureList(async trace=>{
      const observer=observeD1(origin);
      globalThis.fetch=async()=>value;
      assert.equal(await observer.send(kind,syncPath,listInit()),value);
      assert.equal(value.bodyUsed,false);
      assert.equal(trace.length,0);
      observer.accepted();
      observer.accepted();
    });
    assert.equal(lines.length,1);
    assert.match(lines[0],new RegExp('^BT_V3_'+label+'_[0-9]+_[0-9]+_1870000000000_1870000000133_0$'));
  }
});
test('D1 proof cannot be produced by legacy, denied, redirected or untrusted transfers',async()=>{
  const output=await captureList(async()=>{
    for (const [response,init,path,kind] of [
      [syncReply(),{method:'GET'}],[syncReply(),{headers:{}}],[syncReply(),{redirect:'follow'}],
      [syncReply(),{signal:AbortSignal.abort()}],
      [syncReply(),{},origin+'/rest/v1/rpc/mobile_sync_visible_v2'],
      [syncReply(),{},'https://other.invalid/api/plan-sync'],[syncReply(),{},syncPath,'untrusted'],
      [syncReply({'x-bt-qa-source':'legacy'})],[syncReply({'x-bt-qa-end-ms':'0'})],
      [syncReply({'content-type':'text/plain'})],[syncReply({},206)],[syncReply({},401)],
      [Object.defineProperty(syncReply(),'redirected',{value:true})],
      [Object.defineProperty(syncReply(),'url',{value:'https://other.invalid'})]
    ]) {
      const probe=observeD1(origin);
      globalThis.fetch=async()=>response;
      await probe.send(kind??'reserves',path??syncPath,{...listInit(),...init});
      probe.accepted();
    }
  });
  assert.deepEqual(output,[]);
});
test('load asks only for the two active exact lists and never cancels in-flight work',async()=>{
  const requests=[];
  const client={refetchQueries(...args){requests.push(args);return Promise.reject(new Error('private'));}};
  refreshActiveLists(client,{reserves:()=>['a'],sitePlans:()=>['b']});
  assert.deepEqual(requests,['a','b'].map(k=>[{exact:true,type:'active',queryKey:[k]},{cancelRefetch:false}]));
});
