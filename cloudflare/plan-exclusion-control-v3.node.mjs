import {businessImageSteps} from '../scripts/plan-v3-postgres/business-images.mjs';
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
const bin=process.env.PLAN_TEST_PG_BIN;
const require=createRequire(new URL('./plan-command-runtime/package.json',import.meta.url));
let driver;
try{driver=require('pg');}catch{}

// Isolated loopback cluster with synthetic data and one ephemeral password.
test('real control holds serialize legacy writers, preserve alternate sites and roll back atomically',
    {skip:(!bin||!driver)&&'Requires PLAN_TEST_PG_BIN and pg'},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'plan-control-hold-')),data=join(dir,'db');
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
  const connect=async(database='bt_v3_test')=>{
    const c=new driver.Client({host:'127.0.0.1',port,database,user:'postgres',password,ssl:false});
    await c.connect();
    clients.push(c);
    await c.query("set cron.log_run='on';set statement_timeout='5s'");
    return c;
  };
  const boot=await connect('postgres');
  await boot.query('create database bt_v3_test');
  const db=await connect(),other=await connect();
  const sql=(q,args)=>db.query(q,args),admin=(q,args)=>other.query(q,args);
  function fixture(path){
    return read('../supabase/tests/'+path).replace(/^\\set ON_ERROR_STOP on$/gm,'')
      .replace(/^\\ir (.+)$/gm,(_line,next)=>fixture(next));
  }
  for(const name of ['fence','authority','create','sheet','d1']){
    // Preserve the fixture's explicit and implicit transaction boundaries.
    const all=fixture('plan_v3_'+name+'.sql');
    for(const text of all.split(/(?=^begin;$|^do \$\$|^select private\.plan_v3_)|(?<=^end \$\$;|^commit;|^rollback;)$/gmi)){
      if(text.trim())await sql(text);
    }
  }
  for(const step of businessImageSteps)await sql(step);
  const org='00000000-0000-0000-0000-000000000001',site='site',baseline=randomUUID();
  const names=['cutover','membership-writers','review-writers','postgres-ddl'];
  const pins=names.map(resource=>({resource,adapter:randomUUID(),installation:randomUUID(),epoch:null}));
  const nonce=()=>randomUUID().replaceAll('-',''),secret=nonce(),deny={code:'55000'};
  await sql('begin;'+read('./plan-exclusion-control-v3.postgres.sql')+'commit;');
  await sql("insert into private.plan_reviews values($1,'site','p')",[org]);
  const open=pin=>admin(`insert into private.plan_control_holds_v3
      (org,site,baseline,resource,adapter,switch_hash,schema_hash)
      values($1,$2,$3,$4,$5,case when $4='cutover' then sha256(convert_to($6,'UTF8')) end,
        case when $4='postgres-ddl' then plan_control_v3.catalog() end)`,
    [org,site,baseline,pin.resource,pin.adapter,secret]);
  const ask=async(pin,scope=baseline,call=sql)=>{
    const challenge=nonce();
    const response=await call('select public.server_plan_control_hold_v3($1,$2,$3,$4,$5,$6,$7,$8,$9) as value',
      [org,site,scope,pin.resource,pin.adapter,pin.installation,pin.epoch,challenge,Date.now()]);
    const {value}=response.rows[0];
    const {resource,installation}=pin;
    assert.deepEqual(value,{resource,installation,challenge,epoch:value.epoch});
    assert.ok(value.epoch&&value.epoch!==installation);
    return value.epoch;
  };
  const change=(enabled,key=nonce(),target=baseline)=>admin('select private.plan_v3_d1_switch($1,$2,$3,$4,$5)',
    [org,site,target,enabled,key]);
  const membership=()=>admin('select private.plan_v3_authority_admit($1,$2,$3)',[org,site,nonce()]);
  const reserve=()=>admin('select private.plan_v3_admit($1,$2,$3,$4)',[org,site,'pin',nonce()]);
  const release=(epochs=Object.fromEntries(pins.map(p=>[p.resource,p.epoch])))=>
    admin('select private.release_plan_control_v3($1,$2)',[baseline,epochs]);
  for(const role of ['anon','authenticated','service_role']){
    await sql('set role '+role);
    await assert.rejects(sql('select * from private.plan_control_holds_v3'),{code:'42501'});
    await assert.rejects(sql('select private.release_plan_control_v3(null,null)'),{code:'42501'});
    if(role!=='service_role')await assert.rejects(ask(pins[0]),{code:'42501'});
  }
  await admin('create index concurrently prearm_test on private.plan_reviews(plan_id)');
  await admin('drop index concurrently private.prearm_test');
  await open(pins[0]);await open(pins[1]);await open(pins[3]);
  await assert.rejects(ask(pins[0]),deny);
  await admin('update private.plan_v3_fence set org=$1,site=$2,drain_org=$1,drain_site=$2',[org,site]);
  await admin('select private.plan_v3_authority_switch($1,$2,true,$3)',[org,site,nonce()]);
  await assert.rejects(ask(pins[0]),deny);
  await open(pins[2]);
  await assert.rejects(ask(pins[0]),deny); // DDL must be held first.
  await admin('begin;alter table private.plan_reviews add column prior text');
  await assert.rejects(ask(pins[3]),{code:'55P03'});
  await assert.rejects(ask(pins[3],baseline,admin),deny);
  await admin('rollback');
  await admin('begin');
  await membership();
  await assert.rejects(ask(pins[3]),{code:'55P03'});
  await assert.rejects(ask(pins[3],baseline,admin),deny);
  await admin('rollback');
  await admin('begin isolation level repeatable read; select * from plan_control_v3.installation');
  pins[3].epoch=await ask(pins[3]);
  pins[0].epoch=await ask(pins[0]);
  pins[1].epoch=await ask(pins[1]);
  await assert.rejects(membership(),{code:'40001'});
  await admin('rollback');
  await assert.rejects(change(true,secret),deny);
  pins[2].epoch=await ask(pins[2]);
  for(const pin of pins){
    assert.equal(await ask({...pin,epoch:null}),pin.epoch);
    assert.equal(await ask(pin),pin.epoch);
    await assert.rejects(ask({...pin,installation:randomUUID()}),deny);
    await assert.rejects(ask({...pin,epoch:randomUUID()}),deny);
    await assert.rejects(ask({...pin,resource:'d1-ddl'}));
    await assert.rejects(ask(pin,randomUUID()));
  }
  await assert.rejects(change(true,nonce()),deny);
  await assert.rejects(change(true,secret,randomUUID()),deny);
  await assert.rejects(admin('truncate private.plan_v3_authority'),deny);
  await assert.rejects(admin('delete from private.plan_v3_authority'),deny);
  await assert.rejects(admin('update private.plan_v3_authority set org=null,site=null,policy_stamp=null'),deny);
  for(const before of [true,false]){
    if(!before)await change(true,secret);
    await assert.rejects(membership(),deny);
    await assert.rejects(reserve(),deny);
    await assert.rejects(admin("update public.organization_memberships set role='admin' where organization_id=$1",[org]),deny);
    await assert.rejects(admin("update public.profiles set company_id='x' where organization_id=$1",[org]),deny);
    await assert.rejects(admin("update private.plan_reviews set chantier_id='other' where plan_id='p'"),deny);
    await assert.rejects(admin("insert into private.plan_reviews values($1,'other','p')",[org]),deny);
    await assert.rejects(admin('truncate private.plan_reviews'),deny);
    await admin("insert into private.plan_reviews values($1,'other','other')",[org]);
    await admin("update auth.sessions set not_after=now() where id is not null");
    for(const pin of pins)assert.equal(await ask(pin),pin.epoch);
  }
  await assert.rejects(change(false),deny);
  for(const [rel,name] of [['private.plan_v3_receipts','bt_control_receipt'],
    ['private.plan_v3_authority','bt_control_rows'],['private.plan_reviews','bt_v3_rows'],
    ['public.organization_memberships','bt_v3_auth_rows']]){
    await assert.rejects(admin('alter table '+rel+' disable trigger '+name),deny);
    assert.equal(await ask(pins[3]),pins[3].epoch);
  }
  for(const ddl of [
    'drop table private.plan_reviews cascade',
    'alter table public.organization_memberships add column altered boolean',
    'alter table public.profiles disable row level security',
    'drop trigger bt_v3_auth_rows on public.organization_memberships',
    'create index on private.plan_reviews(plan_id)',
    'alter function private.plan_control_guard_v3() security invoker',
    'create or replace function plan_control_v3.catalog() returns bytea language sql as $$select null::bytea$$',
    'create or replace function plan_control_v3.protect() returns event_trigger language plpgsql as $$begin return; end$$',
    'grant update on private.plan_control_holds_v3 to service_role',
    'grant update(site) on private.plan_v3_fence to service_role',
    'grant usage on schema plan_control_v3 to service_role',
    'grant execute on function private.plan_control_guard_v3() to service_role',
    'alter table private.plan_reviews rename to swapped',
  ])await assert.rejects(admin(ddl),deny,ddl);
  await admin('create table public.unrelated(id int);alter table public.unrelated add column other text');
  await admin('create index concurrently unrelated_idx on public.unrelated(id)');
  await admin('drop index concurrently public.unrelated_idx');
  await admin('drop table public.unrelated');
  await admin('set session_replication_role=replica');
  await assert.rejects(admin('alter table private.plan_reviews disable trigger bt_v3_rows'),deny);
  await admin('set session_replication_role=origin');
  await admin('grant pg_write_all_data to service_role');
  await assert.rejects(ask(pins[3]),deny);
  await admin('revoke pg_write_all_data from service_role');
  if((await admin("select to_regrole('pg_maintain') as role")).rows[0].role){
    await admin('grant pg_maintain to service_role');
    await assert.rejects(ask(pins[3]),deny);
    await admin('revoke pg_maintain from service_role');
  }
  for(const name of ['bt_plan_ddl_start_v3','bt_plan_ddl_root_v3']){
    await admin('alter event trigger '+name+' disable');
    await assert.rejects(ask(pins[3]),deny);
    await admin('alter event trigger '+name+' enable always');
  }
  await admin('alter event trigger bt_plan_ddl_v3 disable');
  await assert.rejects(ask(pins[3]),deny);
  await admin('alter table private.plan_reviews disable trigger bt_v3_rows;alter event trigger bt_plan_ddl_v3 enable always');
  await assert.rejects(ask(pins[3]),deny);
  await admin('alter event trigger bt_plan_ddl_v3 disable;alter table private.plan_reviews enable always trigger bt_v3_rows;alter event trigger bt_plan_ddl_v3 enable always');
  assert.equal(await ask(pins[3]),pins[3].epoch);
  await assert.rejects(admin('create index concurrently bt_c_test on private.plan_reviews(plan_id)'),deny);
  await assert.rejects(admin('create index concurrently bt_c_test on public.profiles(id)'),deny);
  await assert.rejects(admin('create index /* test */ concurrently bt_c_test on private.plan_reviews(plan_id)'),deny);
  assert.equal((await admin("select to_regclass('private.bt_c_test') as idx")).rows[0].idx,null);
  await assert.rejects(release({}),deny);
  await assert.rejects(release(),deny);
  await admin('begin');
  await release();
  await admin('alter table private.plan_reviews add column pending_release text');
  await assert.rejects(ask(pins[0]),{code:'55P03'});
  await change(false);
  await admin('rollback');
  assert.equal(await ask(pins[0]),pins[0].epoch);
  await admin('begin');
  await release();
  await change(false);
  await admin('commit');
  await assert.rejects(ask(pins[0]));
  await assert.rejects(ask({...pins[0],epoch:null}));
  await membership();
  await reserve();
  assert.equal((await admin('select count(*)::int n from private.plan_control_holds_v3 where released_at is not null')).rows[0].n,4);
  await admin('alter table private.plan_reviews add column after_release text');
  assert.equal((await admin('select count(*)::int n from private.plan_reviews where plan_id=\'p\'')).rows[0].n,1);
});
