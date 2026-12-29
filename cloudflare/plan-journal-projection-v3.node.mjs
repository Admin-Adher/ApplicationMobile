import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {fixture,org,site,actor,plan} from './plan-d1-fixture.mjs';
import {readProjection} from './plan-projection-v3.mjs';
import {buildPlanJournalManifest,createPlanJournalReader} from './plan-journal-projection-v3.mjs';

const denied=p=>assert.rejects(p,{message:'PLAN_JOURNAL_CLOSED'});
const query={org,site,actor,plan,compare:false};
const base={org,site,epoch:randomUUID(),revision:'0',generation:randomUUID()};
const sample=JSON.stringify({visible:{actor,org,site:{id:site},plan:{id:plan},pins:[]},
  service:{authority:{user_id:actor,organization_id:org,membership_status:'active'},project:site,plan}});
function state(scope=base,views=[{query,payload:sample}]){
  const {head,manifest}=buildPlanJournalManifest(scope,views);
  return {head,manifest,candidate:{manifest,revision:scope.revision,generation:scope.generation,payload:views[0].payload}};
}
const next=revision=>state({...base,revision,generation:randomUUID()});
function rig(initial=state()){
  const calls=[],ctl={current:initial};
  const pool={async query({text,values,query_timeout}){
    assert.match(text,/plan_journal_api_v3\.plan_v3_journal_read\(\$1::uuid,\$2::text,\$3::text\)/);
    assert.match(text,/NOT pg_is_in_recovery\(\)/);
    assert.match(text,/transaction_isolation.*read committed/);
    const [o,s,challenge]=values;
    assert.equal(o,org);assert.equal(s,site);assert.match(challenge,/^[a-f0-9]{32}$/);
    assert.equal(query_timeout,1000);
    calls.push(challenge);
    const proof={...ctl.current.head,challenge,observedAt:Date.now()};
    return ctl.reply?ctl.reply(proof):row(proof);
  }};
  const reader=createPlanJournalReader({minimum:initial.head,pool});
  const read=(load=()=>ctl.current.candidate,q=query,signal=new AbortController().signal)=>reader.read(q,load,signal);
  return {read,calls,ctl,pool};
}
const row=proof=>({command:'SELECT',rowCount:1,rows:[{proof}]});

test('a real active SQLite projection is verified on both sides of the Worker read',async t=>{
  const {opts,sql}=await fixture(t);
  const scope={...base,epoch:opts.pilot.baseline,generation:sql.prepare("SELECT gen FROM bt_generations WHERE state='active'").get().gen};
  const views=[];
  for(const compare of [false,true]){
    const q={...query,compare};
    views.push({query:q,payload:JSON.stringify(await readProjection(opts.db,q))});
  }
  const published=state(scope,views);
  assert.equal(published.head.digest,state(scope,[...views].reverse()).head.digest);
  const {read,calls}=rig(published);
  for(const {query:q,payload} of views){
    const before=calls.length;
    const valid=await read(async (input,signal)=>{
      assert.equal(calls.length,before+1);
      assert.deepEqual(input,q);assert.ok(Object.isFrozen(input));assert.ok(!signal.aborted);
      return {...published.candidate,payload:JSON.stringify(await readProjection(opts.db,input))};
    },q);
    assert.equal(JSON.stringify(valid),payload);
    assert.equal(calls.length,before+2);
  }
  assert.equal(new Set(calls).size,4);
  await denied(read(()=>published.candidate,views[1].query));
});

