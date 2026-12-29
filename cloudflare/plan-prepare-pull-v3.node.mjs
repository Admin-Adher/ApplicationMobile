import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const source=file=>read('../supabase/migrations/'+file);
const install=read('./plan-prepare-pull-v3.postgres.sql');
const prep=source('20261224213500_plan_preparation.sql');
const transport=source('20261226140000_plan_transport.sql');
const ingress=source('20261229081000_plan_v3_ingress.sql');
function section(text,from,to){
  const start=text.indexOf(from),end=text.indexOf(to,start);
  assert.ok(start>=0&&end>start,'missing SQL section '+from);
  return text.slice(start,end);
}

test('pull installs one restricted RPC and retains the original preparation selection',()=>{
  assert.doesNotMatch(install,/\b(?:drop|truncate table|cron\.(?:un)?schedule|net\.http_post|lock table cron\.)\b/i);
  assert.equal(install.match(/\bgrant\b/gi)?.length,1);
  assert.match(install,/grant execute on function public\.server_plan_wakeups\(bigint,text\) to service_role;/);
  assert.equal(install.match(/perform private\.plan_wakeup_retired\(ctl.retired_job_id\)/g)?.length,2);
  const candidates=s=>section(s,'with candidates as (','returning j.ticket').replace(/\s+/g,' ');
  assert.equal(candidates(install),candidates(ingress));
});

const bin=process.env.PLAN_TEST_PG_BIN;
const require=createRequire(new URL('./plan-command-runtime/package.json',import.meta.url));
let driver;
try{driver=require('pg');}catch{}

