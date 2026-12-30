import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {create,edit,status,plan,at} from './plan-d1-fixture.mjs';
import {stores} from './plan-journal-transition-fixture.mjs';
import {createIsolatedPlanProjector} from './plan-journal-replay-v3.mjs';
import {setupReplay} from './plan-journal-replay-fixture.mjs';

const deny=p=>assert.rejects(p,{message:'PLAN_JOURNAL_CLOSED'});
const sha=s=>createHash('sha256').update(s).digest('hex');
const fresh=x=>({...x,operation:randomUUID()});
const setup=async t=>setupReplay(t,await stores(t));
const requires={skip:!DatabaseSync.prototype.serialize&&'requires Node SQLite memory image support'};

test('six named commands replay on separate immutable checkpoints with independently sealed intent receipts',requires,async t=>{
  const {source,target,send,state}=await setup(t);
  const original=state.current;
  const sourceRef=source.list('site_plans')[0][2].uri;
  const actions=[['create','createReserve',create],['edit','editReserve',edit],
    ['status','changeReserveStatus',status],['delete','deleteReserve',{reserve:create.reserve,baseVersion:3,deletedAt:at}],
    ['annotatePlan','annotatePlan',{plan,added:[{id:'one',text:'Note'}],removed:[]}],
    ['applyProgress','applyProgress',{plan,sourceRef,changes:[{target:'calibrations',key:plan+':1',before:null,after:0.03}]}]];
  for(const [kind,method,value] of actions){
    const before=state.current;
    const response=await send(fresh(value),kind,method);
    assert.equal(response.status,'ok');
    assert.notEqual(state.current.imageDigest,before.imageDigest);
    assert.notEqual(state.current.sourceGeneration,state.current.head.generation);
  }
  assert.equal(state.promoted,6);assert.equal(state.opened,6);assert.equal(state.sqlWrites,6);
  assert.equal(sha(source.sql.serialize()),original.imageDigest);
  assert.equal(state.current.head.revision,'6');
  assert.equal(target.sql.prepare('select count(*) n from bt_plan_journal_manifests').get().n,6);
});

test('the target binding and missing checkpoint capabilities are never accepted as a replay service',requires,async t=>{
  const {options}=await setup(t);
  for(const field of ['stageCheckpoint','readCheckpoint','promoteCheckpoint','readStagedCheckpoint','sessionFor','verifyHeld'])
    assert.throws(()=>createIsolatedPlanProjector({...options,[field]:null}),/PLAN_JOURNAL_CLOSED/);
  for(const source of [{...options.source,db:options.db},{...options.source,pool:options.projectPool},
    {...options.source,journal:{}},options.db])
    assert.throws(()=>createIsolatedPlanProjector({...options,source}),/PLAN_JOURNAL_CLOSED/);
});

test('tampered image, altered image and pin, foreign head and substituted target close before invalidation',requires,async t=>{
  const alter=record=>{
    const image=record.image.slice();image[image.length-1]^=1;
    return {...record,image};
  };
  for(const read of [alter,r=>{const x=alter(r);return {...x,imageDigest:sha(x.image)};},
    r=>({...r,head:{...r.head,revision:'2'}}),r=>({...r,sourceGeneration:r.head.generation})]){
    const {state,target,send}=await setup(t);
    state.read=read;
    await deny(send(fresh(create)));
    assert.equal(state.promoted,0);assert.equal(state.opened,0);assert.equal(state.sqlWrites,0);
    assert.equal(target.list('reserves').length,0);
  }
});

test('failed authentication, corrupt staged bytes or revoked ownership never promote a checkpoint',requires,async t=>{
  for(const field of ['badSession','damaged','revoke']){
    const {state,target,send}=await setup(t);
    const prior=state.current;
    state[field]=true;
    await deny(send(fresh(create)));
    assert.equal(state.current,prior);assert.equal(state.promoted,0);assert.equal(state.sqlWrites,0);
    assert.ok(state.pending);
    assert.equal(target.sql.prepare('select count(*) n from bt_plan_journal_manifests').get().n,0);
  }
});

test('lost SQL acknowledgement leaves an inert candidate and permits receipt recovery without replay',requires,async t=>{
  const {state,send,intentStore}=await setup(t),prior=state.current;
  state.lostSql=true;
  const input=fresh(create);
  await deny(send(input));
  assert.equal(state.current,prior);assert.equal(state.promoted,0);
  const {org,site,epoch}=state.primary;
  const proof=await intentStore.recover({org,site,epoch,operation:input.operation});
  assert.equal(proof.ack.digest,state.staged.get(input.operation).head.digest);
  await deny(send(input));assert.equal(state.opened,1);assert.equal(state.sqlWrites,1);
});
