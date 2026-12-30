import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {actor,org,site,fixture} from './plan-d1-fixture.mjs';
import {nonce,result} from './plan-journal-intent-store-fixture.mjs';
import {setupReplay} from './plan-journal-replay-fixture.mjs';
import {viewsFromFixture} from './plan-journal-transition-fixture.mjs';
import {buildPlanJournalManifest} from './plan-journal-projection-v3.mjs';
import {createD1Source} from './plan-d1-source-v3.mjs';
import {createAccountDirectory} from './plan-d1-accounts-v3.mjs';
import {createPlanCoordinator} from './plan-coordinator-v3.mjs';
import {createPlanPublisher} from './plan-publisher-v3.mjs';
import {stageInitialPlanJournal} from './plan-journal-publish-v3.mjs';
import {renewalDigest,createRenewalProjector} from './plan-journal-renew-control-v3.mjs';
import {createRenewalVerifier} from './plan-journal-renew-replay-v3.mjs';

const requires={skip:!DatabaseSync.prototype.serialize&&'requires Node SQLite memory image support'};
const deny=p=>assert.rejects(p,{message:'PLAN_JOURNAL_CLOSED'});
const sha=s=>createHash('sha256').update(s).digest('hex');
const current=sql=>sql.prepare("SELECT gen FROM bt_generations WHERE state='active'").get().gen;
const signed=q=>({...q,requestHash:renewalDigest(q)});
const receipt=({grant,generation},head)=>({...grant,generation,revision:head.revision,digest:head.digest,state:'projected'});

async function setup(t,shorten=0){
  const previousUntil=Date.now()+60000;
  let initial=true;
  const beforePublish=({opts})=>{
    const fence=opts.verifyExternalFence;
    opts.verifyExternalFence=async c=>{
      const proof=await fence(c);
      if(initial)return {...proof,validUntil:Math.min(proof.validUntil,previousUntil)};
      const {ddlFenced,...independent}=proof;
      return {...independent,journalFenced:true};
    };
  };
  const source=await fixture(t,undefined,{compact:true,beforePublish});
  const target=await fixture(t,undefined,{compact:true,beforePublish});
  initial=false;
  for(const name of ['projection','photo-mirror'])
    target.sql.exec(readFileSync(new URL('./plan-journal-'+name+'-v3.sql',import.meta.url),'utf8'));
  const pilot={...target.opts.pilot,journal:'independent-v1',journalFence:'independent-v1',accountMode:'projection-v1'},db=target.opts.db;
  const scope={org,site,epoch:pilot.baseline},previous=current(target.sql);
  const old={...scope,generation:previous,revision:'0'};
  const prior=buildPlanJournalManifest(old,await viewsFromFixture(source,old));
  assert.deepEqual(buildPlanJournalManifest(old,await viewsFromFixture(target,old)),prior);
  const photoViews=(await viewsFromFixture(source,old)).filter(x=>x.query.photos===true);
  await stageInitialPlanJournal({db,collectSource:async()=>({...prior,photoViews}),verifyHeld:async()=>true});
  const {options,state}=setupReplay(t,{source,target,pilot,scope,prior});
  const readPool={async query(statement,args){
    const {text,values}=args?{text:statement,values:args}:statement;
    assert.match(text,/journal_read/);
    assert.deepEqual(values.slice(0,2),[org,site]);
    return result({...state.primary,challenge:values[2],observedAt:Date.now(),...state.extra});
  }};
  const businessAt=Date.now();
  const grant=signed({...scope,operation:randomUUID(),kind:'renewCompact',expectedRevision:'0',
    previous,priorDigest:prior.head.digest,nonce:nonce(),previousUntil,businessAt,validUntil:businessAt+180000});
  const opts={...target.opts,pilot};
  const loader=createD1Source({...opts,directory:createAccountDirectory(opts),renewFrom:previous,
    journalCeiling:grant.validUntil-shorten});
  const lock=createPlanCoordinator({db,source:loader});
  const writer={verifyFence:lock.verifyFence,withExclusive:(s,work)=>lock.withExclusive(s,work,{gen:previous,actors:[actor]})};
  const {gen:generation}=await createPlanPublisher({db,loader,writer}).publishSite(org,site);
  return {source,target,options:{...options,readPool},state,request:{grant,generation}};
}

test('compact replay reuses payload, rebuilds media, preserves both lists and promotes only the exact primary',requires,async t=>{
  const {source,target,state,options,request}=await setup(t);
  const old=state.current;
  const verifier=createRenewalVerifier(options);
  const pending=verifier.inspectRenewal(request);
  await deny(verifier.inspectRenewal(request));
  const {head,manifest,promote}=await pending;
  const {digest,...scope}=head;
  assert.equal(sha(manifest),digest);
  assert.deepEqual(buildPlanJournalManifest(scope,await viewsFromFixture(target,scope)),{head,manifest});
  assert.equal(head.revision,'1');
  assert.equal(head.generation,request.generation);
  assert.equal(state.current,old);
  assert.equal(state.promoted,0);
  assert.equal(state.opened,0);
  assert.equal(state.sqlWrites,0);
  assert.equal(state.staged.size,1);
  assert.equal(sha(source.sql.serialize()),old.imageDigest);
  assert.equal(target.sql.prepare('select count(*) n from bt_plan_journal_manifests').get().n,2);
  assert.equal(target.sql.prepare('select count(*) n from bt_plan_journal_photos').get().n,2);
  assert.equal(target.sql.prepare('select count(distinct payload) n from bt_compact_links').get().n,1);
  state.primary=head;
  const ack=receipt(request,head);
  assert.equal(await promote(ack),true);
  assert.equal(state.promoted,1);
  assert.deepEqual(state.current.head,head);
  assert.notEqual(state.current.sourceGeneration,head.generation);
  assert.notEqual(state.current.sourceGeneration,old.sourceGeneration);
  await deny(promote(ack));
  const sql=new DatabaseSync(':memory:');
  try{
    sql.deserialize(state.current.image);
    assert.equal(current(sql),state.current.sourceGeneration);
    assert.equal(sql.prepare("select valid_until d from bt_generations where state='active'").get().d,request.grant.validUntil);
    for(const table of ['bt_journal_log','bt_sheet_parts','bt_data_pages','bt_photo_sets','bt_photo_items']){
      const rows='select * from '+table+' order by rowid';
      assert.deepEqual(sql.prepare(rows).all(),source.sql.prepare(rows).all());
    }
  }finally{sql.close();}
});

