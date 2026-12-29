import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const source=file=>read('../supabase/migrations/'+file);
const preflight=read('./plan-prepare-preflight-v3.sql');
const install=read('./plan-prepare-pull-v3.postgres.sql');
const prep=source('20261224213500_plan_preparation.sql');
const transport=source('20261226140000_plan_transport.sql');
const ingress=source('20261229081000_plan_v3_ingress.sql');
function section(text,from,to){
  const start=text.indexOf(from),end=text.indexOf(to,start);
  assert.ok(start>=0&&end>start,'missing SQL section '+from);
  return text.slice(start,end);
}

test('preflight is one aggregate SELECT without dispatcher calls, writes or locks',()=>{
  const sql=preflight.replace(/--[^\n]*/g,'').trim();
  assert.match(sql,/^with\s[^;]+;$/i);
  assert.doesNotMatch(sql.replaceAll("'CREATE'","''"),
    /\b(create|insert|update|delete|truncate|alter|drop|call|do|grant|revoke|lock|copy|set|reset|notify)\b/i);
  assert.doesNotMatch(sql,/\bpg_(try_)?advisory|net\.http_post|\bnet\.[\w]+\s*\(/i);
});

const bin=process.env.PLAN_TEST_PG_BIN;
const require=createRequire(new URL('./plan-command-runtime/package.json',import.meta.url));
let driver;
try{driver=require('pg');}catch{}

// Isolated loopback cluster with synthetic data and one ephemeral password.
test('primary preflight reports only aggregates and catches drift, grants and stale work',
    {skip:(!bin||!driver)&&'Requires PLAN_TEST_PG_BIN and pg'},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'plan-preflight-')),data=join(dir,'db');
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
  const db=await connect(),other=await connect();
  const sql=(q,args)=>db.query(q,args),admin=(q,args)=>other.query(q,args);
  const attempt=async cb=>{
    await sql('begin');
    try{await cb();}finally{await sql('rollback');}
  };
  await sql(`
    create role anon; create role authenticated; create role service_role;
    create role poll_owner;
    create schema private authorization poll_owner;
    grant create on schema public to poll_owner;
    create schema cron;
    create table cron.job(jobid bigint primary key,jobname text,schedule text,command text,database text,active boolean);
    create table cron.job_run_details(jobid bigint,command text,status text,end_time timestamptz);
    insert into cron.job values(1,'bt-plan-preparation-v1','30 seconds',
      'select private.dispatch_plan_preparation()',current_database(),true);
    grant usage on schema cron to poll_owner;
    grant select on cron.job,cron.job_run_details to poll_owner;
    create schema net;
    create table net.http_request_queue(id bigint,body text);
    create table net._http_response(created timestamptz,body text);
    create schema ext;
    create extension pgcrypto with schema ext;
    alter extension pgcrypto add table net.http_request_queue;
    alter extension pgcrypto add table net._http_response;
    alter extension plpgsql add table cron.job;
    alter extension plpgsql add table cron.job_run_details;
    revoke usage on schema public from public;
    create table private.plan_v3_fence(singleton boolean primary key default true,org uuid,site text);
    insert into private.plan_v3_fence(singleton) values(true);
  `);
  await sql(section(prep,'create table private.plan_preparation','-- The file must have'));
  await sql(section(transport,'alter table private.plan_preparation','-- Both modes'));
  await sql('create table private.plan_preparation_sources as select org,site,plan,asset,source from private.plan_preparation with no data');
  await sql(section(ingress,'alter table private.plan_v3_fence add column drain_org','insert into private.plan_v3_ingress_jobs(lease,org,site,operation)\n  select lease'));
  await sql(section(ingress,'create or replace function private.refresh_plan_preparation','-- Preserve the existing finish RPC'));
  await sql(section(transport,'create function private.dispatch_plan_preparation(p_capacity','-- The existing v1 claim'));
  // Only extension names change on this disposable cluster. Use real
  // pg_depend membership and grant handling. No network extension runs.
  const substitute=s=>s.replaceAll("'pg_cron'","'plpgsql'").replaceAll("'pg_net'","'pgcrypto'");
  const digest=s=>createHash('sha256').update(s).digest('hex');
  const body=section(install,'create function private.plan_wakeup_retired','$$;').split('as $$')[1];
  assert.ok(preflight.includes(digest(body)));
  const simulated=substitute(preflight).replace(digest(body),digest(substitute(body)));
  await sql(substitute(install));
  const inspect=async(query=simulated)=>{
    await sql('set transaction read only');
    const {rows}=await sql(query);
    assert.equal(rows.length,1);
    assert.ok(Object.values(rows[0]).every(v=>typeof v==='boolean'||(typeof v==='string'&&/^\d+$/.test(v))));
    return rows[0];
  };
  await attempt(async()=>{
    assert.equal((await inspect(preflight)).catalogs_visible,false);
  });
  const clean={on_primary:true,origin_session:true,catalogs_visible:true,cron_logging:true,
    legacy_timer_active:true,legacy_timer_retired:false,other_timers:'0',unfinished_runs:'0',dispatcher_locks:'0',
    dispatchers_absent:false,allocators_match:true,relay_functions_match:true,relay_guards_match:true,
    relay_active_on_legacy_job:false,relay_tick_recent:false,relay_rpc_restricted:true,relay_state_matches:false,
    functions_match:true,queue_guards_match:true,outstanding_tickets:'0',outstanding_leases:'0',
    live_deadlines:'0',open_claims:'0',queued_requests:'0',stored_responses:'0',responses_over_6h:'0',
    extension_components:'0',external_dependents:'0',other_routine_references:'1',webhook_triggers:'0',public_net_objects:'0',
    public_cron_objects:'0',public_stats_objects:'0',public_api_routines:'0',
    other_public_objects:'0',public_database_create:false};
  const expect=patch=>attempt(async()=>assert.deepEqual(await inspect(),{...clean,...patch}));
  await expect({});
  await sql(`
    grant usage on schema net,public to poll_owner;
    grant select on net.http_request_queue,net._http_response,private.plan_preparation,
      private.plan_transport_groups,private.plan_v3_ingress_jobs,private.plan_wakeup_control to poll_owner;
    set role poll_owner;
  `);
  try{await expect({catalogs_visible:false});}finally{await sql('reset role');}
  await admin('begin; select pg_advisory_xact_lock(340317409)');
  try{await expect({dispatcher_locks:'1'});}finally{await admin('rollback');}
  // The SQL observations after handoff do not replace the grant, backlog,
  // dependency or external delivery checks. Retained responses still count.
  await sql('update cron.job set active=false');
  const retired={legacy_timer_active:false,legacy_timer_retired:true};
  await expect(retired);
  await sql('drop function private.dispatch_plan_preparation(integer)');
  await expect({...retired,functions_match:false});
  await sql(`drop function private.dispatch_plan_preparation_v1(integer);
    update private.plan_wakeup_control set mode='active',retired_job_id=1`);
  const waiting={...retired,functions_match:false,dispatchers_absent:true,relay_active_on_legacy_job:true};
  await expect(waiting);
  const tick='floor(extract(epoch from statement_timestamp())/30)::bigint';
  await sql('update private.plan_wakeup_control set last_tick='+tick+'-2');
  await expect(waiting);
  const observed={...waiting,relay_tick_recent:true,relay_state_matches:true};
  await sql('update private.plan_wakeup_control set last_tick='+tick);
  await expect(observed);
  await admin('begin;select pg_advisory_xact_lock(340317409)');
  try{await expect({...observed,dispatcher_locks:'1',relay_state_matches:false});}finally{await admin('rollback');}
  await attempt(async()=>{
    await sql("insert into net._http_response values(now()-interval '48 hours','private')");
    assert.deepEqual((await sql(simulated)).rows[0],{...clean,...observed,stored_responses:'1',responses_over_6h:'1'});
  });
  for(const [change,patch] of [
    ['update cron.job set jobid=2',{relay_active_on_legacy_job:false}],
    ['insert into cron.job select 2,jobname,schedule,command,database,false from cron.job',{legacy_timer_retired:false}],
    ["update private.plan_wakeup_control set mode='shadow'",{relay_active_on_legacy_job:false,relay_tick_recent:false}],
    ['update private.plan_wakeup_control set last_tick='+tick+'+30',{relay_tick_recent:false}],
    ['alter table private.plan_wakeup_control disable trigger bt_wakeup_switch',{relay_guards_match:false}],
    ['alter function public.server_plan_wakeups(bigint,text) security invoker',{relay_functions_match:false}],
    ['grant execute on function public.server_plan_wakeups(bigint,text) to authenticated',{relay_rpc_restricted:false}],
    ['revoke execute on function public.server_plan_wakeups(bigint,text) from service_role',{relay_rpc_restricted:false}],
    ["create function public.server_plan_wakeups() returns int language sql as 'select 1'",{relay_rpc_restricted:false}],
    ['alter function private.next_plan_transport_ticket(boolean) security definer',{allocators_match:false}],
    ["create function private.dispatch_plan_preparation() returns int language sql as 'select 1'",{dispatchers_absent:false}],
  ])await attempt(async()=>{
    await sql(change);
    assert.deepEqual((await sql(simulated)).rows[0],{...clean,...observed,...patch,relay_state_matches:false});
  });
  await sql("update private.plan_wakeup_control set mode='shadow'");
  await sql(section(ingress,'create or replace function private.dispatch_plan_preparation_v1','create or replace function private.next_plan_transport_ticket'));
  await sql(section(transport,'create function private.dispatch_plan_preparation(p_capacity','-- The existing v1 claim'));
  await sql('update cron.job set active=true');
  await sql(`
    update cron.job set schedule='1 minute';
    insert into cron.job values(2,'other','1 minute','SELECT NET.http_post()',current_database(),true);
    insert into cron.job_run_details values(1,null,'failed',null),(1,null,'running',null),
      (2,'select private.dispatch_plan_preparation_v1(2)',null,null);
    insert into net.http_request_queue values(1,'private');
    insert into net._http_response values(now(),'private'),(now()-interval '48 hours','private');
    insert into private.plan_preparation(org,site,plan,asset,source,ticket,deadline)
      values(gen_random_uuid(),'demo','a',gen_random_uuid(),'{}',gen_random_uuid(),now()+interval '1 minute');
    insert into private.plan_transport_groups(id,org,site,store,lease,retry_at,deadline)
      values(gen_random_uuid(),gen_random_uuid(),'demo','kv',gen_random_uuid(),now(),now()-interval '1 day');
    grant usage on schema net to public;
    grant select on net.http_request_queue to public;
    grant select(created) on net._http_response to public;
    grant select on cron.job to public;
    grant usage on schema public to public;
    create function public.example_api() returns int language sql as 'select 1';
    alter function public.example_api() depends on extension pgcrypto;
    grant select on private.plan_transport_groups to public;
    create sequence net.synthetic_counter;
    alter extension pgcrypto add sequence net.synthetic_counter;
    alter table net.http_request_queue alter column id set default nextval('net.synthetic_counter');
    create type net.synthetic_state as enum ('ok');
    alter extension pgcrypto add type net.synthetic_state;
    create type net.synthetic_result as (s net.synthetic_state);
    alter extension pgcrypto add type net.synthetic_result;
    create view private.net_watch as select id from net.http_request_queue;
    create function private.net_count() returns bigint language sql as
      'select count(*) from "net" .http_request_queue';
    create schema supabase_functions;
    create function supabase_functions.http_request() returns trigger language plpgsql as
      'begin return null; end';
    create trigger test_webhook after insert on private.plan_preparation
      for each row execute function supabase_functions.http_request();
    alter table private.plan_preparation disable trigger bt_v3_ingress_rows;
    alter function private.dispatch_plan_preparation(integer) security definer;
    set cron.log_run='off';
  `);
  const changes={cron_logging:false,legacy_timer_active:false,other_timers:'2',unfinished_runs:'2',
    queued_requests:'1',stored_responses:'2',responses_over_6h:'1',outstanding_tickets:'1',
    outstanding_leases:'1',live_deadlines:'1',open_claims:'1',public_net_objects:'2',public_cron_objects:'1',
    extension_components:'2',external_dependents:'2',other_routine_references:'2',webhook_triggers:'1',
    public_api_routines:'1',other_public_objects:'1',
    queue_guards_match:false,functions_match:false};
  await expect(changes);
  await sql('alter function private.dispatch_plan_preparation(integer) security invoker');
  await expect({...changes,functions_match:true});
  await sql('create function private.dispatch_plan_preparation() returns int language sql as $$select 1$$');
  await expect(changes);
  await sql('drop function private.dispatch_plan_preparation(integer)');
  await expect(changes);
});
