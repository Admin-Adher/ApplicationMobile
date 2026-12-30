import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fixture,org,site,actor,plan,at} from './plan-d1-fixture.mjs';
import {prepareInitialPlanImport} from './plan-journal-initial-v3.mjs';
import {bindPhotoSeed} from './plan-photo-import-v3.mjs';
import {createPlanPublisher} from './plan-publisher-v3.mjs';

const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const denied={message:'PLAN_INITIAL_CLOSED'};
async function setup(t){
  // Interrupt the existing fixture before any import or publication. Build
  // both synthetic inputs independently from its source records, never read
  // the target's payloads to construct the expected checkpoint.
  let args;
  const stop=Error('fixture-only');
  await assert.rejects(fixture(t,async state=>{args=state;throw stop;}),err=>err===stop);
  const {opts,inventory,sql}=args;
  sql.exec(read('./plan-photo-v3.sql'));
  sql.exec(read('./plan-journal-projection-v3.sql'));
  const pilot={...opts.pilot,journal:'independent-v1'};
  const epoch=pilot.baseline,flags={},events=[];
  const data=structuredClone(inventory);
  const {id:asset,deleted_at,...candidate}=data.sheets.assets[0];
  const selection={id:plan,uri:'btmedia://'+asset,uploaded_at:at,revision_number:1};
  const meta={id:plan,name:'A',file_type:'pdf',building:null,level:null,revision_code:null,revision_number:1};
  const prepared={assetId:asset,version:2,etag:'one',manifest:{version:2,binding:createHash('sha256')
    .update(JSON.stringify([2,org,site,plan,asset,'one',1])).digest('hex')}};
  const review={page:1,asset,examples:[],references:[],memory:{version:0,revisions:[]}};
  const control={enabled:true,photos_private:true,documents_private:true};
  const service={authority:{user_id:actor,organization_id:org,membership_status:'active',role:'conducteur',
    permissions_override:{}},control,project:site,plan,uri:selection.uri,uploaded_at:at,
    revision_number:1,candidates:[candidate],enabled:false,prepared,review};
  const views=compare=>({actor,org,site:compare?{id:site}:{id:site,name:flags.name??'Site'},plan:selection,
    plans:[compare?{id:plan,revision_number:1,file_type:'pdf'}:meta],pins:[]});
  const list=(kind,rows)=>({owner:actor,kind,org,count:rows.length,
    items:rows.map((row,i)=>[row.id,'123/44/(0,'+(i+1)+')',row])});
  const pool={async connect(){
    let authenticated=false;
    return {release(){},async query(q){
      if(q.includes('private.plan_v3_authority_locked'))return {rows:[{locked:!flags.switched}]};
      if(q.startsWith('with sheets'))return {rows:[q.includes('private.plan_preparation_sources')?
        {meta,selection,candidate,prepared,pins:[]}:{plans:1,pins:0,name:flags.name??'Site',ai:false}]};
      if(q.includes('private.plan_v3_actor_live'))return {rows:[{live:true,role:'conducteur',version:'5',
        company_id:null,permissions_override:{}}]};
      if(q.includes('public.server_plan_read_v2')){
        assert.equal(authenticated,false);return {rows:[{id:plan,opened:service,compared:service}]};
      }
      if(q==='SET LOCAL ROLE authenticated'){authenticated=true;return;}
      if(q==='RESET ROLE'){authenticated=false;return;}
      if(q.includes('row_security_active'))return {rows:[{scoped:authenticated}]};
      if(q.includes('public.plan_open_visible')){
        assert.ok(authenticated);return {rows:[{id:plan,opened:views(false),compared:views(true)}]};
      }
      if(q.includes('public.mobile_sync_visible_v2')){
        assert.ok(authenticated);
        return {rows:[{exact_site_plans:true,exact_reserves:true,reserves:list('reserves',data.reserves.reserves),
          site_plans:list('site_plans',data.sheets.plans)}]};
      }
      if(q==='COMMIT')return {command:q};
      assert.match(q,/^(select set_config|BEGIN |SET LOCAL |ROLLBACK)/);
    }};
  }};
  let connections=0;
  const cutoverPool={async connect(){
    const n=++connections;
    return {release(){},async query(q,values){
      if(q.startsWith('select private.plan_v3_d1_locked')){
        assert.deepEqual(values,[org,site,epoch]);events.push('lock'+n);
        return {rows:[{locked:flags.switched===true&&!(n===2&&flags.relockLost)}]};
      }
      if(q==='COMMIT'){
        events.push('commit'+n);
        return {command:n===2&&flags.unknown?'UNKNOWN':q};
      }
      assert.match(q,/^(BEGIN READ WRITE|SET LOCAL |ROLLBACK)/);return {};
    }};
  }};
  const approval={actor,role:'conducteur',roleVersion:5,companyId:null,permissionsOverride:{},
    approvedUntil:Date.now()+240000,mediaUntil:Date.now()+120000};
  const source={org,site,epoch,issuer:pilot.issuer,approved:[approval],snapshotId:randomUUID(),syncLists:true};
  const collection={auth:opts.auth,sessionsForSite:opts.sessionsForSite,pool,source,verifyAsset:async()=>true,
    verifyFrozenSource:async scope=>{
      assert.equal(flags.switched,undefined);
      assert.notEqual(scope.generation,epoch);
      events.push(scope.generation);
      return true;
    }};
  const photoSeed=bindPhotoSeed(pilot,{plans:data.sheets.plans,reserves:data.reserves.reserves},
    {assets:[],links:[],expected:{assets:0,links:0,photos:0}},Date.now()+300000,new Map());
  const options={...opts,pilot,cutoverPool,bucket:{head:async()=>assert.fail('no photos')}};
  const params={options,collection,photoSeed,inventory,verifyHeld:async()=>!flags.lost};
  const active=()=>sql.prepare("select gen from bt_generations where state='active'").get()?.gen;
  const count=table=>sql.prepare('select count(*) n from '+table).get().n;
  return {params,active,count,events,epoch,flags,sql,approval};
}

