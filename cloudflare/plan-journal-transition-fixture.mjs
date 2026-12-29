import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {decodeSheetBody} from './plan-d1-sheet-v3.mjs';
import {fixture,org,site,actor,plan,req,create,status} from './plan-d1-fixture.mjs';
import {createJournalControl} from './plan-journal-control-v3.mjs';
import {createPlanService} from './plan-service-v3.mjs';
import {progressViewFromMirror} from './plan-journal-progress-v3.mjs';
import {readProjection} from './plan-projection-v3.mjs';
import {fullSyncProjection} from './plan-sync-reader-v3.mjs';
import {buildPlanJournalManifest} from './plan-journal-projection-v3.mjs';
import {photoSelection} from './plan-journal-photo-v3.mjs';
import {createPrimaryVerifiedPlanProjector} from './plan-journal-transition-v3.mjs';

const active=x=>x.sql.prepare("SELECT gen FROM bt_generations WHERE state='active'").get().gen;

export async function viewsFromFixture(source,scope){
  const db=source.opts.db,views=[];
  const generation=active(source);
  for(const compare of [false,true]){
    const query={actor,org,site,plan,compare};
    const payload=JSON.stringify(await readProjection(db,query,Date.now(),generation));
    const view={query,payload};
    if(!compare)view.mediaUntil=source.sql.prepare(`SELECT min(a.valid_until,g.valid_until) deadline
      FROM bt_generations g JOIN bt_grants a ON a.gen=g.gen WHERE g.gen=? AND a.actor=?`)
      .get(generation,actor).deadline;
    views.push(view);
    if(!compare)views.push(await progressViewFromMirror(db,query,JSON.parse(payload)));
  }
  for(const kind of ['reserves','site_plans']){
    const query={actor,org,site,kind};
    views.push({query,payload:await fullSyncProjection(db,query,generation)});
  }
  const query={actor,org,site,photos:true};
  views.push({query,payload:JSON.stringify({selection:photoSelection(scope,query),generation:scope.generation,entries:[]})});
  return views;
}


// A test-only reservation for the independently replayed copy. The primary
// target in runCross goes through the real journal control and three logins.
const methods={create:'createReserve',status:'changeReserveStatus',applyProgress:'applyProgress'};
export async function replayCommand(source,input,timing,kind='create'){
  const pilot={...source.opts.pilot,journal:'independent-v1'};
  const journal={async reserve(event){
    assert.deepEqual(event,{actor,kind,input,generation:active(source)});
    return {timing,async confirm(generation){assert.equal(generation,active(source));}};
  }};
  const service=createPlanService({...source.opts,pilot,journal});
  return (await service.commands[methods[kind]](req,input)).result;
}

// Both synthetic initial inventories have the same externally approved
// deadline. No mocked clock. Even the initial fence can only be shortened.
export async function stores(t){
  const initialUntil=Date.now()+240000;
  const beforePublish=({opts})=>{
    const fence=opts.verifyExternalFence;
    opts.verifyExternalFence=async claim=>{
      const proof=await fence(claim);
      return {...proof,validUntil:Math.min(proof.validUntil,initialUntil)};
    };
  };
  const source=await fixture(t,undefined,{compact:true,beforePublish});
  const target=await fixture(t,undefined,{compact:true,beforePublish});
  for(const name of ['projection','photo-mirror'])
    target.sql.exec(readFileSync(new URL('./plan-journal-'+name+'-v3.sql',import.meta.url),'utf8'));
  const pilot={...target.opts.pilot,journal:'independent-v1'},db=target.opts.db;
  const epoch=pilot.baseline,scope={org,site,epoch},previous=active(target);
  const old={...scope,generation:previous,revision:'0'};
  const prior=buildPlanJournalManifest(old,await viewsFromFixture(source,old));
  assert.deepEqual(buildPlanJournalManifest(old,await viewsFromFixture(target,old)),prior);
  const operation=randomUUID(),input={...create,operation},kind='create';
  return {source,target,pilot,db,epoch,scope,previous,prior,operation,input,kind};
}

