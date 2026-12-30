import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {actor,org,site,setup,companyId} from './plan-assigned-lift-fixture.mjs';
import {req,plan,at} from './plan-d1-fixture.mjs';
import {createPlanCoordinator} from './plan-coordinator-v3.mjs';
import {createSubcontractorReserveReader} from './plan-subcontractor-v3.mjs';
import {d1MutationRequest} from './plan-mutations-v3.mjs';
import {siteLiftTargetSql,siteLiftRequest} from './plan-site-lift-v3.mjs';
import {readDrainedPlanState,verifyRestoredPlanState} from './plan-d1-recovery-v3.mjs';

const siteRow={plan_id:null,plan_number:null,plan_x:null,plan_y:null};
async function read(x){
  const {db,pool,auth,verifyExternalFence}=x.options;
  const reader=createSubcontractorReserveReader({db,pool,auth,verifyFence:verifyExternalFence,
    pilot:x.roster,accountMode:'projection-v1'});
  return reader.read({token:x.token},{org,site,actor,kind:'reserves',known:{}});
}

test('a never-numbered assigned reserve can request verification without touching a plan, counter or grant',async t=>{
  const x=await setup(t,siteRow);
  const before=await read(x);
  assert.equal(before.count,1);
  assert.equal(before.items[0][2].assigned_lift_eligible,true);
  for(const key of Object.keys(siteRow))assert.equal(Object.hasOwn(before.items[0][2],key),false);
  const response=await x.send();
  assert.equal(response.status,200);
  const ack=await response.json();
  assert.deepEqual(ack,{operation:x.input.operation,actor,refresh:'published',
    result:{reserve_id:'pin',status:'ok',version:3}});
  const current=x.latest();
  for(const key of Object.keys(siteRow))assert.equal(current[key],null);
  assert.equal(current.status,'verification');
  assert.equal(current.history[0].actorId,actor);
  assert.equal(current.comments[0].authorId,actor);
  assert.equal(x.events(),1);
  const after=await read(x);
  assert.equal(after.items[0][2].assigned_lift_eligible,false);
  assert.notEqual(after.items[0][1],before.items[0][1]);
  assert.deepEqual((await x.open()).visible.pins,[]);
  assert.equal(x.sql.prepare('SELECT count(*) n FROM bt_grants WHERE actor=?').get(actor).n,0);
  const claims=x.claimsCount();
  assert.deepEqual(await (await x.send()).json(),ack);
  await x.deny({fields:{reason:'changed'}});
  await x.deny({fields:{operation:randomUUID()}});
  assert.equal(x.claimsCount(),claims);
  x.sql.exec("UPDATE bt_generations SET state='blocked' WHERE state='active'");
  const {db,pilot}=x.opts;
  const saved=await readDrainedPlanState(db,pilot);
  assert.deepEqual(saved.assignments,[]);
  assert.equal(saved.counters[0].lastNumber,20);
  assert.equal(saved.receipts[0].requestHash,saved.events[0].request_hash);
  assert.equal(saved.events[0].actor_id,actor);
  assert.equal(saved.events[0].reserve_id,'pin');
  const copy=JSON.parse(JSON.stringify(saved));
  assert.deepEqual(await verifyRestoredPlanState(db,pilot,copy),{counters:1,reserves:1,events:1,
    assignments:0,receipts:1,plans:1,progress:0,operations:0});
  for(const bad of [{plan_id:plan},{plan_number:1},{plan_x:0},{plan_y:undefined}]){
    const changed=structuredClone(copy);
    Object.assign(changed.reserves[0],bad);
    await assert.rejects(verifyRestoredPlanState(db,pilot,changed),/RESTORE_MISMATCH/);
  }
});

test('missing keys, stray coordinates, prior numbering and other assignments do not enable a site lift',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE bt_journal_log(kind TEXT,ref TEXT,body TEXT)');
  const query=db.prepare("SELECT CASE WHEN "+siteLiftTargetSql+" THEN 1 ELSE 0 END AS ok FROM (SELECT ? AS body,'pin' AS ref) r");
  const eligible=row=>query.get(JSON.stringify(row)).ok;
  assert.equal(eligible(siteRow),1);
  for(const key of Object.keys(siteRow))for(const value of [undefined,0,false,'','null']){
    assert.equal(eligible({...siteRow,[key]:value}),0);
  }
  for(const [delta,history] of [[{},true],[{plan_x:0,plan_y:0},false],[{archived_at:at},false],
    [{deleted_at:at},false],[{companies:['Different']},false]]){
    const x=await setup(t,{...siteRow,...delta},history);
    const claims=x.claimsCount();
    assert.ok(!(await read(x)).items[0]?.[2].assigned_lift_eligible);
    await x.deny();
    assert.equal(x.claimsCount(),claims);
    assert.equal(x.events(),0);
  }
});

