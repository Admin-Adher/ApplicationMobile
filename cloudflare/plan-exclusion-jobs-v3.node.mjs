import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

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
try{driver=require('pg');}catch{}

// Isolated loopback cluster with synthetic data and one ephemeral password.
test('private job adapter retires only an idle, drained site and preserves independent timers and recovery',
    {skip:(!bin||!driver)&&'Requires PLAN_TEST_PG_BIN and pg'},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'plan-job-hold-')),data=join(dir,'db');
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
  await sql(`
    create role anon;create role authenticated;create role service_role;
    create schema private;
    create table private.plan_v3_fence(singleton boolean primary key default true,org uuid,site text);
    insert into private.plan_v3_fence(singleton) values(true);
    create table private.plan_v3_authority(singleton boolean primary key default true,org uuid,site text,d1_baseline uuid);
    insert into private.plan_v3_authority(singleton) values(true);
    create table private.plan_v3_legacy_days(org uuid,site text);
    create table public.reserves(organization_id uuid,chantier_id text,id text);
    create table public.site_plans(organization_id uuid,chantier_id text,id text);
  `);
  await sql(section(prep,'create table private.plan_preparation','-- The file must have'));
  await sql(section(transport,'alter table private.plan_preparation','-- Both modes'));
  await sql(section(ingress,'alter table private.plan_v3_fence add column drain_org','-- Avoid failing a mixed timer'));
  await sql(section(notices,'create table private.plan_v3_notice_attempts','create function public.server_begin_legacy_notice'));
  await sql('begin;'+install+'commit;');
  const scope=[randomUUID(),'pilot',randomUUID(),randomUUID()],installation=randomUUID();
  const rpc='select public.server_plan_job_hold_v3($1,$2,$3,$4,$5,$6,$7,$8) as receipt';
  const ask=async(epoch=null,id=installation,target=scope,time=Date.now())=>{
    const challenge=randomUUID().replaceAll('-','');
    const {rows:[{receipt}]}=await sql(rpc,[...target,id,epoch,challenge,time]);
    assert.deepEqual(receipt,{epoch:receipt.epoch,installation:id,challenge});
    return receipt.epoch;
  };
  const recover=e=>admin('select private.release_plan_job_hold_v3($1,$2,$3)',[scope[2],scope[3],e]);
  const deny={code:'55000'};
  const unfreeze='update private.plan_v3_fence set drain_org=null,drain_site=null';
  const issue="insert into private.plan_transport_groups(id,org,site,store,retry_at,ticket) values(gen_random_uuid(),$1,$2,'kv',now(),gen_random_uuid())";
  await sql('insert into private.plan_job_holds_v3(org,site,adapter,baseline) values($1,$2,$3,$4)',scope);
  for(const role of ['anon','authenticated','service_role']){
    await sql('set role '+role);
    await assert.rejects(sql('select * from private.plan_job_holds_v3'),{code:'42501'});
    await assert.rejects(sql('select private.release_plan_job_hold_v3(null,null,null)'),{code:'42501'});
    if(role!=='service_role')await assert.rejects(ask(),{code:'42501'});
  }
  await assert.rejects(ask(),deny);
  await admin('update private.plan_v3_fence set drain_org=$1,drain_site=$2',scope.slice(0,2));
  await admin(issue,[scope[0],'neighbor']);
  await admin("insert into private.plan_v3_ingress_jobs(lease,org,site,operation) values(gen_random_uuid(),$1,$2,'prepare')",scope.slice(0,2));
  await assert.rejects(ask(),deny);
  await admin('delete from private.plan_v3_ingress_jobs');
  await admin("insert into private.plan_v3_notice_attempts(org,site,reserve_id,slot,channel,destination) values($1,$2,'a','1','push',sha256('demo'))",scope.slice(0,2));
  await assert.rejects(ask(),deny);
  await admin('update private.plan_v3_notice_attempts set acknowledged_at=now()');
  await admin('begin; select * from private.plan_v3_fence for update');
  await assert.rejects(ask(),{code:'55P03'});
  await admin('rollback');
  await assert.rejects(ask(null,installation,scope,Date.now()-40000),deny);
  await assert.rejects(ask(randomUUID()),deny);
  await assert.rejects(ask(null,installation,[...scope.slice(0,3),randomUUID()]));
  await admin('begin isolation level repeatable read; select * from private.plan_v3_fence');
  const epoch=await ask();
  assert.ok(epoch&&epoch!==installation);
  await assert.rejects(admin(unfreeze),{code:'40001'});
  await admin('rollback');
  assert.equal(await ask(),epoch);
  assert.equal(await ask(epoch),epoch);
  await assert.rejects(ask(null,randomUUID()),deny);
  await assert.rejects(ask(randomUUID()),deny);
  await assert.rejects(admin(unfreeze),deny);
  await assert.rejects(admin('truncate private.plan_v3_fence'),deny);
  await assert.rejects(admin('delete from private.plan_v3_fence'),deny);
  await assert.rejects(admin(issue,scope.slice(0,2)),deny);
  await admin(issue,[scope[0],'neighbor']);
  for(const [rel,name] of [['plan_preparation','bt_v3_ingress_rows'],['plan_v3_fence','bt_job_hold_rows'],
      ['plan_v3_legacy_days','bt_v3_notice_day']]){
    await admin('alter table private.'+rel+' disable trigger '+name);
    await assert.rejects(ask(epoch),deny);
    await admin('alter table private.'+rel+' enable always trigger '+name);
  }
  await admin('update private.plan_v3_authority set org=$1,site=$2,d1_baseline=$3',[scope[0],scope[1],randomUUID()]);
  await assert.rejects(ask(epoch),deny);
  await admin('update private.plan_v3_authority set d1_baseline=$1',[scope[3]]);
  assert.equal(await ask(epoch),epoch);
  await assert.rejects(recover(epoch),deny);
  await admin('update private.plan_v3_authority set d1_baseline=null');
  await assert.rejects(recover(randomUUID()),deny);
  await recover(epoch);
  await assert.rejects(ask(epoch));
  await assert.rejects(ask());
  await admin(unfreeze);
  await admin(issue,scope.slice(0,2));
  assert.equal((await admin('select count(*)::int n from private.plan_transport_groups')).rows[0].n,3);
  assert.equal((await admin('select count(*)::int n from private.plan_job_holds_v3 where released_at is not null')).rows[0].n,1);
  assert.equal((await admin('select count(*)::int n from private.plan_v3_notice_attempts')).rows[0].n,1);
});
