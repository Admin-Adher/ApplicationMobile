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
const migration=read('./plan-fence-epoch-v3.postgres.sql');
test('the observation service has no new login or privileges on a queue',()=>{
  assert.doesNotMatch(migration,/\b(?:alter role|create role|pg_net|net\.|http_post|execute format|cron\.)/i);
  assert.equal(migration.match(/\bgrant\b/gi)?.length,1);
  assert.match(migration,/grant execute on function public\.server_plan_fence_probe_v3\(uuid,text,uuid,text\) to service_role;/i);
});

const bin=process.env.PLAN_TEST_PG_BIN;
const require=createRequire(new URL('./plan-command-runtime/package.json',import.meta.url));
let driver;
try{driver=require('pg');}catch{}

// Isolated loopback cluster with synthetic data and one ephemeral password.
test('restricted real PostgreSQL observations detect revoke + restore and concurrent writers',
    {skip:(!bin||!driver)&&'Requires PLAN_TEST_PG_BIN and pg'},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'plan-epoch-')),data=join(dir,'db');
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
  const org=randomUUID(),site='synthetic',baseline=randomUUID(),challenge='ab'.repeat(16);
  await sql(`
    create role anon;create role authenticated;create role service_role;
    create schema private;
    create table private.plan_v3_fence(singleton boolean primary key,org uuid,site text,drain_org uuid);
    create table private.plan_v3_authority(singleton boolean primary key,org uuid,site text,d1_baseline uuid);
    insert into private.plan_v3_fence(singleton) values(true);
    insert into private.plan_v3_authority(singleton) values(true);
    create table private.synthetic_exclusion(ready boolean);
    insert into private.synthetic_exclusion values(true);
    create function private.plan_v3_d1_locked(uuid,text,uuid) returns boolean language sql as
      'select ready from private.synthetic_exclusion';
    create schema net;
    create table net._http_response(sample int);
    insert into net._http_response values(1),(2),(3);
    grant usage on schema net to public;
    grant all on net._http_response to public;
    begin;${migration}commit;`);
  const query='select public.server_plan_fence_probe_v3($1,$2,$3,$4) as receipt';
  const ask=async(params=[org,site,baseline,challenge])=>(await sql(query,params)).rows[0].receipt;
  const veto=async params=>assert.rejects(ask(params),{code:'42501'});
  await sql('set role service_role');
  await veto();
  await admin('update private.plan_v3_fence set org=$1,site=$2',[org,site]);
  await admin('update private.plan_v3_authority set org=$1,site=$2,d1_baseline=$3',[org,site,baseline]);
  for(const role of ['anon','authenticated','service_role']){
    await sql('set role '+role);
    await assert.rejects(sql('select * from private.plan_fence_epoch_v3'),{code:'42501'});
    if(role!=='service_role')await veto();
  }
  for(const wrong of [[randomUUID(),site,baseline,challenge],[org,'other',baseline,challenge],
    [org,site,randomUUID(),challenge],[org,site,baseline,'x']])await veto(wrong);
  const a=await ask();
  assert.equal(a.challenge,challenge);
  assert.deepEqual(Object.keys(a).sort(),['challenge','epoch','observed']);
  assert.equal(a.epoch,(await ask()).epoch);
  await admin("begin; update private.plan_v3_authority set org=null");
  try{await assert.rejects(ask(),{code:'55P03'});}finally{await admin('rollback');}
  assert.equal(a.epoch,(await ask()).epoch);
  await admin('update private.plan_v3_authority set org=null');
  await veto();
  await admin('update private.plan_v3_authority set org=$1',[org]);
  const b=await ask();
  assert.notEqual(a.epoch,b.epoch);
  await admin('begin; delete from private.plan_v3_fence');
  await admin('insert into private.plan_v3_fence values(true,$1,$2,null)',[org,site]);
  await admin('commit');
  const c=await ask();
  assert.notEqual(c.epoch,b.epoch);
  await admin('begin; truncate private.plan_v3_authority');
  await admin('insert into private.plan_v3_authority values(true,$1,$2,$3)',[org,site,baseline]);
  await admin('commit');
  assert.notEqual(c.epoch,(await ask()).epoch);
  await admin('update private.synthetic_exclusion set ready=false');await veto();
  await admin('update private.synthetic_exclusion set ready=true');
  for(const table of ['private.plan_v3_fence','private.plan_v3_authority']){
    await admin('alter table '+table+' disable trigger bt_v3_fence_transition');
    await veto();
    await admin('alter table '+table+' enable always trigger bt_v3_fence_transition');
  }
  assert.equal((await admin('select count(*)::int as n from net._http_response')).rows[0].n,3);
});
