import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {createStorageDriver} from './plan-exclusion-storage-v3.mjs';
import {readSealedPart} from './plan-exclusion-storage-v3.parts.mjs';
import {inspectUploadGuard} from './plan-exclusion-storage-v3.uploads.mjs';
import {jobHoldOrigin} from './plan-exclusion-jobs-v3.mjs';
import {layerTuple} from './plan-batch-layers-v3.mjs';

const deny=p=>assert.rejects(p,{message:'PLAN_STORAGE_CLOSED'});
const digest=x=>createHash('sha256').update(x).digest('hex');
const nonce=()=>randomBytes(16).toString('hex');
const names=['r2-writers','kv-writers','signed-uploads','media-jobs'];
class Signer{
  constructor(options){this.options=options;}
  sign(url,init){
    const req=new Request(url,init);
    req.headers.set('authorization','AWS4-HMAC-SHA256 Credential='+this.options.accessKeyId+'/test');
    return req;
  }
}
function fixture(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const storage={
    sql:{exec(q,...args){
      // Durable Objects bind ArrayBuffer blobs. Node 22 SQLite needs a typed view.
      const rows=db.prepare(q).all(...args.map(x=>x instanceof ArrayBuffer?new Uint8Array(x):x));
      return {toArray:()=>rows};
    }},
    transactionSync(fn){
      db.exec('BEGIN IMMEDIATE');
      try{const r=fn();db.exec('COMMIT');return r;}
      catch(e){db.exec('ROLLBACK');throw e;}
    },
  };
  const adapters=Object.fromEntries(names.map(k=>[k,randomUUID()]));
  const org=randomUUID(),site='pilot',baseline=randomUUID(),login='source_probe',epoch=randomUUID();
  const scope={org,site,baseline,login,adapters};
  const key='docs/a b.pdf',asset=randomUUID(),plan='a',etag='etag1',group=randomUUID();
  const layer={bytes:123,sha256:digest('demo')};
  const manifest={version:2,store:'kv',id:group,image:layer,geometry:layer,detail:layer,
    binding:digest(JSON.stringify([2,org,site,plan,asset,etag,1]))};
  const catalog=[[plan,asset,key,etag,manifest]];
  const env={PLAN_STORAGE_SCOPE:JSON.stringify(scope),PLAN_STORAGE_MODE:'source-locks-v1',
    PLAN_STORAGE_PG:{connectionString:'postgres://unit.invalid'},
    PLAN_R2_ACCOUNT_ID:nonce(),PLAN_R2_ACCESS_KEY_ID:nonce(),PLAN_R2_SECRET_ACCESS_KEY:digest(nonce()),
    PLAN_R2_BUCKET:'documents-demo',PLAN_R2_LOCK_TOKEN:nonce(),PLAN_R2_JURISDICTION:'eu',
    PLAN_SOURCE_KV_GROUPS:group,PLAN_SOURCE_KV_PIN:digest(group),
    PLAN_SOURCE_R2_KEYS:digest(key),PLAN_SOURCE_R2_PIN:digest(digest(key)),
    PLAN_HEAD_BATCH_PIN:digest(JSON.stringify([2,org,site,baseline,[[plan,asset,key,etag,layerTuple(manifest)]]]))};
  const data={catalog,epoch,pending:false,media:false},calls=[],queries=[];
  const cfg={rule:{id:'demo',enabled:true,prefix:key,condition:{type:'Indefinite'}}};
  class Pool{
    async query(sql,args){
      queries.push(args);
      return {rows:[{source:{...structuredClone(data),challenge:args[3]}}]};
    }
    end(){}
  }
  async function send(req){
    calls.push(req);
    if(new URL(req.url).pathname.includes('/workers/scripts/'))return cfg.route(req);
    if(req.method==='POST')return cfg.inspect(req);
    if(req.method==='HEAD'){
      cfg.during?.();
      return new Response(null,{headers:{etag:'"'+(cfg.etag??etag)+'"','content-length':'123'}});
    }
    const rules=[cfg.rule];
    return cfg.reply?.()??Response.json({success:true,errors:[],result:{rules}});
  }
  const install=randomUUID();
  const take=(resource='r2-writers')=>({org,site,domain:'storage',resource,
    installation:install,adapter:adapters[resource],challenge:nonce()});
  const create=(pg=Pool,aws=Signer)=>createStorageDriver(storage,env,pg,aws,send);
  return {create,take,env,cfg,scope,data,db,calls,queries,storage};
}