test('UUID fixed before source export, same D1 reservation, two imports, photo seed and primary mirror',async t=>{
  const x=await setup(t);
  const ticket=await prepareInitialPlanImport(x.params);
  const {generation}=ticket.head;
  assert.equal(x.active(),x.epoch);
  assert.deepEqual(x.events,[generation,generation]);
  assert.equal(x.count('bt_plan_writers'),0);
  assert.equal(x.count('bt_generations'),1);
  assert.ok(Object.isFrozen(ticket)&&Object.isFrozen(ticket.head));
  await assert.rejects(prepareInitialPlanImport(x.params),denied);
  await assert.rejects(ticket.importAndPublish(randomUUID()),denied);
  x.flags.switched=true;
  const result=await ticket.importAndPublish();
  assert.equal(x.active(),generation);
  assert.deepEqual(result.head,ticket.head);
  assert.ok(x.events.indexOf('commit1')<x.events.indexOf('lock2'));
  assert.equal(x.events.at(-1),'commit2');
  assert.equal(x.count('bt_plan_writers'),3);
  assert.equal(x.count('bt_plan_journal_manifests'),1);
  assert.equal(x.sql.prepare("select valid_until from bt_grants where gen=?").get(generation).valid_until,x.approval.mediaUntil);
  assert.equal(x.sql.prepare("select count(*) n from bt_plan_reservations where gen=?").get(generation).n,1);
  await assert.rejects(ticket.importAndPublish(),denied);
});
test('no UUID input, no request hook and original two-argument publisher',async t=>{
  for(const field of ['generation','revision']){
    const x=await setup(t);x.params.collection.source[field]=randomUUID();
    await assert.rejects(prepareInitialPlanImport(x.params),denied);
    assert.equal(x.count('bt_plan_writers'),0);
  }
  await assert.rejects(createPlanPublisher({}).publishSite(org,site,randomUUID()),/SCOPE/);
  for(const name of ['plan-command-worker-v3.mjs','plan-command-v3.mjs','plan-service-v3.mjs'])
    assert.doesNotMatch(read('./'+name),/reserveInitialPlanTarget|prepareInitialPlanImport|plan-journal-initial/);
});
test('no seed after loss of freeze, changed inventory, wrong account or missing ownership switch',async t=>{
  for(const mode of ['held','inventory','switch','actor']){
    const x=await setup(t);
    if(mode==='actor'){
      x.params.collection.source.approved[0].actor=randomUUID();
      await assert.rejects(prepareInitialPlanImport(x.params),denied);
    }else{
      const ticket=await prepareInitialPlanImport(x.params);
      if(mode==='held')x.flags.lost=true;
      if(mode==='inventory')x.params.inventory.sheets.plans[0].name='Changed';
      if(mode!=='switch')x.flags.switched=true;
      await assert.rejects(ticket.importAndPublish(),denied);
    }
    assert.equal(x.count('bt_plan_writers'),0);
    assert.equal(x.active(),x.epoch);
  }
});
test('lost relock, wrong checkpoint, overlong grant or ambiguous acknowledgement close the target',async t=>{
  for(const mode of ['relockLost','name','unknown','deadline']){
    const x=await setup(t);
    if(mode==='name')x.flags.name='Different source';
    if(mode==='deadline'){
      x.approval.approvedUntil=Date.now()+700000;
      x.approval.mediaUntil=Date.now()+650000;
    }
    const ticket=await prepareInitialPlanImport(x.params);
    x.flags.switched=true;x.flags[mode]=true;
    await assert.rejects(ticket.importAndPublish(),denied);
    assert.equal(x.active(),undefined);
    assert.equal(x.count('bt_journal_commits'),1);
    assert.equal(x.count('bt_sheet_commits'),1);
    assert.equal(x.count('bt_plan_journal_manifests'),mode==='unknown'?1:0);
    await assert.rejects(ticket.importAndPublish(),denied);
  }
});
test('a refused source attempt never seeds and does not strand a new, independent collection',async t=>{
  const x=await setup(t);
  const verify=x.params.collection.verifyFrozenSource;
  x.params.collection.verifyFrozenSource=async()=>false;
  await assert.rejects(prepareInitialPlanImport(x.params),denied);
  assert.equal(x.count('bt_plan_writers'),0);
  x.params.collection.verifyFrozenSource=verify;
  const ticket=await prepareInitialPlanImport(x.params);
  assert.equal(x.active(),x.epoch);
  assert.notEqual(ticket.head.generation,x.epoch);
});
test('a second D1 writer between import and publication prevents target activation',async t=>{
  const x=await setup(t);
  const seed=x.params.photoSeed;
  x.params.photoSeed=async (...args)=>{
    await seed(...args);
    const nonce=randomUUID().replaceAll('-','');
    x.sql.prepare("insert into bt_plan_writers(nonce,org,site,operation,d1_baseline) values(?,?,?,'publish',?)")
      .run(nonce,org,site,x.epoch);
    x.sql.prepare("update bt_plan_writers set status='released' where nonce=?").run(nonce);
  };
  const ticket=await prepareInitialPlanImport(x.params);
  x.flags.switched=true;
  await assert.rejects(ticket.importAndPublish(),denied);
  assert.equal(x.active(),undefined);
  assert.equal(x.count('bt_plan_journal_manifests'),0);
  assert.equal(x.count('bt_generations'),1);
  assert.equal(x.sql.prepare("select count(*) n from bt_plan_writers where status='uncertain'").get().n,1);
});

test('progress is opt-in and its baseline uses only the exact frozen transfer',async t=>{
  const x=await setup(t);
  x.params.collection.source.progress=true;
  const wrong={...x.params,collection:{...x.params.collection,progressSheets:x.params.inventory.sheets}};
  await assert.rejects(prepareInitialPlanImport(wrong),denied);
  const ticket=await prepareInitialPlanImport(x.params);
  x.flags.switched=true;
  await ticket.importAndPublish();
  const {manifest}=x.sql.prepare("SELECT manifest FROM bt_plan_journal_manifests WHERE gen=?").get(ticket.head.generation);
  assert.equal(JSON.parse(manifest).at(-1).length,6);
});
