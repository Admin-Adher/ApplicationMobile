import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {createPlanService} from './plan-service-v3.mjs';
import {importD1Journals} from './plan-d1-writer-v3.mjs';
import {seedPlanPhotos} from './plan-photo-import-v3.mjs';
import {readProjection} from './plan-projection-v3.mjs';

const org=randomUUID(),actor=randomUUID(),sessionId=randomUUID(),baseline=randomUUID(),asset=randomUUID();
const site='sample',plan='a',scope={org,site},at='2026-01-03T08:03:00.000Z';
const authority={actor,org,actor_name:'Reader',role:'conducteur',company_id:null,role_version:5,
  permissions_override:{},permissions:{canCreate:true,canEdit:true,canDelete:true,canMovePins:true,
  canEditOwn:true,canEditChantier:true,canExport:true}};
const issuer='https://auth.invalid/auth/v1';
const exp=Math.floor(Date.now()/1000)+600;
const token='test.'+Buffer.from(JSON.stringify({iss:issuer,sub:actor,session_id:sessionId,exp,
  role:'authenticated',aud:'authenticated'})).toString('base64url')+'.test';
const req=new Request('https://internal.invalid',{method:'POST',headers:{authorization:'Bearer '+token}});
const create={reserve:'pin',operation:'add',plan,fields:{title:'Test',plan_x:0,plan_y:15,created_at:at}};
const edit={reserve:'pin',operation:'move',baseVersion:1,patch:{plan_x:40,plan_y:68}};
const status={reserve:'pin',operation:'finish',event:{id:'e',reserve_id:'pin',to_status:'closed',
  actor_id:actor,actor_name:'Reader',occurred_at:at}};
const expected=data=>({...data,expected:Object.fromEntries(Object.entries(data).filter(([,v])=>Array.isArray(v))
  .map(([k,v])=>[k,v.length]))});
