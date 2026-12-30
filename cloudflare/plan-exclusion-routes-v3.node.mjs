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
test('authoritative route holds reject legacy clients and require atomic recovery',
    {skip:(!bin||!driver)&&'Requires PLAN_TEST_PG_BIN and pg'},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'plan-route-hold-')),data=join(dir,'db');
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
  await sql('begin;'+read('./plan-exclusion-routes-v3.postgres.sql')+'commit;');
  const org='00000000-0000-0000-0000-000000000001',site='site',baseline=randomUUID();
  const routes=['legacy-routes','live-readers-only'].map(resource=>({resource,adapter:randomUUID(),installation:randomUUID()}));
  const nonce=()=>randomUUID().replaceAll('-','');
  const ask=async({resource,adapter,installation},epoch=null,when=Date.now())=>{
    const challenge=nonce();
    const {rows:[{proof}]}=await sql(
      'select public.server_plan_route_hold_v3($1,$2,$3,$4,$5,$6,$7,$8,$9) proof',
      [org,site,resource,adapter,baseline,installation,epoch,challenge,when]);
    assert.deepEqual(proof,{resource,challenge,epoch:proof.epoch,installation});
    return proof.epoch;
  };
  const failed={code:'55000'};
  const release=({adapter,epoch})=>admin('select private.release_plan_route_hold_v3($1,$2,$3)',[adapter,baseline,epoch]);
  const disarm=()=>admin('select private.plan_v3_d1_switch($1,$2,$3,false,$4)',[org,site,baseline,nonce()]);
  const mutate="update public.reserves set title=title where id='pin'";
  await sql(mutate);
  await assert.rejects(ask(routes[0]),failed);
  for(const r of routes)await sql('insert into private.plan_route_holds_v3(resource,adapter,org,site,baseline) values($1,$2,$3,$4,$5)',
    [r.resource,r.adapter,org,site,baseline]);
  await sql('update private.plan_v3_fence set drain_org=$1,drain_site=$2,org=$1,site=$2',[org,site]);
  await sql('select private.plan_v3_authority_switch($1,$2,true,$3)',[org,site,nonce()]);
  await assert.rejects(ask(routes[0]),failed);
  await sql('select private.plan_v3_d1_switch($1,$2,$3,true,$4)',[org,site,baseline,nonce()]);
  await admin('begin; select * from private.plan_v3_authority for update');
  await assert.rejects(ask(routes[0]),{code:'55P03'});
  await admin('rollback');
  await sql('set role authenticated');
  await assert.rejects(ask(routes[0]),{code:'42501'});
  await sql('set role service_role');
  for(const r of routes){
    const epoch=r.epoch=await ask(r);
    assert.equal(await ask(r),epoch);
    assert.equal(await ask(r,epoch),epoch);
    await assert.rejects(ask(r,randomUUID()),failed);
    await assert.rejects(ask({...r,installation:randomUUID()}),failed);
    await assert.rejects(ask(r,epoch,Date.now()-12000),failed);
    await assert.rejects(sql('select private.release_plan_route_hold_v3($1,$2,$3)',[r.adapter,baseline,epoch]),{code:'42501'});
  }
  await assert.rejects(ask({...routes[0],resource:routes[1].resource}),failed);
  await sql('reset role');
  await assert.rejects(sql(mutate),failed);
  await assert.rejects(sql('select public.test_legacy_rpc()'),failed);
  await assert.rejects(sql("update public.reserves set chantier_id='site' where id='elsewhere'"),failed);
  assert.equal((await sql("update public.reserves set title=title where id='elsewhere'")).rowCount,1);
  await sql('reset role');
  await assert.rejects(disarm(),failed);
  await assert.rejects(release(routes[1]),failed);
  for(const statement of [
    'alter table private.plan_v3_authority disable trigger bt_route_rows',
    'alter table private.plan_route_holds_v3 disable trigger bt_route_recovery',
    'alter table public.reserves disable trigger bt_v3_rows',
    "create or replace function private.plan_v3_guard() returns trigger language plpgsql security definer set search_path='' as $$begin return null;end$$",
  ]){
    await sql('begin;'+statement);
    await assert.rejects(ask(routes[0],routes[0].epoch),failed);
    await sql('rollback');
  }
  await admin('begin');
  await release(routes[0]);
  await assert.rejects(disarm(),failed);
  await admin('rollback');
  await admin('begin');
  for(const r of routes)await release(r);
  await assert.rejects(ask(routes[1],routes[1].epoch),{code:'55P03'});
  await disarm();
  await admin('commit');
  for(const r of routes)await assert.rejects(ask(r,r.epoch),failed);
});
