// Disposable PostgreSQL 17 fixture only. Two independent sessions contend
// while a third observes actual PostgreSQL lock waits.
import assert from 'node:assert/strict';
import {businessImageSteps} from './business-images.mjs';
import {checkMediaGC} from './media-gc.mjs';
import {readFileSync} from 'node:fs';
import {randomBytes,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';

const env=process.env;
assert.equal(env.PGDATABASE,'bt_v3_test');
assert.equal(env.PGUSER,'postgres');
assert.ok(['localhost','127.0.0.1','::1'].includes(env.PGHOST) && !env.PGSERVICE && !env.PGHOSTADDR);
const {Pool}=createRequire(import.meta.url)('pg');
const pool=new Pool({host:'127.0.0.1',database:'bt_v3_test',user:'postgres',port:5432,
  ssl:false,connectionTimeoutMillis:5000,statement_timeout:15000,max:3});
const org='00000000-0000-0000-0000-000000000001',site='site',baseline=randomUUID();
const actor='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const nonce=()=>randomBytes(16).toString('hex');
const fenced={code:'55000'};
const [a,b]=await Promise.all([pool.connect(),pool.connect()]);
const query=async (conn,sql,args)=>(await conn.query(sql,args)).rows[0]?.value;
const toggle=(conn,on,id=baseline,key=nonce())=>query(conn,
  'select private.plan_v3_d1_switch($1,$2,$3,$4,$5) as value',[org,site,id,on,key]);
const locked=(conn,scope=[org,site,baseline])=>query(conn,
  'select private.plan_v3_d1_locked($1,$2,$3) as value',scope);
const authority=(conn,on)=>query(conn,
  'select private.plan_v3_authority_switch($1,$2,$3,$4) as value',[org,site,on,nonce()]);
const account=conn=>query(conn,'select private.plan_v3_authority_admit($1,$2,$3) as value',[org,site,nonce()]);
const admit=conn=>query(conn,'select private.plan_v3_admit($1,$2,$3,$4) as value',[org,site,'pin',nonce()]);
const sheet=conn=>query(conn,'select private.plan_v3_admit_sheet($1,$2,$3,$4) as value',[org,site,'p',nonce()]);
const edit="update public.reserves set title='synthetic' where id='pin'";
async function rollback(run) {
  await a.query('BEGIN');
  try {await run();} finally {await a.query('ROLLBACK');}
}
async function waitForLock() {
  const end=Date.now()+6000;
  do {
    if(await query(pool,'select $1::int=any(pg_blocking_pids($2::int)) as value',[a.processID,b.processID]))return;
    await delay(25);
  } while(Date.now()<end);
  assert.fail('Expected a real lock wait on the holder');
}
async function race(hold,contend,finish='COMMIT',expectedCode) {
  await a.query('BEGIN');
  try {
    await hold(a);
    const result=contend(b).then(value=>({value}),error=>({error}));
    await waitForLock();
    await a.query(finish);
    const outcome=await result;
    if(expectedCode) assert.equal(outcome.error?.code,expectedCode);
    else { if(outcome.error) throw outcome.error; assert.ok(outcome.value); }
  } catch(error) {
    await a.query('ROLLBACK');
    throw error;
  }
}
try {
  assert.equal(await query(a,`select current_database()='bt_v3_test' and current_user='postgres'
    and current_setting('server_version_num')::integer / 10000 = 17
    and to_regprocedure('private.fixture_refresh_index()') is not null
    and exists(select from private.plan_v3_authority where singleton and org is null and d1_baseline is null)
    and exists(select from private.plan_v3_fence where singleton and org is null)
    and exists(select from public.reserves where id='pin' and chantier_id='site') as value`),true);
  assert.equal(await locked(a),false);
  await assert.rejects(toggle(a,true),fenced);
  // A claim that wins the race must be visible to the cutover transaction.
  // A stale task that loses must never receive a lease. No real job runs.
  const queueClaim=c=>c.query(`update private.plan_preparation
    set lease=gen_random_uuid(),deadline=now()+interval '60 seconds'
    where org=$1 and site=$2 and plan='p' and lease is null`,[org,site]);
  const arm=c=>c.query('update private.plan_v3_fence set org=$1,site=$2 where singleton',[org,site]);
  const drain=c=>c.query('update private.plan_v3_fence set drain_org=$1,drain_site=$2 where singleton',[org,site]);
  await race(async c=>assert.equal((await queueClaim(c)).rowCount,1),arm,'COMMIT','55000');
  assert.equal(await query(a,`select public.server_finish_plan_preparation(lease,null,null,'renderer') as value
    from private.plan_preparation where org=$1 and site=$2 and plan='p'`,[org,site]),true);
  await race(drain,queueClaim,'COMMIT','55000');
  await a.query('update private.plan_v3_fence set drain_org=null,drain_site=null where singleton');
  await race(arm,queueClaim,'COMMIT','55000');
  await a.query('update private.plan_v3_fence set org=null,site=null where singleton');
  await a.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
  await a.query('select * from private.plan_v3_fence');
  await drain(b);
  await assert.rejects(queueClaim(a),{code:'40001'});
  await a.query('ROLLBACK');
  await a.query('update private.plan_v3_fence set drain_org=null,drain_site=null where singleton');
  assert.equal(await query(a,'select count(*)::int as value from private.plan_v3_ingress_jobs'),0);
  console.log('Legacy queue drain, claim contention and stale snapshot checks passed.');
  // A notice admission holds a shared lock until its ticket is durable.
  // Fence activation must see that ticket even when its statement began
  // before the admission committed. No transport is installed or invoked.
  const notice=(c,email)=>query(c,`select public.server_begin_legacy_notice(
    $1,$2,'pin',1,(clock_timestamp() at time zone 'UTC')::date,'email',$3,
    'reserve-status-changed') as value`,[org,site,email]);
  const ack=(c,ticket)=>query(c,'select public.server_ack_legacy_notice($1) as value',[ticket]);
  const pending=c=>query(c,'select private.plan_v3_notice_pending($1,$2) as value',[org,site]);
  const first='first-'+nonce()+'@example.invalid',second='second-'+nonce()+'@example.invalid';
  let ticket;
  await race(async c=>{ticket=await notice(c,first);assert.ok(ticket);},async c=>{
    await assert.rejects(arm(c),{code:'55000',message:'PLAN_V3_NOTICE_PENDING'});
    return true;
  });
  assert.equal(await pending(a),true);
  assert.equal(await query(a,'select org is null as value from private.plan_v3_fence where singleton'),true);
  assert.equal(await notice(a,first),null);
  assert.equal(await ack(a,ticket),true);
  assert.equal(await pending(a),false);
  assert.equal(await ack(a,ticket),false);
  // In reverse order the blocked admission must return null on commit.
  // A fresh slot rules out a false pass due to the earlier ticket.
  await race(arm,async c=>(await notice(c,second))===null);
  assert.equal(await pending(a),false);
  await a.query('update private.plan_v3_fence set org=null,site=null where singleton');
  await race(drain,async c=>(await notice(c,second))===null);
  await a.query('update private.plan_v3_fence set drain_org=null,drain_site=null where singleton');
  await race(async c=>assert.ok(await notice(c,second)),arm,'ROLLBACK');
  assert.equal(await pending(a),false);
  assert.equal(await query(a,'select org=$1 and site=$2 as value from private.plan_v3_fence where singleton',[org,site]),true);
  await a.query('update private.plan_v3_fence set org=null,site=null where singleton');
  await race(arm,async c=>{ticket=await notice(c,second);return ticket;},'ROLLBACK');
  assert.equal(await pending(a),true);
  await race(async c=>assert.equal(await ack(c,ticket),true),async c=>(await ack(c,ticket))===false);
  // Concurrent producers racing for one normalized address get one ticket.
  const third='third-'+nonce()+'@example.invalid';
  await race(async c=>{ticket=await notice(c,third);assert.ok(ticket);},
    async c=>(await notice(c,' '+third.toUpperCase()+' '))===null);
  assert.equal(await ack(a,ticket),true);
  assert.equal(await notice(a,third),null);
  assert.equal(await pending(a),false);
  console.log('Notice admission, pending ticket, reverse lock ordering and rollback checks passed.');
  await rollback(async()=>assert.equal((await a.query(edit)).rowCount,1));
  assert.equal((await a.query('update private.plan_v3_fence set org=$1,site=$2 where singleton',[org,site])).rowCount,1);
  await assert.rejects(toggle(a,true),fenced);
  await authority(a,true);
  assert.equal(await locked(a),false);
  await assert.rejects(toggle(a,true,null),{code:'22023'});
  await rollback(async()=>{
    await a.query('alter table private.plan_v3_receipts disable trigger bt_v3_d1_receipt');
    await assert.rejects(toggle(a,true),fenced);
  });
  // Role management cannot authorize business changes, even before D1.
  await rollback(async()=>{
    await account(a);
    assert.equal((await a.query('update public.organization_memberships set role=role where user_id=$1',[actor])).rowCount,1);
    await assert.rejects(a.query(edit),fenced);
  });
  // Baseline activation waits for an in-flight SQL operation to finish.
  await race(async c=>{await admit(c);assert.equal((await c.query(edit)).rowCount,1);},c=>toggle(c,true));
  assert.equal(await locked(a),true);
  for(const scope of [[org,site,randomUUID()],[org,site,null],[randomUUID(),site,baseline],[org,'other',baseline]])
    assert.equal(await locked(a,scope),false);
  await assert.rejects(toggle(a,true),fenced);
  await assert.rejects(toggle(a,false,randomUUID()),fenced);
  await assert.rejects(authority(a,false),{code:'23514'});
  for(const statement of [
    'alter table public.reserves disable trigger bt_v3_rows',
    'alter table public.organization_memberships disable trigger bt_v3_auth_rows',
    'alter table public.site_plans disable trigger bt_v3_sheet_scope',
    'alter table public.tenant_media_links disable trigger bt_v3_keep_sheet_link',
    'alter table private.plan_v3_creations disable trigger bt_v3_creation_commit',
    'alter table private.plan_v3_receipts disable trigger bt_v3_d1_receipt',
    'alter table public.profiles disable row level security',
  ]) await rollback(async()=>{
    await a.query(statement);
    assert.equal(await locked(a),false);
  });
  await assert.rejects(admit(a),fenced);
  await assert.rejects(sheet(a),fenced);
  await assert.rejects(a.query('select private.plan_v3_admit_create($1,$2,$3,$4,$5,$6,$7,$8)',
    [org,site,'new-reserve','p',nonce(),actor,randomUUID(),'c'.repeat(64)]),fenced);
  await assert.rejects(a.query(edit),fenced);
  for(const role of ['authenticated','service_role'])await rollback(async()=>{
    await a.query('set local role '+role);
    await assert.rejects(a.query('select public.test_legacy_rpc()'),fenced);
  });
  await rollback(async()=>{
    assert.equal((await a.query("update public.reserves set title='elsewhere' where id='elsewhere'")).rowCount,1);
  });
  // The final row trigger is an independent backstop against an obsolete
  // service process, even if an admission gate is accidentally disabled.
  await rollback(async()=>{
    await a.query('alter table private.plan_v3_receipts disable trigger bt_v3_d1_receipt');
    await admit(a);
    await assert.rejects(a.query(edit),fenced);
  });
  for(const statement of [edit,'update public.tenant_media_objects set status=status',
    'update public.tenant_media_links set slot=slot']) await rollback(async()=>{
    await account(a);
    assert.equal((await a.query('update public.organization_memberships set role=role where user_id=$1',[actor])).rowCount,1);
    await assert.rejects(a.query(statement),fenced);
  });
  console.log('D1 scope, trigger integrity, account isolation and SQL denial passed.');
  // A held import cannot lose its baseline. The same receipt cannot later
  // be reused to turn D1 on, even after a successful return to PostgreSQL.
  const key=nonce();
  await race(async c=>assert.equal(await locked(c),true),c=>toggle(c,false,baseline,key));
  await assert.rejects(toggle(a,true,baseline,key),{code:'23505'});
  await rollback(async()=>{
    await toggle(a,true);
    await assert.rejects(a.query(edit),fenced);
  });
  // A pending write loses after a committed cutover, survives a rollback.
  await race(c=>toggle(c,true),admit,'ROLLBACK');
  await race(c=>toggle(c,true),admit,'COMMIT','55000');
  await toggle(a,false);
  await a.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
  await a.query('select d1_baseline from private.plan_v3_authority');
  await toggle(b,true);
  await assert.rejects(admit(a),{code:'40001'});
  await a.query('ROLLBACK');
  await rollback(async()=>{
    await toggle(a,false);
    await assert.rejects(a.query(edit),fenced);
  });
  await toggle(a,false);
  assert.equal(await locked(a),false);
  await rollback(async()=>{
    await admit(a);
    assert.equal((await a.query(edit)).rowCount,1);
  });
  await rollback(async()=>{
    await sheet(a);
    assert.equal((await a.query("update public.site_plans set annotations='[]' where id='p'")).rowCount,1);
  });
  await authority(a,false);
  await a.query('update private.plan_v3_fence set org=null,site=null where singleton');
  await rollback(async()=>assert.equal((await a.query(edit)).rowCount,1));
  assert.equal(await query(a,`select exists(select from private.plan_v3_authority where singleton
    and org is null and site is null and d1_baseline is null) and exists(select from private.plan_v3_fence
      where singleton and org is null and site is null) as value`),true);
  // Two real connections contend for the same uncommitted daily slot.
  const claim=(client,email=null)=>query(client,`select public.server_claim_legacy_reminder(
    $1,$2,'pin',1,(clock_timestamp() at time zone 'UTC')::date,$3,$4) as value`,
    [org,site,email?'email':'push',email]);
  await race(async c=>assert.equal(await claim(c),true),async c=>!await claim(c));
  await race(async c=>assert.equal(await claim(c,'a@example.invalid'),true),
    c=>claim(c,'A@example.invalid'),'ROLLBACK');
  await race(c=>c.query('update private.plan_v3_fence set org=$1,site=$2 where singleton',[org,site]),
    async c=>!await claim(c,'held@example.invalid'));
  await a.query('update private.plan_v3_fence set org=null,site=null where singleton');
  assert.equal(await query(a,'select count(*)::int as value from private.plan_v3_legacy_days'),2);
  console.log('Legacy claim contention, rollback and cutover checks passed.');
  console.log('D1 cutover, import lock, concurrent writers, stale snapshots and rollback passed.');
  for (const step of businessImageSteps) await a.query(step);
  console.log('Business upload scope, session, legacy asset and stale activation checks passed.');
  await checkMediaGC({a,b,org,arm,drain,authority,toggle,race,rollback});
  for(const file of ['gate-v3.fixture','authority-v3.postgres','gate-v3.postgres','reconciliation-v3.postgres','gate-v3.checks']){
    await a.query(readFileSync(new URL('../../cloudflare/plan-notice-'+file+'.sql',import.meta.url),'utf8'));
  }
  const consent=(c,enabled)=>c.query('update public.notification_preferences set push_enabled=$1 where user_id=$2',[enabled,actor]);
  // The actual insert and revocation contend for the same recipient row.
  const epoch=()=>query(a,'select private.plan_notice_actor_epoch($1) as value',[actor]);
  const grant=(c,version)=>c.query(`insert into private.plan_notice_grants values(
    $1,$2,'site',$3,'race','day/2026-01-03','push','race','nonce4','{"destinations":1}',
    '["v5"]',$4,jsonb_build_array(repeat('a',64)))`,[randomUUID(),org,actor,version]);
  const old=await epoch();
  await race(c=>consent(c,false),c=>grant(c,old),'COMMIT','55000');
  await consent(a,true);
  const fresh=await epoch();
  assert.notEqual(fresh,old);
  await race(c=>consent(c,false),c=>grant(c,fresh),'ROLLBACK');
  console.log('Notification withdrawal, overlapping endpoints and rollback checks passed.');
  const inventory=readFileSync(new URL('../../supabase/tests/plan_v3_inventory_links.sql',import.meta.url),'utf8')
    .replace(/^\\set ON_ERROR_STOP on$/m,'')
    .replace(/^\\ir \.\.\/migrations\/20261229112000_plan_v3_inventory_links\.sql$/m,()=>
      readFileSync(new URL('../../supabase/migrations/20261229112000_plan_v3_inventory_links.sql',import.meta.url),'utf8'));
  await a.query(inventory);
  console.log('Inventory movement, original R2 links and transfer-denial checks passed.');
} finally {
  a.release(true);
  b.release(true);
  await pool.end();
}
