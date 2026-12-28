import {createPlanPostgresWriter} from './plan-postgres-v3.mjs';
import {importD1Journals} from './plan-d1-writer-v3.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac,randomUUID} from 'node:crypto';
import {createPlanCommandHandler} from './plan-command-v3.mjs';
import {createPlanService} from './plan-service-v3.mjs';
import {d1Stamp} from './plan-d1-source-v3.mjs';
import {fixture,org,site,actor,scope,token,req,plan,create,edit,status,at} from './plan-d1-fixture.mjs';

test('D1 mutations refresh both lists and pins; only account statements reach the identity connection',async t=>{
  const {cmd,open,list}=await fixture(t);
  const a=await cmd.createReserve(req,create);
  assert.equal(a.refresh,'published');
  assert.equal(a.result.plan_number,21);
  assert.equal((await open()).visible.pins[0].plan_x,0);
  const prior=list('reserves')[0][1];
  assert.equal((await cmd.editReserve(req,edit)).result.version,2);
  assert.notEqual(prior,list('reserves')[0][1]);
  assert.equal(list('reserves')[0][2].plan_x,40);
  assert.equal((await open()).visible.pins[0].plan_y,68);
  const closed=await cmd.changeReserveStatus(req,status);
  assert.equal(closed.result.status,'ok');
  assert.deepEqual((await cmd.changeReserveStatus(req,status)).result,closed.result);
  assert.equal((await open()).visible.pins[0].status,'closed');
  assert.equal(list('reserves')[0][2].status,'closed');
  const deleted=await cmd.deleteReserve(req,{reserve:'pin',operation:'bin',baseVersion:closed.result.version,deletedAt:at});
  assert.equal(deleted.result.status,'ok');
  assert.equal((await open()).visible.pins.length,0);
  assert.equal(list('reserves')[0][2].deleted_at,at);
});
test('revocation, stale roles, client scope overrides and missing interlocks cannot enter the writer',async t=>{
  const {cmd,flags,open}=await fixture(t);
  flags.live=false;
  await assert.rejects(cmd.createReserve(req,create),/SESSION/);
  flags.live=true;flags.role.role_version++;
  await assert.rejects(cmd.createReserve(req,create),/FORBIDDEN/);
  flags.role.role_version--;flags.fenced=false;
  await assert.rejects(cmd.createReserve(req,create),/FENCE/);
  flags.fenced=true;
  await assert.rejects(cmd.createReserve(req,{...create,site}),/SCOPE/);
  assert.deepEqual((await open()).visible.pins,[]);
  await cmd.createReserve(req,create);
  flags.role.permissions.canMovePins=false;
  await assert.rejects(cmd.editReserve(req,edit),/FORBIDDEN/);
  assert.equal((await open()).visible.pins[0].plan_x,0);
});
test('a failed asset check after a confirmed write blocks all readers until an independent rebuild',async t=>{
  const {cmd,service,flags,open,list,sql}=await fixture(t);
  flags.assets=false;
  const result=await cmd.createReserve(req,create);
  assert.equal(result.result.status,'ok');
  assert.equal(result.refresh,'pending');
  assert.equal(await open(),null);assert.equal(list('reserves'),null);
  await assert.rejects(cmd.createReserve(req,create),/NOT_VISIBLE/);
  flags.assets=true;
  await assert.rejects(service.rebuild(),/BUSY/);
  // Simulate the operator reconciling this precise, drained failed
  // publication. Never release a held writer on a timer.
  const failed=sql.prepare("SELECT nonce FROM bt_plan_writers WHERE status='uncertain' AND operation='publish'").get();
  assert.ok(failed);
  assert.equal(sql.prepare("UPDATE bt_plan_writers SET status='released' WHERE status='uncertain' AND nonce=?").run(failed.nonce).changes,1);
  await service.rebuild();
  assert.equal((await open()).visible.pins.length,1);
});
test('stamp compatibility and invalid mode fail closed',()=>{
  const row={id:'a',n:1},stamp=d1Stamp('reserves',row);
  assert.match(stamp,/^0\/\d{1,10}\/\(\d{1,10},\d{1,5}\)$/);
  assert.notEqual(d1Stamp('site_plans',row),stamp);
  assert.notEqual(d1Stamp('reserves',{...row,n:2}),stamp);
  assert.equal(d1Stamp('reserves',structuredClone(row)),stamp);
  assert.throws(()=>createPlanService({pilot:{dataStore:'typo'},readPreparedV2(){}}),/DISABLED/);
});