async function fixture(t,beforeImport,options={}) {
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  const install=name=>sql.exec(readFileSync(new URL('./plan-'+name+'-v3.sql',import.meta.url),'utf8'));
  sql.exec('PRAGMA foreign_keys=ON');
  install('projection');install('sync');
  const insert=(s,...p)=>sql.prepare(s).run(...p);
  const control={enabled:true,photos_private:true,documents_private:true};
  const meta={id:plan,name:'A',file_type:'pdf',building:null,level:null,revision_code:null,revision_number:1};
  const selection={id:plan,uri:'btmedia://'+asset,uploaded_at:at,revision_number:1};
  const candidate={provider:'r2',organization_id:org,asset_id:asset,resource_type:'site_plans',resource_id:plan,
    status:'ready',bucket:'documents',object_key:'plans/a',legacy_url:null};
  const prepared={assetId:asset,version:2,etag:'one',manifest:{version:2,binding:createHash('sha256')
    .update(JSON.stringify([2,org,site,plan,asset,'one',1])).digest('hex')}};
  options.configurePrepared?.(prepared,candidate);
  const review={page:1,asset,examples:[],references:[],memory:{version:0,revisions:[]}};
  const sheet={...selection,...meta,organization_id:org,chantier_id:site,created_at:at,annotations:[],
    deleted_at:null,file_deleted_at:null,replaced_by_plan_id:null,is_latest_revision:true};
  // The plan must carry the same fields in the baseline and both journals.
  options.configureSheet?.(sheet,meta);
  const pins=options.photoRef?[{id:'one',kind:'reserve',status:'open',title:'Own',plan_id:plan,
    plan_number:1,plan_x:10,plan_y:20}]:[];
  const reserves=pins.map(pin=>({...pin,organization_id:org,chantier_id:site,version:1,created_at:at,
    deleted_at:null,archived_at:null,photo_uri:options.photoRef,photos:[{id:'first',uri:options.photoRef}],
    comments:[],history:[]}));
  options.configurePhotoRows?.(reserves,pins);
  const json=JSON.stringify;
  insert("INSERT INTO bt_generations VALUES (?,?,?,'Site',0,1,?,'staging',0)",baseline,org,site,pins.length);
  insert("INSERT INTO bt_catalog VALUES (?,?,?,?,?,?,?,0)",baseline,plan,...[meta,selection,candidate,prepared,pins].map(v=>json(v)));
  insert("INSERT INTO bt_grants VALUES(?,?,'conducteur','{}',?,?)",baseline,actor,json(control),exp*1000);
  insert('INSERT INTO bt_review VALUES(?,?,?,?)',baseline,actor,plan,json(review));
  insert("INSERT INTO bt_sync_pages VALUES(?,?,'reserves',0,?,1,?)",baseline,actor,
    json(reserves.map(row=>[row.id,'123/1/(1,1)',row])),reserves.length);
  insert("INSERT INTO bt_sync_pages VALUES(?,?,'site_plans',0,?,1,1)",baseline,actor,json([[plan,'123/1/(1,1)',sheet]]));
  for(const other of options.additionalActors??[]) {
    insert("INSERT INTO bt_grants VALUES(?,?,'conducteur','{}',?,?)",baseline,other,json(control),exp*1000);
    insert('INSERT INTO bt_review VALUES(?,?,?,?)',baseline,other,plan,json(review));
    insert("INSERT INTO bt_sync_pages SELECT gen,?,kind,page,rows_json,1,CASE WHEN kind='reserves' THEN ? ELSE 1 END FROM bt_sync_pages WHERE gen=? AND actor=?",
      other,reserves.length,baseline,actor);
  }
  insert("UPDATE bt_generations SET valid_until=?,state='active'",exp*1000);
  for(const name of ['coordinator','journal','d1-sheet','d1-lock'])install(name);
  const db={
    withSession(mode){assert.equal(mode,'first-primary');return db;},
    prepare(text){return {bind(...params){return {
      first:()=>sql.prepare(text).get(...params)??null,
      run:()=>({success:true,meta:insert(text,...params)}),
      all:()=>({success:true,results:sql.prepare(text).all(...params)}),
    }}}},
    async batch(statements){
      sql.exec('begin');
      try{const results=statements.map(x=>x.run());sql.exec('commit');return results;}
      catch(e){sql.exec('rollback');throw e;}
    },
  };
  const flags={role:structuredClone(authority),live:true,assets:true,fenced:true};
  const conn={async query(q) {
    // Any business table or RPC on the identity connection fails this test.
    assert.doesNotMatch(q,/public\.(reserves|chantiers|site_plans|plan_|server_|apply_|append_|mobile_sync)/);
    if(q.includes('from auth.users'))return {rows:flags.live?[{actor,session_id:sessionId,not_after_ms:null}]:[]};
    if(q.includes('from public.organization_memberships'))return {rows:[flags.role]};
    if(q==='COMMIT')return {command:q};
    if(!/^(BEGIN|SET LOCAL|select set_config|ROLLBACK)/.test(q))assert.fail('Unexpected SQL');
    return {rows:[]};
  },release(){}};
  const cutoverPool={async connect(){return {
    async query(q,values) {
      if(q==='BEGIN READ WRITE'||q==="SET LOCAL statement_timeout='5s'"||q==='ROLLBACK')return {};
      if(q==='COMMIT')return {command:q};
      assert.equal(q,'select private.plan_v3_d1_locked($1::uuid,$2::text,$3::uuid) as locked');
      assert.deepEqual(values,[org,site,baseline]);
      return {rows:[{locked:true}]};
    },release(){},
  };}};
  const opts={db,cutoverPool,pool:{query:()=>assert.fail('Unexpected legacy RPC'),connect:async()=>conn},
    auth:{getUser:async s=>s===token?{data:{user:{id:actor}}}:{error:true}},
    pilot:{...scope,enabled:true,requirePhotoRegistry:true,syncLists:true,dataStore:'d1',issuer,baseline,admissions:[{actor,roleVersion:5,companyId:null}]},
    sessionsForSite:async()=>[{token}],
    readPreparedV2:async()=>flags.assets?{assetId:asset,planId:plan,version:1,page:1,part:{images:['ok'],analysis:{}}}:null,
    verifyExternalFence:async c=>({...c,validUntil:exp*1000,legacyRoutesFenced:flags.fenced,
      sourceWritesFenced:true,mediaWritersFenced:true,membershipsFenced:true,reviewsFenced:true,ddlFenced:true})};
  const inventory={...scope,baseline,reserves:expected({plans:[{id:plan,lastNumber:20}],reserves,
    assignments:pins.map(pin=>({plan,reserve:pin.id,number:pin.plan_number})),events:[],receipts:[]}),sheets:expected({site:{id:site,organization_id:org,company_ids:[],deleted_at:null},
    plans:[sheet],companies:[],lots:[],operations:[],progress:[],assets:[{...candidate,id:asset,deleted_at:null}],
    links:[{...candidate,slot:'uri'}]})};
  const open=()=>readProjection(db,{actor,org,site,plan,compare:false});
  const list=k=>JSON.parse(sql.prepare("select rows_json from bt_sync_pages join bt_generations using(gen) where state='active' and kind=?").get(k)?.rows_json??'null');
  for(const other of options.additionalActors??[])opts.pilot.admissions.push({actor:other,roleVersion:5,companyId:null});
  if(beforeImport)await beforeImport({opts,inventory,open,sql});
  await importD1Journals(opts,inventory);
  if(options.afterImport)await options.afterImport({opts,inventory,sql});
  else {
    install('photo');
    await seedPlanPhotos({...opts,bucket:{head:async()=>assert.fail('unexpected image')}},
      inventory.reserves.reserves,{assets:[],links:[],expected:{photos:0,assets:0,links:0}});
  }
  assert.equal(await open(),null);
  if(options.compact){
    install('compact');
    const original=opts.verifyExternalFence;
    opts.verifyExternalFence=async c=>({...await original(c),liveReadersOnly:true});
    delete opts.sessionsForSite;
    opts.pilot.compact=true;
    opts.pilot.publication='directory';
    opts.publicationDirectory={resolveAll:async()=>opts.pilot.admissions.map(pin=>({
      ...pin,org,site,role:'conducteur',actorName:'Reader',permissionsOverride:{},
      permissions:flags.role.permissions,approvedUntil:exp*1000,expires:Date.now()+59000}))};
  }
  await options.beforePublish?.({opts,sql});
  const service=createPlanService(opts);
  await service.rebuild();
  return {opts,flags,open,list,sql,service,cmd:service.commands};
}
export {fixture,org,site,actor,scope,token,req,plan,create,edit,status,at};
