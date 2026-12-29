import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,unlinkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const sql=readFileSync(new URL('./plan-media-quarantine-v3.sql',import.meta.url),'utf8');

test('one SELECT with no DDL, DML, grants, dispatch or locks',()=>{
  const text=sql.replace(/--[^\n]*/g,'').trim();
  assert.match(text,/^with\s[^;]+;$/i);
  assert.doesNotMatch(text,/\b(insert|update|delete|grant|revoke|alter|drop|lock|notify|set|create|call|copy|truncate|do|execute)\b|pg_advisory|net\.http/i);
});

const bin=process.env.PLAN_TEST_PG_BIN;
const require=createRequire(import.meta.url);
let pg;
try { pg=require('pg'); } catch {}
test('read-only aggregate detects orphan, ambiguous and cross-tenant cases on isolated PostgreSQL',
  {skip:(!bin||!pg)&&'Requires PLAN_TEST_PG_BIN and pg'},async t=>{
  // Loopback only. Generate a fresh credential for this local disposable cluster.
  const dir=mkdtempSync(join(tmpdir(),'media-quarantine-'));
  const data=join(dir,'pg');
  const run=(cmd,args)=>{
    const r=spawnSync(join(bin,cmd),args,{encoding:'utf8',timeout:20000,env:{LC_ALL:'C'}});
    if(r.status!==0&&args.includes('start'))throw Error(readFileSync(join(dir,'server.log'),'utf8'));
    assert.equal(r.status,0,r.error?.message??r.stderr);
  };
  let started=false,db;
  t.after(async()=>{
    try{if(db)await db.end();}
    finally{
      if(started)run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);
      rmSync(dir,{recursive:true,force:true});
    }
  });
  const password=randomUUID(), file=join(dir,'password');
  writeFileSync(file,password+'\n',{mode:0o600});
  run('initdb',['-D',data,'--username=postgres','--auth-local=reject','--auth-host=scram-sha-256',
    '--no-locale','--encoding=UTF8','--no-sync','--pwfile='+file]);
  unlinkSync(file);
  const probe=createServer();
  const port=await new Promise((ok,no)=>probe.once('error',no).listen(0,'127.0.0.1',()=>ok(probe.address().port)));
  await new Promise(ok=>probe.close(ok));
  run('pg_ctl',['-D',data,'-l',join(dir,'server.log'),'-o',"-h 127.0.0.1 -k '' -p "+port,'-w','start']);
  started=true;
  db=new pg.Client({host:'127.0.0.1',port,database:'postgres',user:'postgres',password,ssl:false});
  await db.connect();
  const audit=async()=>{
    await db.query("begin read only; set local statement_timeout='5s'");
    try {
      const result=await db.query(sql);
      assert.equal(result.rowCount,1);
      const row=result.rows[0];
      for(const value of Object.values(row))assert.match(String(value),/^(?:[0-9]+|true|false)$/);
      return Object.fromEntries(Object.entries(row).map(([k,v])=>[k,typeof v==='boolean'?v:Number(v)]));
    } finally {await db.query('rollback');}
  };
  await db.query(`
    create role anon;
    create role authenticated;
    create schema private;
    create schema storage;
    create table private.media_cutover_quarantine(id int,provider text,bucket text,object_key text,
      resource_type text,resource_id text,slot text,media_ref text,resolved_at timestamptz);
    create table private.fixture_refs(organization_id int,resource_type text,resource_id text,slot text,media_ref text);
    create function private.current_media_references() returns setof private.fixture_refs
      language sql stable as $$ select * from private.fixture_refs $$;
    create function private.media_url_parts(text,out provider text,out bucket text,out object_key text)
      returns record language sql immutable as $$
        select case when $1 like 'r2:%' or $1 like 'supabase:%' then split_part($1,':',1) end,
               split_part($1,':',2),split_part($1,':',3)
      $$;
    create function public.private_media_storage_enforced() returns boolean language sql stable as $$select true$$;
    create table public.tenant_media_objects(id uuid default gen_random_uuid(),organization_id int,provider text,
      bucket text,object_key text,status text);
    create table public.tenant_media_links(organization_id int,asset_id uuid,resource_type text,resource_id text,slot text);
    create table private.plan_preparation_sources(org int,plan int,asset uuid);
    create table public.site_plans(id int,organization_id int,chantier_id int,uri text);
    create table public.chantiers(id int);
    create table storage.objects(id serial,bucket_id text,name text,metadata jsonb);
    create table storage.buckets(id text,public boolean);
    insert into storage.buckets values ('photos',false),('documents',false);
    insert into storage.objects(bucket_id,name,metadata)
      select bucket,name,jsonb_build_object('eTag',etag,'size',bytes)
      from (values
        ('photos','a',repeat('A',32),123),
        ('photos','b','"'||repeat('a',32)||'"',123),
        ('photos','c',repeat('a',32),456),
        ('documents','d',repeat('a',32),123),
        ('documents','e',repeat('e',32),0),
        ('documents','f',repeat('f',32),23),
        ('photos','g',null,123),
        ('photos','h','multipart-1',8),
        ('photos','i','multipart-1',8)
      ) x(bucket,name,etag,bytes);
    insert into private.media_cutover_quarantine(id,provider,bucket,object_key)
      select id,'supabase',bucket_id,name from storage.objects;
    insert into private.media_cutover_quarantine(id,provider,bucket,object_key)
      values (10,'supabase','photos','absent');
    insert into private.media_cutover_quarantine(id,provider,bucket,object_key,resolved_at)
      values (11,'supabase','photos','resolved',now());
    insert into private.media_cutover_quarantine
      values (12,'r2','documents','missing/plan','site_plans','12','uri','r2:documents:missing/plan',null);
    insert into public.site_plans values (12,null,1,'r2:documents:missing/plan');
    insert into public.tenant_media_objects(organization_id,provider,bucket,object_key,status)
      values (1,'r2','photos','new/a','ready'),(2,'r2','documents','one/f','legacy'),
             (1,'r2','documents','two/f','ready'),(1,'r2','documents','old/e','deleted'),
             (1,'r2','photos','new/h','ready');
    insert into private.fixture_refs values
      (1,'photos','1','uri','r2:photos:new/a'),(2,'photos','2','uri','r2:photos:new/a'),
      (null,'site_plans','12','uri','r2:documents:missing/plan');
    insert into private.fixture_refs select 1,'photos','3','uri','btmedia://'||id from public.tenant_media_objects where object_key='new/h';
    insert into public.tenant_media_links
      select 1,id,'photos','1',slot from public.tenant_media_objects cross join (values('auto'),('uri')) s(slot)
      where object_key='new/a';
    insert into public.tenant_media_links select 1,id,'photos','3','auto' from public.tenant_media_objects where object_key='new/h';
    insert into private.plan_preparation_sources select 2,42,id from public.tenant_media_objects where object_key='one/f';
  `);
  assert.deepEqual(await audit(),{
    owned_hosted_refs:3,tenantless_hosted_refs:1,unresolved_owned_refs:1,unlinked_registry_assets:2,
    unregistered_objects:9,unregistered_outside_quarantine:0,
    supabase_rows:10,missing_objects:1,ambiguous_names:1,same_names:2,similar_metadata:1,
    unmatched:5,unmatched_photos:3,unmatched_documents:2,unmatched_with_deleted_name:1,
    empty_objects:1,repeated_metadata_rows:2,repeated_metadata_groups:1,
    unresolved_rows:11,r2_rows:1,exact_owned_url_matches:0,exact_registry_matches:0,
    tenantless_plans_without_site:1,plan_sources:1,distinct_r2_plan_assets:1,
    plan_sources_without_owned_asset:0,plan_sources_in_quarantine:0,
    private_buckets:2,private_mode:true,client_can_read_quarantine:false
  });
  await db.query(`
    grant select on private.media_cutover_quarantine to authenticated;
    update storage.buckets set public=true where id='photos';
    insert into public.chantiers values (1);
    insert into private.plan_preparation_sources select 1,12,id from public.tenant_media_objects where object_key='one/f';
    insert into storage.objects(bucket_id,name) values ('photos','unexpected');
    insert into private.fixture_refs values(1,'photos','new','uri','supabase:photos:a');
    insert into public.tenant_media_objects(organization_id,provider,bucket,object_key,status)
      values (2,'supabase','photos','a','ready');
  `);
  const changed=await audit();
  assert.equal(changed.unregistered_outside_quarantine,1);
  assert.equal(changed.unresolved_owned_refs,2);
  assert.equal(changed.exact_owned_url_matches,1);
  assert.equal(changed.exact_registry_matches,1);
  assert.equal(changed.tenantless_plans_without_site,0);
  assert.equal(changed.plan_sources_without_owned_asset,1);
  assert.equal(changed.plan_sources_in_quarantine,1);
  assert.equal(changed.client_can_read_quarantine,true);
  assert.equal(changed.private_buckets,1);
});