test('sheet updates change the D1 version and the mounted list without moving the base asset',async t=>{
  const {cmd,list,open}=await fixture(t);
  const old=list('site_plans')[0][1],original=(await open()).visible.plan;
  const r=await cmd.annotatePlan(req,{plan,added:[{id:'a',text:'Note'}],removed:[],operation:randomUUID()});
  assert.equal(r.result.status,'ok');
  assert.equal(r.refresh,'published');
  assert.notEqual(list('site_plans')[0][1],old);
  assert.deepEqual(list('site_plans')[0][2].annotations,[{id:'a',text:'Note'}]);
  assert.deepEqual((await open()).visible.plan,original);
});

test('private status route binds a signed intent to the account, plan admission and opaque operation',async t=>{
  const {opts,cmd,open,list,flags}=await fixture(t);
  await cmd.createReserve(req,create);
  const commandSecret='5'.repeat(64);
  assert.throws(()=>createPlanCommandHandler({...opts,commandSecret,readerSecret:commandSecret}),/DISABLED/);
  const handler=createPlanCommandHandler({...opts,commandSecret});
  const digest=v=>createHash('sha256').update(v).digest('hex');
  const input={...status,operation:randomUUID()};
  function send(overrides={},key=commandSecret,bearer=token){
    const path='/private/plan-v3/status',time=String(Date.now()),nonce=randomUUID().replaceAll('-','');
    const body=JSON.stringify({...scope,actor,client:'web',protocol:'1',build:null,credential:digest(token),input,...overrides});
    const sig=createHmac('sha256',key).update(['POST',path,time,nonce,digest(body)].join('\n')).digest('hex');
    return handler(new Request('https://worker.invalid'+path,{method:'POST',body,headers:{
      authorization:'Bearer '+bearer,'content-type':'application/json','x-bt-time':time,'x-bt-nonce':nonce,'x-bt-sig':sig}}));
  }
  assert.equal((await send({},'0'.repeat(64))).status,403);
  assert.equal((await send({},commandSecret,token+'x')).status,403);
  assert.equal((await send({actor:randomUUID()})).status,403);
  assert.equal((await send({site:'other'})).status,403);
  assert.equal((await send({client:'android'})).status,426);
  assert.equal((await send({input:{...input,event:{...input.event,actor_id:randomUUID()}}})).status,403);
  flags.live=false;
  assert.equal((await send()).status,503);
  flags.live=true;
  assert.equal((await open()).visible.pins[0].status,'open');
  const response=await send({client:'android',build:'1348'});
  assert.equal(response.status,200);
  const ack=await response.json();
  assert.equal(ack.operation,input.operation);
  assert.equal(ack.actor,actor);
  assert.equal(ack.refresh,'published');
  assert.equal(ack.result.status,'ok');
  assert.equal((await open()).visible.pins[0].status,'closed');
  assert.equal(list('reserves')[0][2].version,ack.result.version);
  assert.deepEqual(await (await send()).json(),ack);
});
test('malformed sheet requests do not invalidate the current generation',async t=>{
  const {cmd,open}=await fixture(t);
  await assert.rejects(cmd.annotatePlan(req,{plan,added:[],removed:[]}));
  await assert.rejects(cmd.applyProgress(req,{plan,changes:[]}));
  assert.equal((await open()).visible.plan.id,plan);
});

test('unrelated pins, duplicate receipts and a rebuilt projection retain their delta tokens',async t=>{
  const {cmd,list,service}=await fixture(t);
  await cmd.createReserve(req,create);
  await cmd.createReserve(req,{...create,reserve:'other',operation:'other-op'});
  const tokens=()=>Object.fromEntries(list('reserves').map(([key,rev])=>[key,rev]));
  const before=tokens();
  await cmd.editReserve(req,edit);
  const after=tokens();
  assert.equal(after.other,before.other);
  assert.notEqual(after.pin,before.pin);
  await cmd.editReserve(req,edit);
  await service.rebuild();
  assert.deepEqual(tokens(),after);
});

test('the frozen inventory must match all individual account snapshots before the first invalidation',async t=>{
  await fixture(t,async ({opts,inventory,open,sql})=>{
    const replaced=structuredClone(inventory);
    replaced.sheets.plans[0].annotations.push({id:'extra'});
    await assert.rejects(importD1Journals(opts,replaced),/INVENTORY/);
    const hidden=structuredClone(inventory);
    hidden.reserves.reserves.push({id:'hidden'});
    await assert.rejects(importD1Journals(opts,hidden),/INVENTORY/);
    const other=structuredClone(opts.pilot);
    other.admissions.push({...other.admissions[0],actor:randomUUID()});
    await assert.rejects(importD1Journals({...opts,pilot:other},inventory),/INVENTORY/);
    assert.ok(await open());
    assert.equal(sql.prepare('select count(*) n from bt_plan_writers').get().n,0);
  });
});