export async function runCross(t,admin,reader,writer,projector) {
  const initial=await stores(t);
  const {source,target,pilot,db,epoch,scope}=initial;
  let prior=initial.prior;
  const baseArgs=[org,site,epoch];
  await admin.query('update private.plan_v3_fence set org=$1,site=$2',[org,site]);
  await admin.query('update private.plan_v3_authority set org=$1,site=$2,d1_baseline=$3',baseArgs);
  await admin.query(`insert into private.plan_v3_journal_scopes(org,site,epoch,fence_epoch,reader,authorizer,projector)
      select $1,$2,$3,installation::text||'/'||revision::text,'journal_reader','journal_authorizer','journal_projector'
      from private.plan_fence_epoch_v3`,baseArgs);
  await admin.query('insert into private.plan_v3_journal_projections(org,site,epoch,revision,generation,digest) values($1,$2,$3,0,$4,$5)',
      [...baseArgs,prior.head.generation,prior.head.digest]);
  await admin.query("insert into auth.users values($1,'authenticated',now(),null,false,null)",[actor]);
  await admin.query("insert into public.organization_memberships values($1,$2,'conducteur',5,null,'{}','active',true,now())",[org,actor]);
  await admin.query("insert into public.profiles values ($1,$2,'conducteur',null,'{}')",[actor,org]);
  await admin.query(`insert into private.plan_v3_live_pins values($1,$2,$3,$4,'anon','conducteur',5,null,
    '{}',false,now(),now()+interval '1 hour')`,[...baseArgs,actor]);
  await admin.query(`insert into private.plan_v3_publication_approvals values($1,$2,$3,$4,'authenticated','conducteur',5,null,
    '{}',false,now(),now()+interval '1 hour')`,[...baseArgs,actor]);
  let checkpoint,operation,kind,input,timing,wire,reads=0;
  const projection=createPrimaryVerifiedPlanProjector({pilot,db,projectPool:projector,
    async readTimedCommand(key){
      assert.deepEqual(key,{...scope,operation});
      reads++;return wire;
    },
    async replay(event){
      const generation=event.generation;
      assert.deepEqual(event,{...scope,operation,generation,actor,kind,input,timing});
      const next={...scope,generation,revision:String(BigInt(prior.head.revision)+1n)};
      await wait(12);
      assert.ok(Date.now()>timing.businessAt);
      const result=await replayCommand(source,event.input,event.timing,event.kind);
      const views=await viewsFromFixture(source,next);
      checkpoint=buildPlanJournalManifest(next,views);
      return {priorManifest:prior.manifest,views,result};
    },
    async verifyHeld(head){
      assert.deepEqual(head,head.revision===prior.head.revision?prior.head:checkpoint.head);
      return true;
    }});
  const journal=createJournalControl({pilot,readPool:reader,authorizePool:writer,projection});
  const commands=createPlanService({...target.opts,pilot,journal}).commands;
  const sourceRef=source.list('site_plans')[0][2].uri;
  const actions=[['create',initial.input],['status',{...status,operation:randomUUID()}],
    ['applyProgress',{operation:randomUUID(),plan,sourceRef,changes:[
      {target:'calibrations',key:plan+':1',before:null,after:0.03}]}]];
  for(const [name,body] of actions){
    kind=name;input=body;operation=body.operation;
    const time=await admin.query("select floor(extract(epoch from clock_timestamp())*1000)::bigint as value");
    const businessAt=Number(time.rows[0].value);
    timing=Object.freeze({businessAt,validUntil:businessAt+90000});
    wire=JSON.stringify({actor,kind,input,timing});
    const result=await commands[methods[kind]](req,input);
    assert.equal(result.refresh,'published');
    for(const copy of [source,target]){
      const expires=copy.sql.prepare("select valid_until from bt_generations where state='active'").get();
      assert.equal(expires.valid_until,timing.validUntil);
      const stamp=new Date(businessAt).toISOString();
      if(kind==='create')assert.equal(copy.list('reserves')[0][2].created_at,input.fields.created_at);
      if(kind==='status'){
        const event=copy.sql.prepare("select body from bt_journal_log where kind='events' and ref=?").get(input.event.id);
        assert.equal(JSON.parse(event.body).created_at,stamp);
      }
      if(kind==='applyProgress'){
        const parts=copy.sql.prepare("select * from bt_sheet_parts where kind='operation' and ref=? order by part").all(operation);
        assert.equal(decodeSheetBody(parts).created_at,stamp);
      }
    }
    const challenge=randomUUID().replaceAll('-','');
    const proof=(await reader.query('select plan_journal_api_v3.plan_v3_journal_read($1,$2,$3) as proof',[org,site,challenge])).rows[0].proof;
    const {observedAt,...record}=proof;
    assert.deepEqual(record,{...checkpoint.head,challenge});
    assert.equal(record.generation,active(target));
    prior=checkpoint;
    await assert.rejects(commands[methods[kind]](req,input));
  }
  assert.equal(reads,actions.length*2);
  assert.equal((await admin.query("select count(*) n from private.plan_v3_journal_operations where epoch=$1",[epoch])).rows[0].n,String(actions.length));
  assert.equal((await admin.query("select count(*) n from private.plan_v3_journal_projections where epoch=$1",[epoch])).rows[0].n,String(actions.length+1));
  return {...initial,prior};
}
