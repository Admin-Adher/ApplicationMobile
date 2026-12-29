import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash,generateKeySync} from 'node:crypto';
import {commandDigest} from './plan-journal-control-v3.mjs';
import {primaryJournalFence} from './plan-journal-fence-v3.mjs';
import {createPlanIntentStore} from './plan-journal-intent-store-v3.mjs';
import {provision,nonce} from './plan-journal-intent-store-fixture.mjs';

const deny=p=>assert.rejects(p,{message:'PLAN_JOURNAL_CLOSED'});
const signal=()=>AbortSignal.timeout(2500);
const all=x=>x.sql.prepare('SELECT * FROM private_records ORDER BY id').all();
const record=x=>x.controller.port.record(x.entry,signal());
const fresh=x=>x.controller.port.receipt({...x.ref,challenge:nonce()},signal());
function another(x){
  const operation=randomUUID(),input={...x.input,operation};
  return {...x.entry,operation,intentNonce:nonce(),inputJson:JSON.stringify(input),
    requestHash:commandDigest(x.ref,x.actor,'create',input)};
}

test('encrypted registration, exact wire, primary time, verified fence and projected result survive restart',async t=>{
  const x=await provision(t);
  const {observedAt,...recorded}=await record(x);
  assert.deepEqual(recorded,{...x.intent,state:'recorded'});
  const request=await x.prepare();
  const {timing,result}=request;
  assert.ok(timing.businessAt<=observedAt&&timing.validUntil===timing.businessAt+90000);
  const wire={actor:x.actor,kind:'create',input:x.input};
  assert.equal(await x.controller.readCommand(x.ref),JSON.stringify(wire));
  assert.equal(await x.controller.readTimedCommand(x.ref),JSON.stringify({...wire,timing}));
  const {org,site,epoch:baseline}=x.ref;
  const fence=primaryJournalFence({scope:{org,site,baseline},readPool:x.settings.readPool,
    projectPool:x.options.projectPool,verifyIntent:x.controller.verifyIntent});
  const proof=await fence.observe({org,site,baseline,operation:'mutate',nonce:nonce(),
    challenge:nonce(),active:null,grant:x.grant});
  assert.deepEqual(proof.head,x.flags.head);
  await deny(fresh(x));
  const ack=await x.projector.confirmGeneration(request);
  assert.equal(ack.generation,request.generation);
  const challenge=nonce();
  const restarted=createPlanIntentStore(x.settings);
  const receipt=await restarted.port.receipt({...x.ref,challenge},signal());
  const {observedAt:current,...verified}=receipt;
  assert.ok(current>=observedAt);
  assert.deepEqual(verified,{...x.intent,challenge,state:'projected',...x.flags.head,
    resultHash:createHash('sha256').update(JSON.stringify(result)).digest('hex')});
  assert.equal(all(x).length,4);
  for(const field of [x.actor,x.ref.operation,x.entry.intentNonce,x.entry.requestHash,x.input.fields.title,x.grant.nonce])
    assert.equal(JSON.stringify(all(x)).includes(field),false);
  await deny(record(x));
  assert.equal(x.flags.projects,1);assert.equal(x.flags.replays,1);
});

test('one dispatch per ID, quota race, no overwrite and no automatic eviction',async t=>{
  const x=await provision(t);
  const once=attempts=>Promise.allSettled(attempts).then(r=>r.filter(v=>v.status==='fulfilled').length);
  assert.equal(await once([record(x),record(x)]),1);
  assert.equal(await once([another(x),another(x)].map(e=>x.controller.port.record(e,signal()))),1);
  await deny(x.controller.port.record(another(x),signal()));
  await deny(x.controller.port.record({...x.entry,intentNonce:nonce()},signal()));
  assert.equal(all(x).length,2);
  const request=await x.prepare();
  await x.projector.confirmGeneration(request);
  assert.equal(all(x).length,5);
});

