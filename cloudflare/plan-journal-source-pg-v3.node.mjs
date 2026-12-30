import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,unlinkSync} from 'node:fs';
import {collectInitialPlanViews} from './plan-journal-source-v3.mjs';
import {randomUUID,createHash} from 'node:crypto';
import {createServer} from 'node:net';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const bin=process.env.PLAN_TEST_PG_BIN;
const require=createRequire(import.meta.url);
let pg;
try { pg=require('pg'); } catch {}
test('isolated Supabase source, actual RPCs, role transitions and RLS',
  {skip:(!bin||!pg)&&'Requires PLAN_TEST_PG_BIN and pg'},async t=>{
  // Loopback only. Generate a fresh credential for this local disposable cluster.
  const dir=mkdtempSync(join(tmpdir(),'plan-journal-source-'));
  const data=join(dir,'pg');
  const run=(cmd,args)=>{
    const r=spawnSync(join(bin,cmd),args,{encoding:'utf8',timeout:20000,env:{LC_ALL:'C'}});
    if(r.status!==0&&args.includes('start'))throw Error(readFileSync(join(dir,'server.log'),'utf8'));
    assert.equal(r.status,0,r.error?.message??r.stderr);
  };
  const clients=[];let started=false,db;
  t.after(async()=>{
    try{await Promise.allSettled([...clients,db].filter(Boolean).map(c=>c.end()));}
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
  // Test database only. Original RLS RPC bodies, synthetic authentication,
  // private service view, account, preparation metadata and external guards.
  const read=file=>readFileSync(process.env.PLAN_TEST_MIGRATIONS?join(process.env.PLAN_TEST_MIGRATIONS,file):
    new URL('../supabase/migrations/'+file,import.meta.url),'utf8');
  const rpc=read('20261225012800_plan_read_statements.sql');
  const a=rpc.indexOf('CREATE OR REPLACE FUNCTION public.plan_open_visible');
  const b=rpc.indexOf('CREATE OR REPLACE FUNCTION public.server_open_prepared_plan');
  assert.ok(a>=0&&b>a);
  const org=randomUUID(),actor=randomUUID(),session=randomUUID(),site='site',epoch=randomUUID(),asset=randomUUID();
  const issuer='https://invalid.invalid/auth/v1',generation=randomUUID(),snapshotId=randomUUID();
  const uri='btmedia://'+asset,plan='drawing',etag='test';
  const binding=createHash('sha256').update(JSON.stringify([2,org,site,plan,asset,etag,1])).digest('hex');
  await db.query(`
    create role anon;create role authenticated;create role service_role;
    create role operator_fixture login noinherit password '${password}';
    grant authenticated to operator_fixture;
    create schema private;
    create schema auth;
    grant usage on schema auth to authenticated;
    grant usage on schema private to operator_fixture;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function public.auth_user_org() returns uuid language sql stable as $$
      select '${org}'::uuid where auth.uid()='${actor}'::uuid $$;
    create function public.auth_user_role() returns text language sql stable as $$ select 'admin'::text $$;
    create table public.organization_memberships(organization_id uuid,user_id uuid,role text,
      role_version bigint,company_id text,permissions_override jsonb,status text);
    insert into public.organization_memberships values('${org}','${actor}','admin',1,null,'{}','active');
    create table public.chantiers(id text,organization_id uuid,name text,deleted_at timestamptz);
    insert into public.chantiers values('site','${org}','Pilot',null);
    create table public.inspection_projects(organization_id uuid,chantier_id text,enabled boolean,ai_enabled boolean);
    insert into public.inspection_projects values('${org}','site',true,false);
    create table public.site_plans(id text,organization_id uuid,chantier_id text,name text,building text,
      level text,revision_code text,revision_number int,file_type text,uri text,uploaded_at timestamptz,
      created_at timestamptz,deleted_at timestamptz,file_deleted_at timestamptz,replaced_by_plan_id text,
      is_latest_revision boolean);
    insert into public.site_plans values ('drawing','${org}','site','A',null,null,'001',1,'pdf','${uri}',
      now(),now(),null,null,null,true);
    create table public.reserves(id text,organization_id uuid,chantier_id text,title text,status text,kind text,
      plan_id text,plan_number int,plan_x real,plan_y real,archived_at timestamptz,deleted_at timestamptz,
      created_at timestamptz);
    insert into public.reserves values('row','${org}','site','Pin','open','a','drawing',1,1,1,null,null,now());
    create table public.tenant_media_objects(id uuid,organization_id uuid,provider text,bucket text,object_key text,
      status text,legacy_url text,deleted_at timestamptz);
    insert into public.tenant_media_objects values('${asset}','${org}','r2','documents','file.pdf','ready',null,null);
    create table public.tenant_media_links(organization_id uuid,resource_type text,resource_id text,asset_id uuid,slot text);
    create table private.plan_preparation(org uuid,site text,plan text,asset uuid,source jsonb,etag text,version int,
      payload jsonb,r2_manifest jsonb);
    insert into private.plan_preparation values('${org}','site','drawing','${asset}',
      jsonb_build_object('ref','${uri}','key','file.pdf'),'test',1,'{}',jsonb_build_object('version',2,'binding','${binding}'));
    create view private.plan_preparation_sources as select org,site,plan,asset,source from private.plan_preparation;
    create table private.plan_v3_authority(singleton boolean,org uuid,site text,d1_baseline uuid);
    insert into private.plan_v3_authority values(true,'${org}','site',null);
    create function private.plan_v3_authority_locked(uuid,text) returns boolean language sql as $$
      select $1='${org}' and $2='site' $$;
    create function private.plan_v3_actor_live(uuid,text,uuid,uuid) returns boolean language sql as $$
      select $1='${org}' and $2='site' and $3='${actor}' and $4='${session}' $$;
    create function public.server_plan_read_v2(uuid,text,text,int,boolean) returns jsonb language sql as $$
      select jsonb_build_object(
        'authority',jsonb_build_object('user_id',$1,'organization_id',p.organization_id,'role','admin',
          'membership_status','active','permissions_override','{}'::jsonb),
        'control',jsonb_build_object('enabled',true,'photos_private',true,'documents_private',true),
        'project',$2,'plan',$3,'uri',p.uri,'uploaded_at',p.uploaded_at,'revision_number',p.revision_number,
        'enabled',false,'prepared',jsonb_build_object('version',2,'etag',j.etag,'assetId',j.asset,'manifest',j.r2_manifest),
        'review',jsonb_build_object('asset',j.asset,'page',1,'examples','[]'::jsonb,'references','[]'::jsonb,
          'memory',jsonb_build_object('version',0,'revisions','[]'::jsonb)),
        'candidates',jsonb_build_array(jsonb_build_object('asset_id',m.id,'organization_id',m.organization_id,
          'provider',m.provider,'bucket',m.bucket,'object_key',m.object_key,'status',m.status,
          'legacy_url',m.legacy_url,'resource_type','site_plans','resource_id',p.id)))
      from public.site_plans p join private.plan_preparation j on j.plan=p.id join public.tenant_media_objects m
        on m.id=j.asset where p.id=$3 and p.chantier_id=$2 and p.organization_id=j.org $$;
    revoke all on function public.server_plan_read_v2(uuid,text,text,int,boolean) from public;
    grant execute on function public.server_plan_read_v2(uuid,text,text,int,boolean) to operator_fixture;
    grant select on all tables in schema private,public to operator_fixture;
    grant select on public.reserves,public.site_plans,public.chantiers to authenticated;
    alter table public.reserves enable row level security;
    alter table public.site_plans enable row level security;
    alter table public.chantiers enable row level security;
    create policy fixture_reserves on public.reserves for select to operator_fixture using (true);
    create policy fixture_plans on public.site_plans for select to operator_fixture using (true);
    create policy fixture_sites on public.chantiers for select to operator_fixture using (true);
    create policy visible_reserves on public.reserves for select to authenticated using (organization_id=public.auth_user_org());
    create policy visible_plans on public.site_plans for select to authenticated using (organization_id=public.auth_user_org());
    create policy visible_sites on public.chantiers for select to authenticated using (organization_id=public.auth_user_org());
    ${rpc.slice(a,b)}
    ${read('20261226143001_mobile_sync_visible_v2.sql')}
  `);
  const pool=new pg.Pool({host:'127.0.0.1',port,database:'postgres',user:'operator_fixture',password,ssl:false,max:1});
  clients.push(pool);
  const token='test.'+Buffer.from(JSON.stringify({iss:issuer,aud:'authenticated',role:'authenticated',
    sub:actor,session_id:session,exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')+'.test';
  const source={org,site,epoch,generation,snapshotId,issuer,syncLists:true,
    approved:[{actor,role:'admin',roleVersion:1,companyId:null,permissionsOverride:{},
      approvedUntil:Date.now()+3600000,mediaUntil:Date.now()+60000}]};
  const collect=()=>collectInitialPlanViews({source,pool,
    auth:{getUser:async()=>({data:{user:{id:actor}}})},sessionsForSite:async()=>[{token}],
    verifyFrozenSource:async()=>true,verifyAsset:async()=>true});
  const result=await collect();
  assert.equal(JSON.parse(result.manifest).at(-1).length,5);
  assert.deepEqual((await pool.query("select current_user as login,current_setting('request.jwt.claim.sub',true) as actor")).rows,
    [{login:'operator_fixture',actor:''}]);
  await db.query('drop policy visible_reserves on public.reserves');
  await assert.rejects(collect(),/PLAN_JOURNAL_SOURCE_UNAVAILABLE/);
  await db.query('create policy visible_reserves on public.reserves for select to authenticated using (organization_id=public.auth_user_org())');
  assert.equal((await collect()).head.digest,result.head.digest);
  await db.query('update private.plan_v3_authority set d1_baseline=gen_random_uuid()');
  await assert.rejects(collect(),/PLAN_JOURNAL_SOURCE_UNAVAILABLE/);
  await db.query('update private.plan_v3_authority set d1_baseline=null; grant execute on function public.server_plan_read_v2(uuid,text,text,int,boolean) to authenticated');
  await assert.rejects(collect(),/PLAN_JOURNAL_SOURCE_UNAVAILABLE/);
});