test('rechecks native indefinite rules on both sides of conditional HEAD, restarts preserve the owner',async t=>{
  const {create,take,env,scope,queries,calls,db}=fixture(t),q=take();
  const receipt=await create().takeOwnership(q);
  const {epoch}=receipt;
  assert.notEqual(epoch,q.installation);
  assert.deepEqual(receipt,{...q,epoch,inFlight:0});
  assert.equal(queries.length,2);
  assert.notEqual(queries[0][3],queries[1][3]);
  assert.deepEqual(calls.map(x=>x.method),['GET','HEAD','GET']);
  for(const req of calls){
    assert.equal(req.cache,'no-store');
    if(req.method==='GET'){
      assert.equal(req.url,'https://api.cloudflare.com/client/v4/accounts/'+env.PLAN_R2_ACCOUNT_ID+'/r2/buckets/documents-demo/lock');
      assert.equal(req.headers.get('authorization'),'Bearer '+env.PLAN_R2_LOCK_TOKEN);
      assert.equal(req.headers.get('cf-r2-jurisdiction'),'eu');
      assert.equal(req.redirect,'manual');
    }else{
      assert.equal(req.url,'https://'+env.PLAN_R2_ACCOUNT_ID+'.eu.r2.cloudflarestorage.com/documents-demo/docs/a%20b.pdf');
      assert.equal(req.headers.get('if-match'),'"etag1"');
      assert.equal(req.redirect,'manual');
      assert(!req.headers.get('authorization').includes(env.PLAN_R2_LOCK_TOKEN));
    }
  }
  assert.equal((await create().takeOwnership(take())).epoch,epoch);
  await deny(create().takeOwnership({...take(),installation:randomUUID()}));
  const inspect={...take(),epoch,baseline:scope.baseline,hold:randomUUID()};
  assert.deepEqual(await create().inspectOwnership(inspect),{...inspect,inFlight:0});
  await deny(create().inspectOwnership({...inspect,epoch:randomUUID()}));
  await deny(create().inspectOwnership({...inspect,baseline:randomUUID()}));
  await deny(create().inspectOwnership({...inspect,hold:randomUUID()}));
  const write={...take(),epoch,request:randomUUID(),token:nonce()};
  for(const method of ['execute','resolve']){
    assert.deepEqual(await create()[method](write,'never logged'),{...write,outcome:'declined',expires:null});
  }
  assert(calls.every(req=>['GET','HEAD'].includes(req.method)&&!req.body));
  assert.deepEqual(Object.keys(db.prepare('select * from originals').get()),['resource','config','seal','installation','epoch','hold','closed']);
});

test('missing configuration, forged scope or inventory mismatch cannot reach storage',async t=>{
  const {env,take,create,data,calls}=fixture(t);
  for(const field of Object.keys(env)){
    const value=env[field];
    delete env[field];
    if(field!=='PLAN_R2_JURISDICTION')await deny(create().takeOwnership(take()));
    env[field]=value;
  }
  for(const extra of [{org:randomUUID()},{site:'another'},{domain:'ingress'},{adapter:randomUUID()},
    {challenge:'1'},{installation:null},{key:'docs'},{held:true}]){
    await deny(create().takeOwnership({...take(),...extra}));
  }
  data.catalog.push(data.catalog[0]);
  await deny(create().takeOwnership(take()));
  data.catalog.pop();
  data.catalog[0][4].geometry.sha256=digest('other');
  await deny(create().takeOwnership(take()));
  assert.equal(calls.length,0);
});