test('the operator must verify the exact SQL lock before either journal changes',async t=>{
  await fixture(t,async ({opts,inventory,open,sql})=>{
    for(const cutoverPool of [opts.pool,null,undefined])
      await assert.rejects(importD1Journals({...opts,cutoverPool},inventory),/CUTOVER/);
    for(const rows of [[],[{locked:false}],[{locked:'true'}],[{locked:true},{locked:true}],null]){
      const calls=[];
      const cutoverPool={async connect(){return {
        async query(q,args) {
          calls.push(q.split(' ')[0]);
          if(q.startsWith('select ')) {
            assert.deepEqual(args,[org,site,opts.pilot.baseline]);
            return {rows};
          }
          return {};
        },
        release(discard){calls.push(discard);},
      };}};
      await assert.rejects(importD1Journals({...opts,cutoverPool},inventory),/CUTOVER/);
      assert.deepEqual(calls,['BEGIN','SET','select','ROLLBACK',true]);
    }
    assert.equal(sql.prepare('select count(*) n from bt_plan_writers').get().n,0);
    assert.ok(await open());
  });
});

test('the first D1 claim requires the exact live baseline and excludes another pending writer',async t=>{
  await fixture(t,async ({opts,inventory,sql,open})=>{
    const seed=sql.prepare(`INSERT INTO bt_plan_writers(nonce,org,site,operation,d1_baseline,d1_seed)
      VALUES (?,?,?,'mutate',?,1)`);
    const id=randomUUID().replaceAll('-','');
    assert.throws(()=>seed.run(id,org,site,randomUUID()),/writer source/);
    const fresh=createPlanService(opts);
    await assert.rejects(fresh.rebuild(),/writer source/);
    // Reproduce an old claim acquired while the operator checks inventory.
    sql.prepare("INSERT INTO bt_plan_writers(nonce,org,site,operation) VALUES(?,?,?,'publish')").run(id,org,site);
    await assert.rejects(importD1Journals(opts,inventory),/BUSY/);
    assert.ok(await open());
    assert.equal(sql.prepare('SELECT count(*) n FROM bt_plan_writers WHERE d1_seed=1').get().n,0);
    sql.prepare("UPDATE bt_plan_writers SET status='released' WHERE nonce=?").run(id);
  });
});

test('a late PostgreSQL publisher cannot claim or quarantine a D1-owned project',async t=>{
  const {opts,sql,open,cmd,list}=await fixture(t);
  await cmd.createReserve(req,create);
  const original=await open(),rows=list('reserves');
  assert.equal(original.visible.pins.length,1);
  const count=sql.prepare('SELECT count(*) n FROM bt_plan_writers WHERE org=? AND site=?');
  const before=count.get(org,site).n;
  // This is the actual SQL publisher, with no D1 owner marker.
  const fail=()=>assert.fail('Publisher reached the obsolete source');
  const old=createPlanPostgresWriter({db:opts.db,pool:{query:fail},authority:{accessAndMediaFenced:fail},
    loader:{describeSite:fail,exportSite:fail,authenticate:fail}});
  await assert.rejects(old.publishSite(org,site),/writer source/);
  const id=randomUUID().replaceAll('-','');
  const legacy=sql.prepare('INSERT INTO bt_plan_writers(nonce,org,site,operation) VALUES(?,?,?,?)');
  for(const kind of ['publish','mutate'])assert.throws(()=>legacy.run(id,org,site,kind),/writer source/);
  const replace=sql.prepare(`INSERT OR REPLACE INTO bt_plan_writers(nonce,org,site,operation,d1_baseline,d1_seed)
    VALUES(?,?,?,'mutate',?,?)`);
  assert.throws(()=>replace.run(id,org,site,randomUUID(),0),/writer source/);
  assert.throws(()=>replace.run(id,org,site,opts.pilot.baseline,1),/writer source/);
  assert.throws(()=>sql.exec('UPDATE bt_plan_writers SET d1_seed=0 WHERE d1_seed=1'));
  assert.equal(count.get(org,site).n,before);
  assert.deepEqual(await open(),original);
  assert.deepEqual(list('reserves'),rows);
  assert.equal(legacy.run(id,org,'other','publish').changes,1);
});