test('no generic status, edit or client-chosen scope can substitute for the site-only request',async t=>{
  const x=await setup(t,siteRow),claims=x.claimsCount();
  const {operation,reserve,baseVersion,fromStatus,reason}=x.input;
  const edit={operation,reserve,baseVersion,patch:{lift:{action:'request',plan:null,fromStatus,reason}}};
  assert.throws(()=>d1MutationRequest('edit',{...edit,org,site}));
  assert.throws(()=>d1MutationRequest('assignedSiteLift',{...x.input,org,site}));
  assert.throws(()=>siteLiftRequest({...x.input,org,site,companyId,plan:null}));
  await assert.rejects(x.cmd.editReserve(req,{operation,reserve,baseVersion,patch:{title:'bad'}}),/NOT_VISIBLE/);
  await assert.rejects(x.cmd.changeReserveStatus(req,{operation,reserve,
    event:{id:operation,reserve_id:reserve,occurred_at:at,to_status:'verification'}}),/NOT_VISIBLE/);
  for(const fields of [{plan:null},{plan},{plan_id:null},{companyId},{reserve:'absent'},{baseVersion:2},
    {fromStatus:'in_progress'},{status:'closed'},{reason:''},{kind:'assignedSiteLift'}])await x.deny({fields});
  for(const extra of [{org:randomUUID()},{site:'another'},{actor:randomUUID()}])await x.deny({extra});
  x.state.resolve=row=>[{...row,permissions:{canEditOwn:false}}];
  await x.deny();
  assert.equal(x.claimsCount(),claims);
  assert.equal(x.events(),0);
});

test('a later sealed reassignment cancels the stale claim and removes the old assignment from the reader',async t=>{
  const x=await setup(t,siteRow),{db,pilot}=x.opts;
  const source={d1Baseline:pilot.baseline,legacyWritersFenced:async()=>true};
  const coordinator=createPlanCoordinator({db,source});
  const publicationDirectory={async resolveAll(claim){
    // Simulate an independent, successfully authorized reassignment while
    // the original request is between its preflight and atomic acquisition.
    await coordinator.mutateSite({org,site},({nonce})=>{
      const row={...x.latest(),version:2,companies:['Different']};
      const counts={plans:0,reserves:1,events:0,assignments:0,receipts:0};
      x.sql.exec('BEGIN');
      x.sql.prepare('INSERT INTO bt_journal_commits(nonce,org,site,revision,counts) VALUES (?,?,?,1,?)')
        .run(nonce,org,site,JSON.stringify(counts));
      x.sql.prepare("INSERT INTO bt_journal_log VALUES (?,?,1,'reserves','pin',?)")
        .run(org,site,JSON.stringify(row));
      x.sql.prepare('UPDATE bt_journal_commits SET sealed=1 WHERE nonce=?').run(nonce);
      x.sql.exec('COMMIT');
      return {committed:true,nonce};
    });
    await x.service.rebuild();
    return x.options.publicationDirectory.resolveAll(claim);
  }};
  await x.deny({cfg:{publicationDirectory}});
  assert.equal(x.latest().version,2);
  assert.equal((await read(x)).count,0);
  const claims=x.claimsCount();
  await x.deny();
  await x.deny({fields:{baseVersion:2}});
  assert.equal(x.events(),0);
  assert.equal(x.claimsCount(),claims);
  assert.ok(x.active());
});

test('two simultaneous requests can only append one transition',async t=>{
  const x=await setup(t,siteRow);
  const outcomes=await Promise.all([x.send(),x.send({fields:{operation:randomUUID()}})]);
  assert.deepEqual(outcomes.map(r=>r.status).sort(),[200,503]);
  assert.equal(x.events(),1);
  assert.equal(x.latest().version,3);
  assert.equal(x.one("SELECT count(*) n FROM bt_plan_writers WHERE status!='released'").n,0);
});