test('no account-wide, partial, temporary, ambiguous, stale or disappeared rule can admit an owner',async t=>{
  const {cfg,take,create,data,db}=fixture(t);
  const rule=cfg.rule;
  for(const change of [{prefix:''},{prefix:'docs/'},{enabled:false},{condition:{type:'Age',maxAgeSeconds:3600}},
    {condition:{type:'Date'}},{condition:{type:'Indefinite',extra:true}},{id:''}]){
    cfg.rule={...rule,...change};
    await deny(create().takeOwnership(take()));
  }
  cfg.rule=rule;
  for(const reply of [()=>Response.redirect('https://invalid.invalid'),
    ()=>Response.json({success:true,errors:[],result:{rules:[rule]}},{headers:{location:'https://other.invalid'}}),
    ()=>Response.json({success:false,result:{rules:[rule]}}),
    ()=>Response.json({success:true,errors:[],result:{rules:[rule,rule]}}),
    ()=>Response.json({success:true,errors:[],result:{rules:[rule]},junk:'x'.repeat(262144)}),
    ()=>{throw Error('private upstream failure');}]){
    cfg.reply=reply;
    await deny(create().takeOwnership(take()));
  }
  delete cfg.reply;
  cfg.etag='stale';
  await deny(create().takeOwnership(take()));
  delete cfg.etag;
  cfg.during=()=>{cfg.rule={...rule,id:'replacement'};};
  await deny(create().takeOwnership(take()));
  cfg.during=()=>{data.epoch=randomUUID();};
  await deny(create().takeOwnership(take()));
  assert.equal(db.prepare('select * from originals').get(),undefined);
});

test('KV, signed PUT and media cleanup never inherit an R2 receipt even with no pending rows',async t=>{
  const {take,create,cfg,scope,data}=fixture(t);
  const {epoch}=await create().takeOwnership(take());
  for(const resource of names.slice(1)){
    for(const pending of [false,true]){
      data.pending=pending;
      await deny(create().takeOwnership(take(resource)));
      await deny(create().inspectOwnership({...take(resource),epoch,baseline:scope.baseline,hold:randomUUID()}));
    }
  }
  cfg.rule.enabled=false;
  await deny(create().inspectOwnership({...take(),epoch,baseline:scope.baseline,hold:randomUUID()}));
  cfg.rule.enabled=true;
  await deny(create().takeOwnership(take()));
  await deny(create().resolve({...take(),epoch,request:randomUUID(),token:nonce()}));
});

