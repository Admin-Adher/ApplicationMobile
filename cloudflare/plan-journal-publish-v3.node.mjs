import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fixture,org,site,actor,plan} from './plan-d1-fixture.mjs';
import {readProjection} from './plan-projection-v3.mjs';
import {buildPlanJournalManifest} from './plan-journal-projection-v3.mjs';
import {stageInitialPlanJournal,createVerifiedPlanProjector} from './plan-journal-publish-v3.mjs';

const deny=p=>assert.rejects(p,{message:'PLAN_JOURNAL_CLOSED'});
const hash=s=>createHash('sha256').update(s).digest('hex');
async function setup(t,revision='0'){
  const second=randomUUID();
  const {opts,sql}=await fixture(t,undefined,{additionalActors:[second],compact:true});
  sql.exec(readFileSync(new URL('./plan-journal-projection-v3.sql',import.meta.url),'utf8'));
  const {pilot,db}=opts;
  const generation=sql.prepare("SELECT gen FROM bt_generations WHERE state='active'").get().gen;
  const scope={org,site,epoch:pilot.baseline,generation,revision};
  const views=[];
  for(const user of [actor,second])for(const compare of [false,true]){
    const query={actor:user,org,site,plan,compare};
    views.push({query,payload:JSON.stringify(await readProjection(db,query))});
  }
  // An isolated test oracle. Production receives these bytes from a
  // separate frozen source and never from the target connection.
  const snapshot=buildPlanJournalManifest(scope,views);
  const logs=[];
  const params={db,collectSource:async()=>{logs.push('independent');return snapshot;},
    verifyHeld:async head=>{assert.deepEqual(head,snapshot.head);logs.push('held');return true;}};
  const count=()=>sql.prepare('SELECT count(*) n FROM bt_plan_journal_manifests').get().n;
  return {params,logs,scope,snapshot,views,sql,count,pilot,db};
}
test('the staging verifier requires both modes of every grant, reads back the sealed mirror and never replaces it',async t=>{
  const x=await setup(t);
  const h=await stageInitialPlanJournal(x.params);
  assert.deepEqual(h,x.snapshot.head);
  assert.deepEqual(x.logs,['independent','held','held','held']);
  assert.equal(x.count(),1);
  assert.equal(x.sql.prepare('SELECT manifest FROM bt_plan_journal_manifests').get().manifest,x.snapshot.manifest);
  await deny(stageInitialPlanJournal(x.params));
  assert.equal(x.count(),1);
});
test('partial actor, missing comparison, altered payload, wrong binding or a lost source lock cannot be certified',async t=>{
  const x=await setup(t);
  const edited=structuredClone(x.views);
  const payload=JSON.parse(edited[0].payload);payload.visible.site.name='tampered';
  edited[0].payload=JSON.stringify(payload);
  for(const source of [
    buildPlanJournalManifest(x.scope,x.views.slice(0,2)),
    buildPlanJournalManifest(x.scope,x.views.slice(1)),
    buildPlanJournalManifest({...x.scope,generation:randomUUID()},x.views),
    buildPlanJournalManifest({...x.scope,revision:'1'},x.views),
    buildPlanJournalManifest(x.scope,edited),
    {...x.snapshot,manifest:x.snapshot.manifest+' '},
  ])await deny(stageInitialPlanJournal({...x.params,collectSource:async()=>source}));
  let calls=0;
  await deny(stageInitialPlanJournal({...x.params,verifyHeld:async()=>++calls===1}));
  assert.equal(x.count(),0);
});
test('the independent intent must match before staging and only a confirmed mirror can advance PostgreSQL',async t=>{
  const x=await setup(t,'1');
  const {revision,generation,...scope}=x.scope;
  const intent={...scope,operation:randomUUID(),actor,kind:'create',requestHash:hash('new'),expectedRevision:'0'};
  const previous=randomUUID(),priorDigest=hash('previous');
  const grant={...intent,nonce:'1'.repeat(32)};
  const request={grant,generation,previous,priorDigest};
  let writes=0,stale=true;
  const projector=createVerifiedPlanProjector({pilot:x.pilot,db:x.db,verifyHeld:x.params.verifyHeld,
    projectPool:{async query(sql,values){
      assert.match(sql,/journal_project/);
      assert.equal(x.count(),1);
      assert.equal(values.at(-1),x.snapshot.head.digest);
      writes++;
      return {rowCount:1,command:'SELECT',rows:[{proof:{...grant,generation,revision,state:'projected',digest:values.at(-1)}}]};
    }},
    deriveTransition:async input=>{
      assert.deepEqual(input,{...scope,operation:intent.operation,generation});
      return {intent:{...intent,previous,priorDigest:stale?hash('wrong'):priorDigest,generation},checkpoint:x.snapshot};
    }});
  await deny(projector.confirmGeneration(request));assert.equal(writes,0);assert.equal(x.count(),0);
  stale=false;
  const result=await projector.confirmGeneration(request);
  assert.equal(result.digest,x.snapshot.head.digest);assert.equal(writes,1);
  await deny(projector.confirmGeneration(request));assert.equal(writes,1);
});
test('a late loss of the source lock after the append leaves an inert row and no success signal',async t=>{
  const x=await setup(t);
  await deny(stageInitialPlanJournal({...x.params,verifyHeld:async()=>x.count()===0}));
  assert.equal(x.count(),1);
  await deny(stageInitialPlanJournal(x.params));
});