test('changing any D1 bytes, generation, version, actor, plan, comparison or manifest fails closed',async()=>{
  const {read,ctl}=rig();
  const c=ctl.current.candidate;
  const forged=sample.replace('"pins":[]','"pins":[{}]');
  const other=state(base,[{query,payload:forged}]);
  for(const edit of [{payload:forged},{manifest:other.manifest,payload:forged},{payload:sample+' '},
    {manifest:c.manifest+' '},{generation:randomUUID()},{revision:'1'},{extra:true},{payload:'é'.repeat(524289)}])
    await denied(read(()=>({...c,...edit})));
  for(const edit of [{org:randomUUID()},{site:'another'},{actor:randomUUID()},{compare:true},{plan:'other'},{maybe:true}])
    await denied(read(undefined,{...query,...edit}));
  assert.throws(()=>state(base,[{query,payload:sample},{query,payload:sample}]),/PLAN_JOURNAL_CLOSED/);
  assert.throws(()=>state(base,[{query,payload:sample.replace('"pins":[]','"pins":[],"pins":[]')}]),/PLAN_JOURNAL_CLOSED/);
});

test('forged, partial, missing, stale or replayed primary observations release nothing',async()=>{
  const {read,ctl}=rig();
  for(const patch of [{org:randomUUID()},{site:'wrong'},{epoch:randomUUID()},{challenge:'0'.repeat(32)},
    {observedAt:Date.now()-4000},{observedAt:Date.now()+10000},{revision:'01'},{revision:0},
    {revision:'9223372036854775808'},{generation:randomUUID()},{extra:'unexpected'}]){
    ctl.reply=p=>row({...p,...patch});
    await denied(read());
  }
  for(const wrong of [null,row(null),{command:'SELECT',rowCount:0,rows:[]},{command:'SELECT',rowCount:2,rows:[{},{}]}]){
    ctl.reply=()=>wrong;
    await denied(read());
  }
  let saved;
  ctl.reply=p=>row(saved??=p);
  await denied(read());
  ctl.reply=()=>{throw Error('sensitive backend details');};
  await denied(read());
});

test('a newer primary seen during read closes the interval and a restored stale D1 remains rejected',async()=>{
  const {read,ctl}=rig();
  const first=ctl.current,later=next('9007199254740993');
  await denied(read(()=>{ctl.current=later;return first.candidate;}));
  assert.deepEqual(await read(),JSON.parse(sample));
  ctl.current=next('9007199254740992');
  await denied(read());
  ctl.current=next(later.head.revision);
  await denied(read());
  ctl.current=first;
  await denied(read());
  const cold=rig(later);
  cold.ctl.current=first;
  await denied(cold.read());
  const shifted=rig();
  let time=Date.now();
  shifted.ctl.reply=p=>row({...p,observedAt:--time});
  await denied(shifted.read());
});

test('a held older request cannot overwrite a concurrent newer observation',async()=>{
  const {read,ctl}=rig();
  const old=ctl.current;
  let release,started;
  const pause=new Promise(done=>{release=done;});
  const ready=new Promise(done=>{started=done;});
  const pending=read(async()=>{started();await pause;return old.candidate;});
  await ready;
  ctl.current=next('1');
  await read();
  ctl.current=old;
  release();
  await denied(pending);
});

test('abort, unavailable primary, mutating responses and second-read failures never release unchecked content',async()=>{
  const {read,ctl,calls}=rig();
  const stop=new AbortController();
  await denied(read(()=>{stop.abort();return new Promise(()=>{});},query,stop.signal));
  assert.equal(calls.length,1);
  const detached={...ctl.current.candidate};
  ctl.reply=p=>{if(calls.length===3)detached.payload='{}';return row(p);};
  assert.deepEqual(await read(()=>detached),JSON.parse(sample));
  ctl.reply=p=>calls.length===4?row(p):Promise.reject(Error('denied'));
  await denied(read());
  ctl.reply=()=>new Promise(()=>{});
  await denied(read());
});

test('malformed manifests are rejected even under matching journal digests',async()=>{
  const valid=state();
  const doc=JSON.parse(valid.manifest),entry=doc.at(-1)[0];
  for(const bad of [[entry,entry],[],[...doc.at(-1),['0'.repeat(64),entry[1]]]]){
    const manifest=JSON.stringify([...doc.slice(0,-1),bad]);
    const digest=createHash('sha256').update(manifest).digest('hex');
    const {read}=rig({head:{...valid.head,digest},candidate:{...valid.candidate,manifest}});
    await denied(read());
  }
});