test('packed migration rejects altered layers and reads only the sealed SQLite copy after ownership',async t=>{
  const {create,take,env,scope,data,storage,calls,db,cfg}=fixture(t);
  const [plan,asset,original,etag,manifest]=data.catalog[0];
  const key='private/plan-v2/'+manifest.id+'/packed-v1.bin';
  const layer=new Uint8Array(300001).fill(91);
  for(const name of ['image','geometry','detail'])manifest[name]={bytes:layer.length,sha256:digest(layer)};
  env.PLAN_HEAD_BATCH_PIN=digest(JSON.stringify([2,scope.org,scope.site,scope.baseline,
    [[plan,asset,original,etag,layerTuple(manifest)]]]));
  const packed=new Uint8Array(3*layer.length).fill(91);
  env.PLAN_STORAGE_KV_MODE='sealed-parts-v1';
  const pins=['command','packed','custody'].map(name=>({name,version:randomUUID()}));
  env.PLAN_STORAGE_ROUTES=JSON.stringify({account:nonce(),command:pins[0],packed:pins[1],custody:pins[2].name});
  env.CF_VERSION_METADATA={id:pins[2].version};
  env.PLAN_STORAGE_ROUTE_TOKEN=nonce();
  let live=false;
  cfg.route=req=>{
    const url=new URL(req.url),pin=pins.find(p=>url.pathname.includes('/scripts/'+p.name+'/'));
    assert.equal(req.method,'GET');
    assert.equal(url.host,'api.cloudflare.com');
    assert.equal(req.headers.get('authorization'),'Bearer '+env.PLAN_STORAGE_ROUTE_TOKEN);
    const bindings=pin===pins[2]?[{name:'STORAGE_CUSTODY',type:'durable_object_namespace',class_name:'StorageCustody'}]:
      [{name:pin===pins[0]?'PLAN_PARTS':'PARTS',type:live?'service':'kv_namespace',entrypoint:'SealedParts',service:'custody'},
        {name:'PLAN_KV_LAYOUT',type:'plain_text',text:'packed-v1'}];
    return Response.json({success:true,errors:[],result:url.pathname.endsWith('/deployments')?
      {deployments:[{strategy:'percentage',versions:[{percentage:100,version_id:pin.version}]}]}:
      {id:pin.version,resources:{bindings}}});
  };
  env.PLAN_IMPORT_PARTS={async get(k,type){
    assert.equal(k,key);
    assert.equal(type,'arrayBuffer');
    return packed.slice().buffer;
  }};
  const seal=()=>create().takeOwnership(take('kv-writers'));
  const read=(k=key)=>readSealedPart(storage,env,k,'stream');
  await deny(seal());
  live=true;
  packed[0]=0;
  await deny(seal());
  assert.throws(()=>read());
  packed[0]=91;
  const {epoch}=await seal();
  assert.throws(()=>read());
  delete env.PLAN_IMPORT_PARTS;
  packed.fill(0);
  const inspect={...take('kv-writers'),epoch,baseline:scope.baseline,hold:randomUUID()};
  assert.equal((await create().inspectOwnership(inspect)).epoch,epoch);
  assert.equal((await seal()).epoch,epoch);
  assert(calls.length>0&&calls.every(req=>req.method==='GET'&&req.redirect==='manual'&&req.url.includes('/workers/scripts/')));
  const bytes=new Uint8Array(await new Response(read()).arrayBuffer());
  assert.equal(bytes.length,packed.length);
  assert(bytes.every(n=>n===91));
  assert.throws(()=>read(key+'?other'));
  db.exec('update part_blocks set data=zeroblob(250000) where n=0');
  assert.throws(()=>read());
  live=false;
  await deny(create().inspectOwnership(inspect));
});

test('presigner proof, stable source seal, native PUT completion barrier and full TTL are all required',async t=>{
  const {create,take,env,cfg,scope,data,db}=fixture(t);
  const origin=read('../vercel-app/app/api/storage/presign/route.ts').match(/https:\/\/[\w.-]+/g).find(jobHoldOrigin);
  assert(origin);
  const mode='source-seal-v1',secret=digest(nonce());
  env.PLAN_STORAGE_UPLOAD_ORIGIN=origin;
  env.PLAN_STORAGE_UPLOAD_MODE=mode;
  env.PLAN_STORAGE_UPLOAD_SECRET=secret;
  delete env.PLAN_R2_JURISDICTION;
  const server={PLAN_STORAGE_UPLOAD_SECRET:secret,PLAN_STORAGE_UPLOAD_MODE:mode,
    PLAN_READER_V3_ORG:scope.org,PLAN_READER_V3_SITE:scope.site,PLAN_HEAD_BATCH_BASELINE:scope.baseline,
    R2_BUCKET:env.PLAN_R2_BUCKET,R2_ACCOUNT_ID:env.PLAN_R2_ACCOUNT_ID};
  const admit=()=>create().takeOwnership(take('signed-uploads'));
  cfg.inspect=req=>inspectUploadGuard(req,server,()=>digest('wrong'));
  data.media=true;
  await deny(admit());
  assert.equal(db.prepare("select * from sqlite_master where name='put_drain'").get(),undefined);
  cfg.inspect=async req=>{
    assert.equal(req.redirect,'manual');
    const ack=await inspectUploadGuard(req,server,()=>env.PLAN_SOURCE_R2_PIN);
    ack.headers.set('location','https://other.invalid');
    return ack;
  };
  await deny(admit());
  assert.equal(db.prepare("select * from sqlite_master where name='put_drain'").get(),undefined);
  let prior;
  cfg.inspect=async req=>{
    assert.equal(req.redirect,'manual');
    const ack=await inspectUploadGuard(req,server,()=>env.PLAN_SOURCE_R2_PIN);
    prior=ack.clone();
    return ack;
  };
  await deny(admit());
  const started=db.prepare('select started from put_drain').get().started;
  t.mock.method(Date,'now',()=>started+610000);
  await deny(admit());
  Date.now.mock.mockImplementation(()=>started+610001);
  data.pending=true;
  await deny(admit());
  data.pending=false;
  const {epoch}=await admit();
  const inspect={...take('signed-uploads'),epoch,baseline:scope.baseline,hold:randomUUID()};
  assert.equal((await create().inspectOwnership(inspect)).epoch,epoch);
  cfg.inspect=()=>prior;
  await deny(create().inspectOwnership(inspect));
});