test('rejects actor, operation replay, stale generation, altered pin, deadlines and writer-supplied data',requires,async t=>{
  const {state,options,request}=await setup(t);
  const {grant:g}=request;
  const v=createRenewalVerifier(options);
  for(const patch of [{actor},{kind:'edit'},{previousUntil:g.previousUntil-1},{expectedRevision:'1'},
    {priorDigest:'f'.repeat(64)},{validUntil:g.previousUntil},{businessAt:Date.now()+5000},
    {validUntil:g.businessAt+300001},{previousUntil:Date.now()-1},{operation:g.previous}]){
    const grant=signed({...g,...patch});
    await deny(v.inspectRenewal({...request,grant}));
  }
  for(const generation of [g.previous,g.epoch,g.operation,randomUUID(),state.current.sourceGeneration])
    await deny(v.inspectRenewal({...request,generation}));
  await deny(v.inspectRenewal({...request,actor}));
  await deny(v.inspectRenewal({...request,grant:{...g,requestHash:'a'.repeat(64)}}));
  assert.equal(state.staged.size,0);
});

test('wrong timing on the target, failed held proof or tainted independent checkpoint cannot stage a mirror',requires,async t=>{
  for(const mode of ['deadline','asset','held','damaged','revoke','head','image','roster','photo']){
    const {state,source,target,options,request}=await setup(t,mode==='deadline'?1:0);
    if(mode==='asset')source.flags.assets=false;
    if(mode==='held')state.held=false;
    if(mode==='damaged'||mode==='revoke')state[mode]=true;
    if(mode==='head')state.read=x=>({...x,head:{...x.head,revision:'5'}});
    if(mode==='image')state.read=x=>({...x,image:new Uint8Array([0])});
    if(mode==='roster')options.source.publicationDirectory={resolveAll:async()=>[]};
    if(mode==='photo'){
      const read=options.readPhotoEvidence;
      let calls=0;
      options.readPhotoEvidence=async()=>({...await read(),changed:++calls});
    }
    await deny(createRenewalVerifier(options).inspectRenewal(request));
    assert.equal(state.promoted,0);
    assert.equal(target.sql.prepare('select count(*) n from bt_plan_journal_manifests').get().n,1);
  }
});

test('a stale primary, replayed challenge, lost hold, corrupt stage or mismatched receipt leaves the image inert',requires,async t=>{
  for(const mode of ['stale','challenge','held','damaged','ack']){
    const {state,options,request}=await setup(t);
    const old=state.current;
    const {head,promote}=await createRenewalVerifier(options).inspectRenewal(request);
    if(mode!=='stale')state.primary=head;
    if(mode==='challenge')state.extra={challenge:nonce()};
    if(mode==='held')state.held=false;
    if(mode==='damaged')state.damaged=true;
    const ack=receipt(request,head);
    await deny(promote(mode==='ack'?{...ack,nonce:nonce()}:ack));
    await deny(promote(ack));
    assert.equal(state.promoted,0);
    assert.equal(state.current,old);
  }
});

test('independent source, pools and checkpoint capabilities are mandatory',requires,async t=>{
  const {options}=await setup(t);
  for(const patch of [{projectPool:options.readPool},{source:{...options.source,db:options.db}},
    {source:{...options.source,pool:options.projectPool}},{pilot:{...options.pilot,compact:false}},
    {pilot:{...options.pilot,journalFence:undefined}},{pilot:{...options.pilot,accountMode:undefined}},
    {readCheckpoint:null},{readStagedCheckpoint:null},{stageCheckpoint:null},{promoteCheckpoint:null},{verifyHeld:null}])
    assert.throws(()=>createRenewalVerifier({...options,...patch}),/PLAN_JOURNAL_CLOSED/);
});

test('controller checks the pending primary before and after the replay and supplies the receipt only after commit',requires,async t=>{
  const {state,options,request}=await setup(t);
  const {grant,generation}=request;
  let inspected=0,committed=0;
  const projectPool={async query(text,args){
    assert.match(text,/journal_renew_project/);
    if(args.at(-2)===null){
      assert.match(args.at(-1),/^inspect-v1:[0-9a-f]{32}$/);
      inspected++;
      return result({grant,previous:grant.previous,priorDigest:grant.priorDigest,
        challenge:args.at(-1).slice(11),observedAt:Date.now()});
    }
    const {head}=state.staged.get(grant.operation);
    assert.deepEqual(args.slice(-2),[generation,head.digest]);
    assert.ok(inspected>=2);
    assert.equal(state.promoted,0);
    state.primary=head;
    committed++;
    return result(receipt(request,head));
  }};
  const verifier=createRenewalVerifier({...options,projectPool});
  const projector=createRenewalProjector({...options,projectPool,inspectRenewal:verifier.inspectRenewal});
  const ack=await projector.confirmRenewal(request);
  assert.deepEqual(ack,receipt(request,state.current.head));
  assert.equal(committed,1);
  assert.equal(state.promoted,1);
});