// Isolated loopback cluster with synthetic data and one ephemeral password.
test('PostgreSQL pull, fenced scopes, duplicate ticks, retirement and allocator drift',
    {skip:(!bin||!driver)&&'Requires PLAN_TEST_PG_BIN and pg'},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'plan-pull-')),data=join(dir,'db');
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
  const one=async(q,args)=>(await sql(q,args)).rows[0];
  const attempt=async cb=>{
    await sql('begin');
    try{await cb();}finally{await sql('rollback');}
  };
  const tick='floor(extract(epoch from clock_timestamp())/30)::bigint';
  const activation="update private.plan_wakeup_control set mode='active',retired_job_id=1";
  const poll=async(mode='active',offset=0)=>{
    const {result}=await one('select public.server_plan_wakeups('+tick+'+$1::bigint,$2) result',[offset,mode]);
    assert.deepEqual(Object.keys(result).sort(),['mode','tick','tickets']);
    assert.equal(result.mode,mode);
    assert.ok(Number.isSafeInteger(result.tick));
    assert.ok(Array.isArray(result.tickets)&&result.tickets.length<=2);
    assert.equal(new Set(result.tickets).size,result.tickets.length);
    for(const id of result.tickets)assert.match(id,/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
    return result;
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
    set role poll_owner;
    create table private.plan_v3_fence(singleton boolean primary key default true,org uuid,site text);
    insert into private.plan_v3_fence(singleton) values(true);
  `);
  await sql(section(prep,'create table private.plan_preparation','-- The file must have'));
  await sql(section(transport,'alter table private.plan_preparation','-- Both modes'));
  await sql('create table private.plan_preparation_sources as select org,site,plan,asset,source from private.plan_preparation with no data');
  await sql(section(ingress,'alter table private.plan_v3_fence add column drain_org','insert into private.plan_v3_ingress_jobs(lease,org,site,operation)\n  select lease'));
  await sql(section(ingress,'create or replace function private.refresh_plan_preparation','-- Preserve the existing finish RPC'));
  await sql(section(transport,'create function private.dispatch_plan_preparation(p_capacity','-- The existing v1 claim'));
  await sql(`insert into private.plan_preparation_sources
    select '00000000-0000-0000-0000-000000000001'::uuid,site,plan,gen_random_uuid(),'{}'::jsonb
    from (values ('open','a'),('open','b'),('open','c'),('closed','0')) f(site,plan)`);
  await attempt(async()=>{
    await sql(install);
    await admin('update cron.job set active=false');
    await sql('drop function private.dispatch_plan_preparation(int),private.dispatch_plan_preparation_v1(int)');
    // An ordinary schema named cron is insufficient even when everything else matches.
    await assert.rejects(sql(activation),/PLAN_WAKEUP_UNPROVEN/);
  });
  await admin('update cron.job set active=true');
  // The embedded cluster has no pg_cron. Attach the synthetic catalogs to
  // a real extension, substituting ONLY its name in this isolated fixture.
  await admin('alter extension plpgsql add table cron.job; alter extension plpgsql add table cron.job_run_details');
  assert.equal(install.match(/e.extname='pg_cron'/g)?.length,1);
  await sql(install.replace("e.extname='pg_cron'","e.extname='plpgsql'"));
  assert.deepEqual(await one('select mode,retired_job_id,last_tick from private.plan_wakeup_control'),
    {mode:'shadow',retired_job_id:null,last_tick:null});
  assert.equal((await one("select has_table_privilege('cron.job','UPDATE') allowed")).allowed,false);
  for(const role of ['anon','authenticated','service_role']){
    await sql('set role '+role);
    await assert.rejects(sql("update private.plan_wakeup_control set mode='active'"),{code:'42501'});
    await assert.rejects(sql('select private.plan_wakeup_retired(1)'),{code:'42501'});
    if(role!=='service_role')await assert.rejects(poll('shadow'),{code:'42501'});
  }
  assert.deepEqual((await poll('shadow')).tickets,[]);
  assert.deepEqual((await poll('shadow')).tickets,[]);
  await assert.rejects(poll(),/PLAN_WAKEUP_MODE/);
  await assert.rejects(sql('select public.server_plan_wakeups('+tick+')'),{code:'42883'});
  for(const mode of [null,'','ACTIVE','shadow '])await assert.rejects(poll(mode),/PLAN_WAKEUP_REQUEST/);
  for(const n of [-1,1,null])await assert.rejects(poll('shadow',n),/PLAN_WAKEUP_REQUEST/);
  await sql('set role poll_owner');
  assert.equal((await one('select count(*)::int n from private.plan_preparation')).n,0);
  assert.equal((await one('select active from cron.job')).active,true);

  // Rehearse legacy -> pull -> legacy entirely in the disposable cluster.
  // The fake network function records only synthetic tickets. There is no
  // network extension, cron daemon or external connection in this fixture.
  await t.test('restored dispatchers resume pending plans exactly once after a drained handoff',async()=>{
    const snapshot=async()=>one(`select (select to_jsonb(j) from cron.job j where jobid=1) as job,
      (select to_jsonb(c) from private.plan_wakeup_control c) as ctl,
      array_agg(oid order by proname) as ids,
      jsonb_agg(jsonb_build_array(proname,proowner,proacl,
        encode(sha256(convert_to(pg_get_functiondef(oid),'UTF8')),'hex')) order by proname) as functions
      from pg_proc where pronamespace='private'::regnamespace
        and proname in ('dispatch_plan_preparation_v1','dispatch_plan_preparation')`);
    const before=await snapshot();
    assert.equal(before.functions.length,2);
    const {ms}=await one('select mod(floor(extract(epoch from clock_timestamp())*1000)::bigint,30000)::int ms');
    if(ms>27000)await delay(30025-ms);
    await attempt(async()=>{
      await sql(`
        set local role postgres;
        create schema net authorization poll_owner;
        set local role poll_owner;
        create table net.recorded(ticket uuid primary key);
        create function net.http_post(url text,body jsonb,timeout_milliseconds integer)
          returns bigint language plpgsql set search_path='' as $$
          begin
            if body is distinct from jsonb_build_object('ticket',body->>'ticket') or timeout_milliseconds<>110000
            then raise exception 'unexpected dispatch'; end if;
            insert into net.recorded values((body->>'ticket')::uuid);
            return 1;
          end $$;
        create temporary table saved_dispatchers as
          select proname,pg_get_functiondef(oid) as def from pg_proc where pronamespace='private'::regnamespace
            and proname in ('dispatch_plan_preparation_v1','dispatch_plan_preparation');
        update private.plan_v3_fence set drain_org=(select org from private.plan_preparation_sources limit 1),
          drain_site='closed';
        insert into private.plan_preparation_sources
          select org,site,'d',gen_random_uuid(),source from private.plan_preparation_sources where plan='a';
      `);
      await sql(section(prep,'create function public.server_claim_plan_preparation','-- Preserve the existing caller-RLS'));
      await sql(section(ingress,'create or replace function public.server_finish_plan_preparation',
        'create or replace function public.server_finish_plan_transport'));
      const cleared=async()=>one(`select not exists(select from private.plan_v3_ingress_jobs)
        and not exists(select from private.plan_preparation where ticket is not null or lease is not null)
        and not exists(select from private.plan_transport_groups where ticket is not null or lease is not null) as drained`);
      const complete=async ticket=>{
        const claim=async()=>one("select public.server_claim_plan_preparation($1)->>'lease' as lease",[ticket]);
        const {lease}=await claim();
        assert.ok(lease);
        assert.equal((await claim()).lease,null);
        assert.equal((await cleared()).drained,false);
        const finish=async()=>one("select public.server_finish_plan_preparation($1,repeat('x',100),'test',null) ok",[lease]);
        assert.equal((await finish()).ok,true);
        assert.equal((await finish()).ok,false);
      };
      assert.equal((await one('select private.dispatch_plan_preparation(1) sent')).sent,1);
      const first=(await one('select ticket from net.recorded')).ticket;
      await complete(first);
      assert.equal((await cleared()).drained,true);
      await sql(`set local role postgres;update cron.job set active=false where jobid=1;set local role poll_owner;
        drop function private.dispatch_plan_preparation(int),private.dispatch_plan_preparation_v1(int) restrict`);
      await sql(activation);
      const batch=await poll();
      assert.equal(batch.tickets.length,2);
      assert.equal((await one('select count(*)::int n from net.recorded')).n,1);
      await sql("update private.plan_wakeup_control set mode='shadow'");
      assert.deepEqual((await poll('shadow')).tickets,[]);
      assert.equal((await cleared()).drained,false);
      for(const ticket of batch.tickets)await complete(ticket);
      assert.equal((await cleared()).drained,true);
      await sql(`
        do $$ declare d text; begin
          for d in select def from saved_dispatchers order by proname desc loop execute d; end loop;
        end $$;
        revoke all on function private.dispatch_plan_preparation_v1(integer),
          private.dispatch_plan_preparation(integer) from public,anon,authenticated,service_role;
        set local role postgres;update cron.job set active=true where jobid=1;set local role poll_owner;
      `);
      const restored=await snapshot();
      assert.deepEqual(restored.functions,before.functions);
      assert.deepEqual(restored.job,before.job);
      assert.deepEqual(restored.ctl,{...before.ctl,last_tick:batch.tick,retired_job_id:1});
      assert.equal((await one('select private.dispatch_plan_preparation() sent')).sent,1);
      const last=(await one('select ticket from net.recorded where ticket<>$1',[first])).ticket;
      assert.equal(new Set([first,...batch.tickets,last]).size,4);
      await complete(last);
      assert.equal((await one('select private.dispatch_plan_preparation() sent')).sent,0);
      assert.equal((await cleared()).drained,true);
      assert.deepEqual((await sql(`select plan from private.plan_preparation
        where attempts=1 and payload is not null order by plan`)).rows.map(r=>r.plan),['a','b','c','d']);
      assert.equal((await one("select count(*)::int n from private.plan_preparation where site='closed'")).n,0);
    });
    assert.deepEqual(await snapshot(),before);
    assert.equal((await one('select count(*)::int n from private.plan_preparation')).n,0);
  });

  await admin('update cron.job set active=false');
  await assert.rejects(sql(activation),/PLAN_WAKEUP_UNPROVEN/);
  await sql('drop function private.dispatch_plan_preparation(int)');
  await assert.rejects(sql(activation),/PLAN_WAKEUP_UNPROVEN/);
  await sql('drop function private.dispatch_plan_preparation_v1(int)');
  await admin('update cron.job set active=true');
  await assert.rejects(sql(activation),/PLAN_WAKEUP_UNPROVEN/);
  await admin('update cron.job set active=false');
  await admin("insert into cron.job_run_details values(1,null,'failed',null),(1,null,'succeeded',null)");
  await sql(activation);
  await assert.rejects(sql('update private.plan_wakeup_control set retired_job_id=2'),/PLAN_WAKEUP_CONTROL/);
  await assert.rejects(sql('truncate private.plan_wakeup_control'),/PLAN_WAKEUP_CONTROL/);
  await assert.rejects(sql('delete from private.plan_wakeup_control'),/PLAN_WAKEUP_CONTROL/);
  await assert.rejects(poll('shadow'),/PLAN_WAKEUP_MODE/);
  await assert.rejects(poll('active',-1),/PLAN_WAKEUP_REQUEST/);
  await assert.rejects(poll('active',1),/PLAN_WAKEUP_REQUEST/);
  await attempt(async()=>{
    await sql('set transaction isolation level repeatable read');
    await assert.rejects(poll(),/PLAN_WAKEUP_UNPROVEN/);
  });
  await attempt(async()=>{
    await sql("set local cron.log_run='off'");
    await assert.rejects(poll(),/PLAN_WAKEUP_UNPROVEN/);
  });
  for(const [change,restore] of [
    ['update cron.job set active=true','update cron.job set active=false'],
    ["update cron.job set schedule='1 second'","update cron.job set schedule='30 seconds'"],
    ["update cron.job set command='other'","update cron.job set command='select private.dispatch_plan_preparation()'"],
    ['update cron.job set jobid=42','update cron.job set jobid=1'],
    ["insert into cron.job select 2,jobname,schedule,'other',database,true from cron.job",'delete from cron.job where jobid=2'],
    ["insert into cron.job select 2,'other',schedule,upper(command),database,true from cron.job",'delete from cron.job where jobid=2'],
    ["insert into cron.job_run_details values(2,'select private.dispatch_plan_preparation_v1(2)','running',null)",
      'delete from cron.job_run_details where jobid=2'],
    ...["'running',null","'starting',null","'unknown',now()",'null,null'].map(x=>[
      "insert into cron.job_run_details values(1,'other',"+x+')',"delete from cron.job_run_details where command='other'"]),
    ['alter table cron.job enable row level security','alter table cron.job disable row level security'],
    ['alter extension plpgsql drop table cron.job','alter extension plpgsql add table cron.job'],
  ]){
    await admin(change);
    try{await assert.rejects(poll(),/PLAN_WAKEUP_UNPROVEN/);}finally{await admin(restore);}
  }
  await attempt(async()=>{
    await sql("create function private.dispatch_plan_preparation() returns int language sql as 'select 1'");
    await assert.rejects(poll(),/PLAN_WAKEUP_UNPROVEN/);
  });
  for(const change of [
    'alter table private.plan_transport_groups disable trigger bt_v3_ingress_rows',
    'alter table private.plan_preparation disable trigger bt_v3_ingress_truncate',
    'alter function private.next_plan_transport_ticket(boolean) security definer',
    "create or replace function private.refresh_plan_preparation() returns void language plpgsql set search_path='' as $$begin null;end$$",
  ])await attempt(async()=>{
    await sql(change);
    await assert.rejects(poll(),/PLAN_WAKEUP_GUARD/);
  });
  for(const lock of ['select pg_advisory_xact_lock(340317409)',
    'select from private.plan_v3_fence for update','select from private.plan_wakeup_control for update']){
    await admin('begin;'+lock);
    try{await assert.rejects(poll(),{code:'55P03'});}finally{await admin('rollback');}
  }
  assert.equal((await one('select last_tick from private.plan_wakeup_control')).last_tick,null);
  assert.equal((await one('select count(*)::int n from private.plan_preparation')).n,0);
  // Avoid crossing the slot boundary in short, successful transactions.
  const {ms}=await one('select mod(floor(extract(epoch from clock_timestamp())*1000)::bigint,30000)::int ms');
  if(ms>27000)await delay(30025-ms);

  // Commit an administrative cron change between the two retirement checks.
  // Wait on a deterministic lock in the test trigger, not a timing guess.
  await sql(`create function private.pause_pull() returns trigger language plpgsql as $$
    begin perform pg_advisory_xact_lock(12345);return new;end $$;
    create trigger pause_pull after update on private.plan_preparation for each row execute function private.pause_pull()`);
  await admin('begin;select pg_advisory_xact_lock(12345)');
  const pending=assert.rejects(poll(),/PLAN_WAKEUP_UNPROVEN/);
  try{
    let paused=false;
    for(let i=0;i<200&&!paused;i++){
      paused=(await admin("select from pg_locks where pid=$1 and locktype='advisory' and not granted",[db.processID])).rowCount>0;
      if(!paused)await delay(5);
    }
    assert.ok(paused);
    await admin('update cron.job set active=true;commit');
  }finally{await admin('rollback');}
  await pending;
  await admin('update cron.job set active=false');
  await sql('drop trigger pause_pull on private.plan_preparation');
  assert.equal((await one('select last_tick from private.plan_wakeup_control')).last_tick,null);
  assert.equal((await one('select count(*)::int n from private.plan_preparation')).n,0);

  const org="'00000000-0000-0000-0000-000000000001'";
  await sql("update private.plan_v3_fence set drain_org="+org+",drain_site='closed'");
  // A V2 cleanup occupies the same worker capacity as a V1 import. Existing
  // tickets and leases count even if new V2 conversions are disabled.
  for(const occupied of [1,2])await attempt(async()=>{
    await sql(`insert into private.plan_transport_groups(id,org,site,store,retry_at,ticket,lease,deadline)
      select gen_random_uuid(),${org},'open','kv',now()+interval '1 hour',
        case when i=2 then gen_random_uuid() end,case when i=1 then gen_random_uuid() end,
        now()+interval '1 minute' from generate_series(1,$1::int) i`,[occupied]);
    const {tick,tickets}=await poll();
    assert.equal(tickets.length,2-occupied);
    assert.deepEqual(tickets,(await sql('select ticket from private.plan_preparation where ticket is not null')).rows.map(r=>r.ticket));
    assert.equal((await one('select last_tick::int tick from private.plan_wakeup_control')).tick,tick);
    await assert.rejects(poll(),/PLAN_WAKEUP_STALE/);
  });
  // Even a successful UPDATE cannot acknowledge a different tick.
  await attempt(async()=>{
    await sql(`create function private.shift_tick() returns trigger language plpgsql as $$
      begin new.last_tick:=new.last_tick+1;return new;end $$;
      create trigger shift_tick before update on private.plan_wakeup_control
        for each row execute function private.shift_tick()`);
    await assert.rejects(poll(),/PLAN_WAKEUP_STALE/);
  });
  for(const armed of [false,true])await attempt(async()=>{
    if(armed)await sql('update private.plan_v3_fence set org=drain_org,site=drain_site');
    const {tickets}=await poll();
    const rows=(await sql(`select plan,ticket,deadline=now()+interval '100 seconds' valid
      from private.plan_preparation order by plan`)).rows;
    assert.deepEqual(rows.map(x=>x.plan),['a','b','c']);
    assert.equal(rows[2].ticket,null);
    assert.deepEqual(tickets.sort(),rows.slice(0,2).map(x=>x.ticket).sort());
    assert.ok(rows[0].valid&&rows[1].valid);
    await assert.rejects(poll(),/PLAN_WAKEUP_STALE/);
  });
  await sql(`select private.refresh_plan_preparation();
    update private.plan_preparation set payload='content',etag='etag' where plan<>'a';
    update private.plan_transport_budget set enabled=true,manual=false,scope_org=${org},scope_site='open',remaining=1`);
  for(const [change,count,remaining] of [
    ['',2,0],
    ["update private.plan_transport_budget set scope_site='closed'",1,1],
    ['update private.plan_transport_budget set manual=true',1,1],
    ['update private.plan_transport_budget set enabled=false',1,1],
    ['update private.plan_transport_budget set remaining=0',1,0],
    ["update private.plan_preparation set deadline=now()+interval '1 minute' where plan='b'",1,1],
    ["update private.plan_preparation set deadline=now()+interval '1 minute'",0,1],
    ["update private.plan_preparation set retry_at=now()+interval '1 hour' where plan='a'",1,0],
    [`insert into private.plan_transport_groups(id,org,site,store,retry_at) values(gen_random_uuid(),${org},'open','kv',now())`,2,1],
  ])await attempt(async()=>{
    if(change)await sql(change);
    const {tickets}=await poll();
    assert.equal(tickets.length,count,change);
    assert.equal((await one('select remaining from private.plan_transport_budget')).remaining,remaining,change);
    const rows=(await sql(`select ticket,deadline=now()+interval '100 seconds' valid from private.plan_preparation where ticket is not null
      union all select ticket,deadline=now()+interval '100 seconds' from private.plan_transport_groups where ticket is not null`)).rows;
    assert.deepEqual(tickets.sort(),rows.map(x=>x.ticket).sort());
    assert.ok(rows.every(x=>x.valid));
    if(!count)await assert.rejects(poll(),/PLAN_WAKEUP_STALE/);
  });
  // A committed response lost in transit is never replayed, even after a
  // manual return to shadow and back, and the conversion is charged once.
  await sql('set role service_role');
  const result=await poll();
  assert.equal(result.tickets.length,2);
  await assert.rejects(poll(),/PLAN_WAKEUP_STALE/);
  await sql("set role poll_owner;update private.plan_wakeup_control set mode='shadow'");
  assert.deepEqual((await poll('shadow')).tickets,[]);
  await sql(activation);
  await assert.rejects(poll(),/PLAN_WAKEUP_STALE/);
  await assert.rejects(sql('update private.plan_wakeup_control set last_tick=null'),/PLAN_WAKEUP_CONTROL/);
  assert.equal((await one('select last_tick::int tick from private.plan_wakeup_control')).tick,result.tick);
  assert.equal((await one('select remaining from private.plan_transport_budget')).remaining,0);
  assert.equal((await one('select sum(r2_attempts)::int attempts from private.plan_preparation')).attempts,1);
});