const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const source=file=>read('../supabase/migrations/'+file);
const install=read('./plan-exclusion-jobs-v3.postgres.sql');
const notices=source('20261229110000_plan_v3_notice_drain.sql');
const prep=source('20261224213500_plan_preparation.sql');
const transport=source('20261226140000_plan_transport.sql');
const ingress=source('20261229081000_plan_v3_ingress.sql');
function section(text,from,to){
  const start=text.indexOf(from),end=text.indexOf(to,start);
  assert.ok(start>=0&&end>start,'missing SQL section '+from);
  return text.slice(start,end);
}

const bin=process.env.PLAN_TEST_PG_BIN;
const require=createRequire(new URL('./plan-command-runtime/package.json',import.meta.url));
let driver;
let AwsClient;
try{driver=require('pg');({AwsClient}=require('aws4fetch'));}catch{}

// Isolated loopback cluster with synthetic data and one ephemeral password.
test('real primary rejects stale, partial or privileged source probes during a live drain',
    {skip:(!bin||!driver)&&'Requires PLAN_TEST_PG_BIN and pg'},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'plan-storage-source-')),data=join(dir,'db');
  const run=(cmd,args)=>{
    const r=spawnSync(join(bin,cmd),args,{encoding:'utf8',timeout:20000,env:{LC_ALL:'C'}});
    if(r.status!==0&&args.includes('start'))throw Error(readFileSync(join(dir,'server.log'),'utf8'));
    assert.equal(r.status,0,r.error?.message??r.stderr);
  };
  let started=false;
  const clients=[];
  t.after(async()=>{
    await Promise.allSettled(clients.map(c=>c.end()));
    if(started)run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);
    rmSync(dir,{recursive:true,force:true});
  });
  const password=randomUUID(),pwfile=join(dir,'pgpass');
  writeFileSync(pwfile,password+'\n',{mode:0o600});
  run('initdb',['-D',data,'--username=postgres','--auth-local=reject','--auth-host=scram-sha-256',
    '--no-locale','--encoding=UTF8','--no-sync','--pwfile='+pwfile]);
  unlinkSync(pwfile);
  const probe=createServer();
  const port=await new Promise((ok,no)=>probe.once('error',no).listen(0,'127.0.0.1',()=>ok(probe.address().port)));
  await new Promise(ok=>probe.close(ok));
  run('pg_ctl',['-D',data,'-l',join(dir,'server.log'),'-o',"-h 127.0.0.1 -k '' -p "+port,'-w','start']);
  started=true;
  const connect=async()=>{
    const c=new driver.Client({host:'127.0.0.1',port,database:'postgres',user:'postgres',password,ssl:false});
    await c.connect();
    clients.push(c);
    await c.query("set cron.log_run='on';set statement_timeout='5s'");
    return c;
  };
  const db=await connect();
  const sql=(q,args)=>db.query(q,args);
  await sql(`
    create role anon;create role authenticated;create role service_role;
    create schema private;
    create table private.plan_v3_fence(singleton boolean primary key default true,org uuid,site text);
    insert into private.plan_v3_fence(singleton) values(true);
    create table private.plan_v3_authority(singleton boolean primary key default true,org uuid,site text,d1_baseline uuid);
    insert into private.plan_v3_authority(singleton) values(true);
    create table private.plan_v3_legacy_days(org uuid,site text);
    create table public.reserves(organization_id uuid,chantier_id text,id text);
    create table public.site_plans(organization_id uuid,chantier_id text,id text,file_type text,
      uri text,uploaded_at timestamptz,revision_number int,deleted_at timestamptz,file_deleted_at timestamptz,
      replaced_by_plan_id text,is_latest_revision boolean);
    create table public.chantiers(organization_id uuid,id text,deleted_at timestamptz);
    create table public.inspection_projects(organization_id uuid,chantier_id text,enabled boolean);
    create table public.tenant_media_objects(organization_id uuid,id uuid,object_key text,bucket text,
      provider text,etag text,updated_at timestamptz,actual_size bigint,status text,deleted_at timestamptz,legacy_url text);
    create table public.tenant_media_links(organization_id uuid,resource_type text,resource_id text,asset_id uuid);
  `);
  await sql(section(prep,'create table private.plan_preparation','-- Called after commit'));
  await sql(section(transport,'alter table private.plan_preparation','-- Both modes'));
  await sql(section(ingress,'alter table private.plan_v3_fence add column drain_org','-- Avoid failing a mixed timer'));
  await sql(section(notices,'create table private.plan_v3_notice_attempts','create function public.server_begin_legacy_notice'));
  await sql('begin;'+install+read('./plan-exclusion-storage-v3.media.sql')+read('./plan-exclusion-storage-v3.postgres.sql')+read('./plan-storage-api-v3.postgres.sql')+'commit;');
  const {create,take,env,data:sample,scope,calls}=fixture(t);
  const {org,site,baseline}=scope;
  const [[plan,asset,key,etag,manifest]]=sample.catalog;
  const job=[org,site,randomUUID(),baseline];
  const fn='plan_storage_api_v3.plan_storage_source_v3(uuid,text,uuid,text,bigint)';
  await sql("create role source_probe login password '"+password+"'");
  const {rows:[{ok}]}=await sql(`select bool_and(not has_function_privilege(rolname,$1,'EXECUTE')) ok
    from pg_roles where rolname in ('source_probe','anon','authenticated','service_role')`,[fn]);
  assert.equal(ok,true);
  await sql('grant usage on schema plan_storage_api_v3 to source_probe;grant execute on function '+fn+' to source_probe');
  assert.deepEqual((await sql("select has_schema_privilege('source_probe','private','usage') as internal, has_function_privilege('source_probe','private.plan_storage_source_v3(uuid,text,uuid,text,bigint)','execute') as direct")).rows,
    [{internal:false,direct:false}]);
  env.PLAN_STORAGE_PG.connectionString='postgresql://source_probe:'+password+'@127.0.0.1:'+port+'/postgres';
  const adapter=create(driver.Pool,AwsClient);
  await sql('insert into public.chantiers values($1,$2)',[org,site]);
  await sql('insert into public.inspection_projects values($1,$2,true)',[org,site]);
  await sql("insert into public.site_plans values($1,$2,$3,'pdf',$4)",[org,site,plan,'btmedia://'+asset]);
  await sql("insert into public.tenant_media_objects values($1,$2,$3,'documents','r2',$4,now(),123,'ready')",
    [org,asset,key,etag]);
  await sql("insert into public.tenant_media_links values($1,'site_plans',$2,$3)",[org,plan,asset]);
  await sql(`insert into private.plan_preparation(org,site,plan,asset,source,etag,payload,r2_manifest)
    select org,site,plan,asset,source,$1,'ok',$2 from private.plan_preparation_sources`,[etag,manifest]);
  await sql('insert into private.plan_job_holds_v3(org,site,adapter,baseline) values($1,$2,$3,$4)',job);
  await sql('update private.plan_v3_fence set drain_org=$1,drain_site=$2',[org,site]);
  await deny(adapter.takeOwnership(take()));
  assert.equal(calls.length,0);
  const {rows:[{job_epoch}]}=await sql("select public.server_plan_job_hold_v3($1,$2,$3,$4,$5,null,$6,$7)->>'epoch' as job_epoch",
    [...job,randomUUID(),nonce(),Date.now()]);
  await sql("insert into public.site_plans values($1,'other','untouched','image')",[org]);
  await sql("insert into public.site_plans values($1,$2,'unexpected','image')",[org,site]);
  await deny(adapter.takeOwnership(take()));
  await sql("delete from public.site_plans where id='unexpected'");
  await sql("insert into private.plan_v3_ingress_jobs(lease,org,site,operation) values(gen_random_uuid(),$1,$2,'publish')",[org,site]);
  await deny(adapter.takeOwnership(take()));
  await sql('delete from private.plan_v3_ingress_jobs');
  await sql('grant update(status) on public.tenant_media_objects to source_probe');
  await deny(adapter.takeOwnership(take()));
  await sql('revoke update(status) on public.tenant_media_objects from source_probe');
  assert.equal(calls.length,0);
  const {epoch}=await adapter.takeOwnership(take());
  const inspect={...take(),epoch,baseline,hold:randomUUID()};
  const inspectNow=()=>adapter.inspectOwnership(inspect);
  assert.equal((await inspectNow()).epoch,epoch);
  const media=()=>adapter.takeOwnership(take('media-jobs'));
  await deny(media());
  const seal=()=>sql('select private.seal_plan_media_v3($1)',[job_epoch]);
  const blocked={code:'55000'};
  await t.test('only one unambiguous soft-deleted PDF link can coexist with the active inventory',async()=>{
    await sql('begin');
    await seal(); // The ordinary one-link path remains valid.
    await sql('rollback');
    await sql(`insert into public.site_plans(organization_id,chantier_id,id,file_type,uri,deleted_at)
      values($1,$2,'prior','pdf',$3,now()-interval '1 day')`,[org,site,'btmedia://'+asset]);
    await sql("insert into public.tenant_media_links values($1,'site_plans','prior',$2)",[org,asset]);
    const invalid=[
      "delete from public.site_plans where id='prior'",
      "update public.site_plans set deleted_at=null,is_latest_revision=false where id='prior'",
      "update public.site_plans set deleted_at='infinity' where id='prior'",
      "update public.site_plans set file_deleted_at=now() where id='prior'",
      "update public.site_plans set file_type='image' where id='prior'",
      "update public.site_plans set replaced_by_plan_id='a' where id='prior'",
      "update public.site_plans set uri='btmedia://'||gen_random_uuid()::text where id='prior'",
      "update public.site_plans set organization_id=gen_random_uuid() where id='prior'",
      "update public.site_plans set chantier_id='other' where id='prior'",
      "update public.tenant_media_links set organization_id=gen_random_uuid() where resource_id='prior'",
      "update public.tenant_media_links set resource_type='reserves' where resource_id='prior'",
      "insert into public.site_plans select * from public.site_plans where id='prior'",
      `insert into public.tenant_media_links select organization_id,resource_type,resource_id,gen_random_uuid()
        from public.tenant_media_links where resource_id='prior'`,
      `insert into public.site_plans(organization_id,chantier_id,id,file_type,uri,deleted_at)
        select organization_id,chantier_id,'another-deleted',file_type,uri,deleted_at from public.site_plans where id='prior';
        insert into public.tenant_media_links select organization_id,resource_type,'another-deleted',asset_id
        from public.tenant_media_links where resource_id='prior'`,
      'alter table public.site_plans disable trigger bt_media_source_rows',
      'alter table public.tenant_media_links disable trigger bt_media_source_truncate',
    ];
    for(const change of invalid){
      await sql('begin');
      try{
        await sql(change);
        await assert.rejects(seal(),blocked,change);
      }finally{await sql('rollback');}
    }
    assert.equal((await sql('select * from private.plan_media_sources_v3')).rowCount,0);
    const other=await connect();
    await other.query("begin;select from public.site_plans where id='prior' for update");
    await assert.rejects(seal(),{code:'55P03'});
    await other.query('rollback');
    await other.query("begin isolation level repeatable read;select from public.site_plans where id='prior'");
    await seal();
    await assert.rejects(other.query("update public.site_plans set deleted_at=null where id='prior'"),{code:'40001'});
    await other.query('rollback');
    assert.deepEqual((await sql('select plan,asset from private.plan_media_sources_v3')).rows,[{plan,asset}]);
    assert.equal((await sql("select from public.tenant_media_links where asset_id=$1",[asset])).rowCount,2);
    await assert.rejects(sql("update public.site_plans set deleted_at=null where id='prior'"),blocked);
    await assert.rejects(sql("update public.site_plans set file_deleted_at=now() where id='prior'"),blocked);
    await assert.rejects(sql("update public.site_plans set chantier_id='other' where id='prior'"),blocked);
    await assert.rejects(sql("delete from public.site_plans where id='prior'"),blocked);
    await assert.rejects(sql("delete from public.tenant_media_links where resource_id='prior'"),blocked);
    await assert.rejects(sql("update public.tenant_media_links set asset_id=gen_random_uuid() where resource_id='prior'"),blocked);
    await assert.rejects(sql("insert into public.tenant_media_links values($1,'site_plans','prior',gen_random_uuid())",[org]),blocked);
    await assert.rejects(sql('truncate public.site_plans'),blocked);
    await assert.rejects(sql('truncate public.tenant_media_links'),blocked);
    await sql("insert into public.tenant_media_links values($1,'site_plans','untouched',gen_random_uuid())",[org]);
  });
  const {epoch:mediaEpoch}=await media();
  assert.notEqual(epoch,mediaEpoch);
  const mediaProbe=()=>adapter.inspectOwnership({...take('media-jobs'),epoch:mediaEpoch,baseline,hold:inspect.hold});
  await assert.rejects(sql("update public.tenant_media_objects set status='delete_pending' where id=$1",[asset]),blocked);
  await assert.rejects(sql("insert into public.tenant_media_objects values($1,gen_random_uuid(),$2,'documents','r2')",[org,key]),blocked);
  await assert.rejects(sql("delete from public.tenant_media_links where asset_id=$1",[asset]),blocked);
  await assert.rejects(sql("insert into public.tenant_media_links values($1,'site_plans',$2,gen_random_uuid())",[org,plan]),blocked);
  await assert.rejects(sql("insert into public.site_plans values($1,$2,'another','pdf')",[org,site]),blocked);
  await assert.rejects(sql("update public.site_plans set uri='replacement' where id=$1",[plan]),blocked);
  await sql("update public.site_plans set uri='unrelated' where id='untouched'");
  await assert.rejects(sql('truncate public.tenant_media_objects'),blocked);
  await assert.rejects(sql('select private.unseal_plan_media_v3($1)',[job_epoch]),blocked);
  await sql("insert into public.tenant_media_objects values($1,gen_random_uuid(),'docs/other.pdf','documents','r2')",[org]);
  assert.equal((await mediaProbe()).epoch,mediaEpoch);
  await sql('alter table public.tenant_media_links disable trigger bt_media_source_rows');
  await deny(mediaProbe());
  await sql('alter table public.tenant_media_links enable always trigger bt_media_source_rows');
  await deny(mediaProbe());
  await sql('update private.plan_job_holds_v3 set released_at=now()');
  await deny(inspectNow());
  await sql('select private.unseal_plan_media_v3($1)',[job_epoch]);
  assert.equal((await sql("update public.site_plans set deleted_at=null where id='prior'")).rowCount,1);
  assert.equal((await sql("delete from public.tenant_media_links where resource_id='prior'")).rowCount,1);
  assert.equal((await sql("delete from public.site_plans where id='prior'")).rowCount,1);
  await sql("update public.tenant_media_objects set status='delete_pending' where id=$1",[asset]);
});