test('even a sealed catalog with a matching row count must agree with the frozen plan pins',async t=>{
  await fixture(t,async ({opts,inventory,sql,open})=>{
    const replaced=(pins)=>({...opts,db:{withSession(mode){
      const db=opts.db.withSession(mode);
      return {prepare(query){
        if(!query.includes('c.pins'))return db.prepare(query);
        return {bind(...args){return {async all(){
          const page=await db.prepare(query).bind(...args).all();
          page.results[0].pins=JSON.stringify(pins);
          return page;
        }}}};
      }};
    }}});
    await assert.rejects(importD1Journals(replaced([{id:'stale'}]),inventory),/STALE_PINS/);
    assert.ok(await open());
    assert.equal(sql.prepare('select count(*) n from bt_plan_writers').get().n,0);
  });
});

test('pin parity includes null coordinates and ignores historical, archived and removed rows',async ()=>{
  const {verifyBaselineCatalog}=await import('./plan-d1-source-v3.mjs');
  const baseline=randomUUID(),pilot={org,site,baseline};
  const sheet={id:plan,organization_id:org,chantier_id:site,file_type:'pdf',revision_number:4};
  const a={id:'a',title:'Paint',status:'open',kind:'reserve',plan_id:plan,plan_number:4,plan_x:0,plan_y:90};
  const b={...a,id:'b',plan_x:null,plan_y:null,plan_number:7};
  const data={sheets:{plans:[sheet,{...sheet,id:'old',is_latest_revision:false}]},
    reserves:{reserves:[a,b,{...a,id:'deleted',deleted_at:at},{...a,id:'archived',archived_at:at},
      {...a,id:'old-plan',plan_id:'old'}].map(pin=>({...pin,organization_id:org,chantier_id:site,comments:[]}))}};
  const run=(pins,revision=4)=>verifyBaselineCatalog({prepare(){return {bind(){return {all(){
    return {success:true,results:[{menu_position:0,pins:JSON.stringify(pins),
      meta:JSON.stringify({id:plan,revision_number:revision}),selection:JSON.stringify({id:plan,revision_number:4})}]};
  }}}}}},pilot,data);
  await run([b,a]);
  for(const pins of [[a],[b,b],[a,b,b],[a,{...b,id:'wrong'}],[a,{...b,plan_x:0}],
    [{...a,plan_y:89},b],[{...a,status:'closed'},b],[a,{...b,plan_id:'old'}]]) {
    await assert.rejects(run(pins),/STALE_PINS/);
  }
  await assert.rejects(run([a,b],3),/STALE_PLAN/);
});

test('site inventory retains independent rows without granting writes or allocating a pin',async t=>{
  const record={organization_id:org,chantier_id:site,id:'independent',title:'Inspection',status:'open',version:7,
    plan_id:null,plan_number:null,plan_x:null,plan_y:null,created_at:at,archived_at:null,deleted_at:null,
    comments:[],history:[],photos:null,photo_uri:null};
  const {list,open,cmd,sql}=await fixture(t,undefined,{configurePhotoRows:rows=>rows.push(record)});
  const entry=[record.id,d1Stamp('reserves',record),record];
  assert.deepEqual(list('reserves'),[entry]);
  assert.deepEqual((await open()).visible.pins,[]);
  const writers=()=>sql.prepare('SELECT count(*) n FROM bt_plan_writers').get().n;
  const before=writers();
  const patch={reserve:record.id,operation:randomUUID(),baseVersion:7};
  for(const action of [
    ()=>cmd.editReserve(req,{...patch,patch:{title:'Change'}}),
    ()=>cmd.editReserve(req,{...patch,patch:{plan_x:0,plan_y:10}}),
    ()=>cmd.editReserve(req,{...patch,patch:{lift:{action:'request',plan,fromStatus:'open',reason:'Control'}}}),
    ()=>cmd.deleteReserve(req,{...patch,deletedAt:at}),
    ()=>cmd.changeReserveStatus(req,{...status,reserve:record.id,event:{...status.event,reserve_id:record.id}}),
  ])await assert.rejects(action(),/NOT_VISIBLE/);
  assert.equal(writers(),before);
  assert.deepEqual(list('reserves'),[entry]);
  assert.deepEqual((await open()).visible.pins,[]);
  assert.equal((await cmd.createReserve(req,create)).result.plan_number,21);
  assert.deepEqual(list('reserves').find(([id])=>id===record.id),entry);
  assert.deepEqual((await open()).visible.pins.map(r=>r.id),[create.reserve]);
});