test('scope, credential, primary, canonical bytes, bounds and cancelled writes fail closed',async t=>{
  const x=await provision(t);
  for(const patch of [{maxOperations:0},{ttlMs:300001},{storage:x.options.db},{key:generateKeySync('aes',{length:128})}])
    assert.throws(()=>createPlanIntentStore({...x.settings,...patch}));
  for(const patch of [{actor:randomUUID()},{epoch:randomUUID()},{site:'other'},{expectedRevision:'01'},
    {inputJson:x.entry.inputJson+' '},{inputJson:'a'.repeat(1024001)},{token:'invalid'},{intentNonce:'x'}])
    await deny(x.controller.port.record({...x.entry,...patch},signal()));
  for(const patch of [{observedAt:0},{challenge:'wrong'},{digest:'1'.repeat(64)},{revision:'1'}]){
    x.flags.primary=patch;await deny(record(x));
  }
  x.flags.primary={};
  await deny(x.controller.port.record(x.entry,AbortSignal.abort()));
  assert.equal(all(x).length,0);
  await record(x);
  await deny(createPlanIntentStore({...x.settings,key:generateKeySync('aes',{length:256})}).readCommand(x.ref));
  await deny(x.controller.readCommand({...x.ref,site:'other'}));
});

test('every encrypted phase rejects modification, substitution and oversized ciphertext',async t=>{
  const x=await provision(t);
  await record(x);await x.projector.confirmGeneration(await x.prepare());
  const rows=all(x),write=x.sql.prepare('UPDATE private_records SET body=? WHERE id=?');
  for(const [i,row] of rows.entries()){
    for(const bytes of [(row.body[0]==='A'?'B':'A')+row.body.slice(1),rows[(i+1)%rows.length].body,'A'.repeat(1400000)]){
      write.run(bytes,row.id);
      await deny(fresh(x));
    }
    write.run(row.body,row.id);
  }
  assert.equal((await fresh(x)).state,'projected');
});

test('pin the SQL nonce and previous head, and never trust a result supplied by D1',async t=>{
  const x=await provision(t);
  await record(x);const request=await x.prepare();
  await deny(x.controller.verifyIntent({grant:{...x.grant,nonce:nonce()},head:x.flags.head}));
  await deny(x.controller.verifyIntent({grant:x.grant,head:{...x.flags.head,digest:'a'.repeat(64)}}));
  await deny(x.projector.confirmGeneration({...request,result:{...request.result,version:9}}));
  await deny(fresh(x));
  assert.equal(x.flags.projects,0);assert.equal(all(x).length,2);
});

for(const lost of [false,true])test('recovery of '+(lost?'committed':'uncommitted')+' projection cannot execute a second write',async t=>{
  const x=await provision(t);await record(x);
  const request=await x.prepare();
  x.flags.before=!lost;x.flags.lose=lost;
  await deny(x.projector.confirmGeneration(request));
  assert.equal(all(x).length,3);
  const restarted=createPlanIntentStore(x.settings);
  if(lost){
    const r=await restarted.recover(x.ref);
    assert.equal(r.ack.generation,request.generation);
    assert.equal((await fresh(x)).state,'projected');
    x.flags.primary={generation:randomUUID()};await deny(fresh(x));
    x.flags.primary={digest:'f'.repeat(64)};await deny(fresh(x));
  }else{
    await deny(restarted.recover(x.ref));await deny(fresh(x));
    assert.equal(all(x).length,3);
  }
  assert.equal(x.flags.projects,1);assert.equal(x.flags.replays,1);
});

test('a stalled storage transaction has a bounded wait and cannot cause automatic redispatch',async t=>{
  const x=await provision(t);
  const cancel=new AbortController();
  let calls=0;
  const storage={async transaction(){
    calls++;queueMicrotask(()=>cancel.abort());return new Promise(()=>{});
  }};
  const vault=createPlanIntentStore({...x.settings,storage});
  await deny(vault.port.record(x.entry,cancel.signal));
  assert.equal(calls,1);assert.equal(all(x).length,0);
});
