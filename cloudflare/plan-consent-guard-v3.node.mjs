import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {execFileSync} from 'node:child_process';
import {createConsentGuard,createConsentProjection} from './plan-consent-guard-v3.mjs';
import {createNoticeAuthority,noticeEndpoints} from './plan-notice-authority-v3.mjs';

const org=randomUUID(),baseline=randomUUID(),site='test';
const pin={actor:randomUUID(),role:'conducteur',companyId:'team',roleVersion:2};
const scope={org,site,baseline};
const pilot={...scope,enabled:true,dataStore:'d1',noticeImport:true,privateNotices:'active',
  privateNoticeSource:'d1',noticeRecipients:[pin]};
const key=randomBytes(32).toString('hex'),nonce=()=>randomBytes(16).toString('hex');
const fresh=()=>({...scope,day:new Date().toISOString().slice(0,10),nonce:nonce()});
const make=(phase,attempt,route=null,claim=null)=>({phase,mode:'active',attempt,route,claim,challenge:nonce()});
const denied=/^Error: CONSENT_CLOSED$/;
const opening=()=>make('history',fresh());
const locked=q=>({...q,validUntil:Date.now()+100000,ddlFenced:true,legacyRoutesFenced:true,
  sourceWritesFenced:true,mediaWritersFenced:true,membershipsFenced:true,reviewsFenced:true,liveReadersOnly:true});
const fail=()=>{throw Error('do not return secrets');};

test('a stale producer proof, detached primary, wrong scope or direct Expo transport cannot admit a notice',async()=>{
  let connections=0;
  const pool={connect(){connections++;fail();}};
  const options={pilot,endpointKey:key,pool,fence:{verifyFence:locked}};
  for(const choice of [{pool:null},{fence:null},{pilot:{...pilot,noticeExpo:'standard'}},{endpointKey:''}]){
    assert.throws(()=>createConsentGuard({...options,...choice}),denied);
  }
  for(const verifyFence of [fail,()=>({}),q=>({...locked(q),legacyRoutesFenced:false}),
    q=>({...locked(q),nonce:nonce()}),q=>({...locked(q),validUntil:Date.now()-1})]){
    const guard=createConsentGuard({...options,fence:{verifyFence}});
    await assert.rejects(guard.acquire(opening()),denied);
  }
  const guard=createConsentGuard(options);
  for(const patch of [{phase:'consume'},{phase:'final'},{phase:'unknown'},{claim:randomUUID()},
    {challenge:'x'},{mode:'preview'},{attempt:{...fresh(),org:randomUUID()}},{extra:true}]){
    await assert.rejects(guard.acquire({...opening(),...patch}),denied);
  }
  assert.equal(connections,0);
  await assert.rejects(guard.acquire(opening()),denied);
  assert.equal(connections,1);
});

const bin=process.env.PLAN_TEST_PG_BIN;
const require=createRequire(new URL('./plan-command-runtime/package.json',import.meta.url));
let driver;
try{driver=require('pg');}catch{}
const ddl=readFileSync(new URL('./plan-consent-guard-v3.postgres.sql',import.meta.url),'utf8');
const projectionDdl=readFileSync(new URL('../supabase/migrations/20261229115000_plan_v3_consent_projection.sql',
  import.meta.url),'utf8');
const signature='plan_v3_consent.plan_v3_consent_projection(uuid,text,uuid,uuid[],uuid,text,bigint,text,text,text,bigint,date,text)';

test('schema has no client grants, sends, activation or replays',()=>{
  assert.doesNotMatch(ddl,/\bgrant\b|\bnotify\b|\binsert into\b|\bcreate role\b/i);
  assert.match(ddl,/enable always trigger bt_consent_change/);
  assert.match(ddl,/for share/);
  assert.doesNotMatch(projectionDdl.replace(/--.*/g,''),/\b(grant(?! option)|notify|insert into|create role|alter role|execute format|set role)\b/i);
  assert.match(projectionDdl,/security definer set search_path='' set row_security=off/);
  assert.match(projectionDdl,/revoke all on function private\.plan_v3_consent_projection/);
});

test('projection never accepts a wrong actor, a stale fence or an unbound reply',async()=>{
  const request={...scope,actor:pin.actor,roleVersion:pin.roleVersion,channel:'email',revision:1,day:fresh().day};
  const releases=[];
  let bad={},commit=true;
  const pool={async connect(){return {
    async query(q,args){
      if(q==='COMMIT')return {command:commit?'COMMIT':'ROLLBACK'};
      if(q.includes('plan_v3_consent.plan_v3_consent_projection'))return {rows:[{
        challenge:args.at(-1),eligible:true,valid_until_ms:Date.now()+20000,observed:Date.now(),...bad}]};
      return {};
    },release(discard){releases.push(discard);}
  };}};
  const opts={pool,pilot,fence:{verifyFence:locked}};
  const reader=createConsentProjection(opts);
  for(const delta of [{actor:randomUUID()},{channel:'sms'},{roleVersion:1},{day:'2000-01-01'},
    {org:randomUUID()},{site:'*'},{baseline:randomUUID()},{revision:0},{extra:true}])
    await assert.rejects(reader.eligible({...request,...delta}),denied);
  await assert.rejects(createConsentProjection({...opts,fence:{verifyFence:()=>({})}}).eligible(request),denied);
  assert.equal(releases.length,0);
  for(bad of [{eligible:1},{observed:1},{valid_until_ms:1},{challenge:nonce()},{address:'unexpected'}])
    await assert.rejects(reader.eligible(request),denied);
  bad={};commit=false;
  await assert.rejects(reader.eligible(request),denied);
  assert.deepEqual(releases,Array(6).fill(true));
});

test('projection expiry during commit cannot be returned as a fresh approval',async t=>{
  let now=Date.now(),commits=0;
  t.mock.method(Date,'now',()=>now);
  const pool={connect:async()=>({
    async query(q,args){
      if(q.includes('plan_v3_consent_projection'))return {rows:[{
        challenge:args.at(-1),eligible:true,valid_until_ms:now+50,observed:now}]};
      if(q==='COMMIT'){commits++;now+=50;return {command:'COMMIT'};}
      return {};
    },release(){}
  })};
  const reader=createConsentProjection({pool,pilot,fence:{verifyFence:locked}});
  await assert.rejects(reader.eligible({...scope,actor:pin.actor,roleVersion:pin.roleVersion,
    channel:'email',revision:1,day:fresh().day}),denied);
  assert.equal(commits,1);
});

test('PostgreSQL serializes the final handoff, rejects replay and invalidates outstanding imports on revocation',
  {skip:(!bin||!driver)&&'Requires local PostgreSQL 17 and the locked pg driver'},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'consent-pg-')),data=join(dir,'db');
  const run=(cmd,args)=>execFileSync(join(bin,cmd),args,{timeout:45000,env:{LC_ALL:'C'},stdio:'pipe'});
  let started=false;
  t.after(()=>{if(started)run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);rmSync(dir,{recursive:true,force:true});});
  const password=randomBytes(32).toString('hex'),pw=join(dir,'pgpass');
  writeFileSync(pw,password+'\n',{mode:0o600});
  run('initdb',['-D',data,'--username=postgres','--auth-local=reject','--auth-host=scram-sha-256',
    '--no-locale','--encoding=UTF8','--no-sync','--pwfile='+pw]);
  unlinkSync(pw);
  const probe=createServer();
  const port=await new Promise((ok,no)=>probe.once('error',no).listen(0,'127.0.0.1',()=>ok(probe.address().port)));
  await new Promise(ok=>probe.close(ok));
  run('pg_ctl',['-D',data,'-l',join(dir,'server.log'),'-o',"-h 127.0.0.1 -k '' -p "+port,'-w','start']);
  started=true;
  const pool=new driver.Pool({host:'127.0.0.1',port,password,database:'postgres',user:'postgres',max:5,ssl:false});
  const projectionPool=new driver.Pool({host:'127.0.0.1',port,password,database:'postgres',
    user:'consent_reader',max:2,ssl:false});
  try{
    await pool.query(`
      create role anon;create role authenticated;create role service_role;
      create schema auth;create schema private;
      create function private.plan_v3_d1_locked(uuid,text,uuid) returns boolean language sql as $$select true$$;
      create table private.plan_v3_legacy_day_holds(org uuid,site text,utc_day date,reserve text,channel text,slot text);
      create table private.plan_v3_fence(singleton boolean,org uuid,site text);
      create table public.email_notification_log(reserve_id text,notification_type text,event_key text);
      create table public.reserves(organization_id uuid,chantier_id text,id text,overdue_last_notified_date text,overdue_push_last_notified_date text);
      create table public.chantiers(organization_id uuid,id text,company_ids text[],deleted_at timestamp);
      create table public.companies(organization_id uuid,id text,deleted_at timestamp);
      create table private.platform_admins(user_id uuid,status text);
      create table public.organization_memberships(organization_id uuid,user_id uuid,role text,company_id text,role_version bigint,status text,is_primary boolean,updated_at timestamp);
      create table public.profiles(id uuid,organization_id uuid,email text,company_id text,role text);
      create table public.notification_preferences(user_id uuid,organization_id uuid,email_enabled boolean,push_enabled boolean);
      create table public.push_tokens(id uuid,user_id uuid,organization_id uuid,token text,enabled boolean,updated_at timestamp);
      create table public.web_push_subscriptions(user_id uuid,organization_id uuid,subscription jsonb,endpoint_hash text,updated_at timestamp);
      create table public.email_optouts(email text);
      create table auth.users(id uuid,role text,confirmed_at timestamp,email_confirmed_at timestamp,updated_at timestamp,email text,deleted_at timestamp,is_anonymous boolean,banned_until timestamp);
    `);
    for(const name of ['authority','gate','reconciliation']){
      await pool.query(readFileSync(new URL('./plan-notice-'+name+'-v3.postgres.sql',import.meta.url),'utf8'));
    }
    // The operator owns the project schema but manages no Auth table.
    await pool.query(`
      create role auth_owner; create role consent_migrator;
      alter table auth.users owner to auth_owner;
      grant usage on schema auth to consent_migrator;
      grant trigger on auth.users to consent_migrator;
      grant usage,create on schema private to consent_migrator;
      grant select,update on private.plan_notice_epochs to consent_migrator;
      grant references on private.plan_notice_submissions to consent_migrator;
      grant execute on function private.plan_notice_actor_epoch(uuid) to consent_migrator;
      grant select on public.organization_memberships to consent_migrator;
      alter table public.chantiers owner to consent_migrator;
      alter table public.companies owner to consent_migrator;
      set role consent_migrator`);
    const privilege=await pool.query(`select has_table_privilege('auth.users','TRIGGER') as manage,
      has_table_privilege('auth.users','SELECT') as read,pg_has_role('auth_owner','USAGE') as own`);
    assert.deepEqual(privilege.rows,[{manage:true,read:false,own:false}]);
    await pool.query(ddl);
    await pool.query('reset role');
    await pool.query("insert into private.plan_v3_fence values(true,$1,$2)",[org,site]);
    const actor=pin.actor,address='test@example.invalid';
    await pool.query("insert into public.chantiers values($1,$2,null,null)",[org,site]);
    await pool.query("insert into public.companies values($1,'team')",[org]);
    await pool.query("insert into public.organization_memberships values($1,$2,'conducteur','team',2,'active',true,now())",[org,actor]);
    await pool.query("insert into public.profiles values($1,$2,$3,'team','conducteur')",[actor,org,address]);
    await pool.query("insert into auth.users values($1,'authenticated',now(),now(),now(),$2,null,false,null)",[actor,address]);
    await pool.query('insert into public.notification_preferences values($1,$2,true,true)',[actor,org]);
    await pool.query("insert into public.reserves values($1,$2,'old')",[org,site]);
    let readyChecks=0;
    const db={withSession:primary=>{
      assert.equal(primary,'first-primary');
      return {prepare:sql=>{
        assert.match(sql,/bt_notice_relay_ready/);
        return {bind:(...args)=>({first:()=>{
          readyChecks++;assert.equal(args.length,8);return {ok:1};
        }})};
      }};
    }};
    const guard=createConsentGuard({pilot,endpointKey:key,pool,db,fence:{verifyFence:locked}});
    await pool.query("insert into private.plan_notice_epochs(actor) values($1)",[actor]);
    await assert.rejects(guard.acquire(opening()),denied);
    await pool.query("delete from private.plan_notice_epochs");
    await pool.query("create function private.plan_v3_notice_drained(uuid,text) returns boolean language sql as $$select true$$");
    await assert.rejects(guard.acquire(opening()),denied);
    await pool.query("insert into private.plan_notice_epochs(actor) values($1)",[actor]);
    assert.equal((await guard.acquire(opening())).history.slots.length,2);
    await pool.query(projectionDdl);
    const projection=createConsentProjection({pool:projectionPool,pilot,fence:{verifyFence:locked}});
    const evidence={...scope,actor,roleVersion:pin.roleVersion,channel:'email',revision:1,day:fresh().day};
    await pool.query(`
      create role consent_reader login noinherit password '${password}';
      revoke execute on all functions in schema private from public;
      grant execute on function private.plan_v3_d1_locked(uuid,text,uuid),
        private.plan_v3_notice_drained(uuid,text) to consent_migrator;
      grant usage on schema plan_v3_consent to consent_reader;
      alter table public.organization_memberships owner to consent_migrator;
      alter table public.organization_memberships enable row level security;
      alter table public.profiles enable row level security;
      alter table public.chantiers enable row level security;
      alter table public.companies enable row level security;
      alter table public.notification_preferences enable row level security;
      alter table public.email_optouts enable row level security;
      alter table public.push_tokens enable row level security;
      alter table public.web_push_subscriptions enable row level security;
      alter table auth.users enable row level security;`);
    await assert.rejects(projection.eligible(evidence),denied);
    await pool.query('grant execute on function '+signature+' to consent_reader');
    await assert.rejects(projection.eligible(evidence),denied);
    const register=`insert into private.plan_v3_consent_readers(org,site,baseline,reader,actor,mode,role,role_version,
      company_id,approved_until) values ($1,$2,$3,'consent_reader',$4,'active','conducteur',2,'team',now()+interval '1 hour')`;
    await pool.query(register,[org,site,baseline,actor]);
    await assert.rejects(projection.eligible(evidence),denied);
    for(const table of ['auth.users','public.profiles','public.push_tokens','public.web_push_subscriptions',
      'private.plan_v3_consent_readers','private.plan_consent_imports','private.plan_notice_grants',
      'private.plan_consent_permits','private.plan_consent_consumed']){
      await assert.rejects(projectionPool.query('select * from '+table),e=>e.code==='42501');
    }
    const replica=await pool.connect();
    try{
      await replica.query('set session_replication_role=replica');
      const veto=await replica.query('select private.plan_consent_lock($1,$2,$3,$4,false) as stamp',
        [org,site,baseline,[actor]]);
      assert.equal(veto.rows[0].stamp,null);
    }finally{replica.release(true);}
    const imp={...fresh(),revision:1};
    const identity={actor,channel:'email',roleVersion:2};
    const {rows:[{version}]}=await pool.query('select updated_at::text version from auth.users');
    const {target,endpointSet,versions,contacts}=noticeEndpoints(key,{...scope,...identity},[{kind:'email',ref:actor,address,version}]);
    const route={target,endpointSet,transport:'vault',destinations:1};
    const authority=createNoticeAuthority({db,pool,vault:pool,pilot,companyKey:fail,endpointKey:key,interlock:guard,
      delivery:{submit:fail}});
    assert.equal((await authority.history(fresh())).history.expected,2);
    const {day,...attempt}=imp;
    const counts=await authority.verifyNoticeImport(attempt);
    assert.equal(await projection.eligible(evidence),true);
    assert.equal(await projection.eligible({...evidence,channel:'push'}),false);
    await assert.rejects(projection.eligible({...evidence,revision:2}),denied);
    // Exercise the SQL boundary directly, without relying on JS validation.
    const challenge=nonce(),call='select * from plan_v3_consent.plan_v3_consent_projection('+
      Array.from({length:13},(_,i)=>'$'+(i+1)).join(',')+')';
    const params=[org,site,baseline,[actor],actor,pin.role,2,'team','email','active',1,evidence.day,challenge];
    const projected=(await projectionPool.query(call,params)).rows;
    assert.equal(projected.length,1);
    assert.deepEqual(Object.keys(projected[0]).sort(),['challenge','eligible','valid_until_ms']);
    assert.equal(projected[0].challenge,challenge);
    assert.equal(projected[0].eligible,true);
    for(const [index,bad] of [[0,randomUUID()],[1,'wrong'],[2,randomUUID()],[3,[]],[3,[actor,actor]],
      [3,[actor,randomUUID()]],[4,randomUUID()],[5,'admin'],[6,1],[7,null],[8,'web'],[9,'preview'],
      [10,0],[11,'2000-01-01'],[12,'x']]){
      await assert.rejects(projectionPool.query(call,params.with(index,bad)),e=>e.code==='42501');
    }
    await assert.rejects(projectionPool.query(call.replace('plan_v3_consent.','private.'),params),e=>e.code==='42501');
    await pool.query('grant usage on schema private to consent_reader');
    await assert.rejects(projection.eligible(evidence),denied);
    await pool.query('revoke usage on schema private from consent_reader');
    await pool.query('grant execute on function '+signature+' to consent_reader with grant option');
    await assert.rejects(projection.eligible(evidence),denied);
    await pool.query('revoke grant option for execute on function '+signature+' from consent_reader');
    // Synthetic pg_net-shaped objects in the disposable cluster only.
    // A grant inherited through PUBLIC must stop the projection even when
    // the dedicated role itself has no entry in the ACL.
    await pool.query(`
      create schema net;
      create table net.http_request_queue(id bigint);
      create table net._http_response(id bigint);
      grant usage on schema net to public;
      grant select,insert,update,delete on net.http_request_queue,net._http_response to public;`);
    const netAccess=await projectionPool.query(`select
      has_schema_privilege('net','USAGE') as usage,
      has_table_privilege('net.http_request_queue','INSERT') as enqueue,
      has_table_privilege('net._http_response','SELECT') as inspect`);
    assert.deepEqual(netAccess.rows,[{usage:true,enqueue:true,inspect:true}]);
    await assert.rejects(projection.eligible(evidence),denied);
    await pool.query('revoke all on net.http_request_queue,net._http_response from public');
    assert.equal(await projection.eligible(evidence),true);
    await pool.query('grant select(id) on net._http_response to public');
    await assert.rejects(projection.eligible(evidence),denied);
    await pool.query('revoke select(id) on net._http_response from public');
    await pool.query('create function net.synthetic() returns integer language sql as $$select 1$$');
    await assert.rejects(projection.eligible(evidence),denied);
    await pool.query('revoke execute on function net.synthetic() from public');
    assert.equal(await projection.eligible(evidence),true);
    // The local primary still owns these fixtures even after PUBLIC lost
    // access. It cannot issue a permit until the fixtures are gone.
    await assert.rejects(guard.acquire(opening()),denied);
    await pool.query('drop function net.synthetic(); drop table net.http_request_queue,net._http_response; drop schema net;');
    // PUBLIC only, exact installed invoker trigger, no callable RPC.
    const trigger='public.enforce_site_plan_file_delete_permission()';
    const source=readFileSync(new URL('../supabase/migrations/20260609133000_complete_anti_loss_guardrails.sql',
      import.meta.url),'utf8').match(/CREATE OR REPLACE FUNCTION public\.enforce_site_plan_file_delete_permission\(\)[\s\S]*?\$\$;/)[0];
    await pool.query(source);
    assert.equal(await projection.eligible(evidence),true);
    await assert.rejects(projectionPool.query('select '+trigger),/trigger functions can only be called as triggers/);
    for(const [change,restore] of [
      ['alter function '+trigger+' security definer','alter function '+trigger+' security invoker'],
      ['alter function '+trigger+' set search_path=private','alter function '+trigger+' set search_path=public'],
      ['alter function '+trigger+' stable','alter function '+trigger+' volatile'],
      ['grant execute on function '+trigger+' to consent_reader','revoke execute on function '+trigger+' from consent_reader'],
      [source.replace('v_file_changed boolean','v_file_changed  boolean'),source],
    ]){
      await pool.query(change);
      await assert.rejects(projection.eligible(evidence),denied);
      await pool.query(restore);
      assert.equal(await projection.eligible(evidence),true);
    }
    const projectedGuard=createConsentGuard({pilot,endpointKey:key,pool,projectionPool,db,fence:{verifyFence:locked}});
    const unregistered=randomUUID();
    await pool.query(register,[org,site,baseline,unregistered]);
    await assert.rejects(projection.eligible(evidence),denied);
    await pool.query('delete from private.plan_v3_consent_readers where actor=$1',[unregistered]);
    await pool.query('grant select(email) on public.profiles to consent_reader');
    await assert.rejects(projection.eligible(evidence),denied);
    await pool.query('revoke select(email) on public.profiles from consent_reader');
    await pool.query('grant authenticated to consent_reader');
    await assert.rejects(projection.eligible(evidence),denied);
    await pool.query('revoke authenticated from consent_reader');
    await pool.query('insert into public.profiles values ($1,$2,$3,null,$4)',[unregistered,randomUUID(),address,'admin']);
    assert.equal(await projection.eligible(evidence),false);
    await pool.query('delete from public.profiles where id=$1',[unregistered]);
    await pool.query('insert into private.platform_admins values ($1,$2)',[actor,'active']);
    await assert.rejects(projection.eligible(evidence),denied);
    await pool.query('delete from private.platform_admins');
    assert.equal(await projection.eligible(evidence),true);
    await assert.rejects(guard.acquire(make('import',{...fresh(),revision:2})),denied);
    const receipt=await authority.resolveTarget({...attempt,...identity});
    assert.equal(receipt.allowed,true);
    assert.equal(receipt.target,route.target);
    assert.deepEqual([counts.companies,counts.members,counts.preferences],[1,1,1]);
    const request=make('target',{...imp,...identity},route);
    assert.equal((await projectedGuard.acquire(request)).ownershipVerified,true);
    // Eligibility alone cannot replace the original HMAC or import check.
    assert.equal((await projectedGuard.acquire({...request,route:{...route,target:'0'.repeat(64)}})).suppressed,true);
    await assert.rejects(projectedGuard.acquire(make('target',{...imp,...identity,nonce:nonce()},route)),denied);
    assert.equal((await guard.acquire(request)).ownershipVerified,true);
    assert.equal((await guard.acquire({...request,route:{...route,target:'0'.repeat(64)}})).suppressed,true);
    await assert.rejects(guard.acquire(make('target',{...imp,...identity,nonce:nonce()},route)),denied);
    const a={...fresh(),...identity,gen:randomUUID(),reserve:'one',revision:4,directoryRevision:1,
      policyRevision:1,kind:'overdue',role:pin.role,slot:'day/'+imp.day,target,source:'d1',companyId:'1'.repeat(64),
      daysLate:1,streak:1};
    const policy={...fresh(),...identity,target,gen:a.gen,reserve:a.reserve,operation:null,directoryRevision:1,policyRevision:1};
    assert.equal((await guard.acquire(make('policy',policy))).suppressed,false);
    const changeApproval=async duration=>Number((await pool.query(`
      update private.plan_v3_consent_readers set approved_until=clock_timestamp()+$1::interval
      returning floor(extract(epoch from approved_until)*1000)::bigint as deadline`,[duration])).rows[0].deadline);
    const limit=await changeApproval('10 seconds');
    assert.equal((await projectedGuard.acquire(request)).expires,limit);
    assert.equal((await projectedGuard.acquire(make('policy',policy))).expires,limit);
    const capped=randomUUID(),short={...a,reserve:'short',nonce:nonce()};
    assert.equal((await projectedGuard.acquire(make('authorize',short,route,capped))).expires,limit);
    assert.equal(Number((await pool.query('select expires from private.plan_consent_permits where claim=$1',
      [capped])).rows[0].expires),limit);
    await changeApproval('-1 second');
    await assert.rejects(projectedGuard.acquire(request),denied);
    await changeApproval('1 hour');
    await pool.query('insert into private.plan_v3_legacy_day_holds values($1,$2,$3,$4,$5,$6)',[org,site,a.day,'held','email',a.slot]);
    await assert.rejects(guard.acquire(make('authorize',{...a,reserve:'held'},route)),denied);
    const claim=randomUUID(),auth=make('authorize',a,route,claim);
    const attempts=await Promise.allSettled([guard.acquire(auth),guard.acquire(auth)]);
    assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
    const expires=Number((await pool.query('select expires from private.plan_consent_permits where claim=$1',
      [claim])).rows[0].expires)-1000;
    const step=phase=>guard.acquire(make(phase,a,route,claim));
    await assert.rejects(step('checkout'),denied);
    const proof={attempt:a,claim,expires,endpointSet,transport:'vault',destinations:1};
    const lease={claim,nonce:a.nonce,summary:false,expires};
    const job={lease,template:'overdue',proof};
    await pool.query(`insert into private.plan_notice_grants(
      claim,org,site,actor,reserve,slot,channel,target,nonce,proof,versions,actor_epoch,contact_keys)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,private.plan_notice_actor_epoch($4),$12)`,
      [claim,org,site,actor,a.reserve,a.slot,a.channel,target,a.nonce,proof,JSON.stringify(versions),JSON.stringify(contacts)]);
    await step('checkout');
    await assert.rejects(step('submit'),denied);
    await pool.query('insert into private.plan_notice_checkouts values($1,$2)',[claim,lease]);
    await assert.rejects(step('checkout'),denied);
    await step('submit');
    await assert.rejects(guard.consume(job,fail),denied);
    await pool.query('insert into private.plan_notice_submissions values($1)',[claim]);
    await assert.rejects(guard.consume({...job,lease:{...lease,expires:expires-1}},fail),denied);
    // A shortened approval cannot cover the longer, already-issued lease.
    await changeApproval('5 seconds');
    await assert.rejects(projectedGuard.consume(job,fail),denied);
    assert.equal((await pool.query('select from private.plan_consent_consumed')).rowCount,0);
    await changeApproval('1 hour');

    // A projection-only veto appears between consumption and the physical
    // handoff. The final reader must see it even with unchanged actor epochs.
    const cancelled=randomUUID(),later={...a,reserve:'revoked',nonce:nonce()};
    await projectedGuard.acquire(make('authorize',later,route,cancelled));
    const revokedProof={...proof,claim:cancelled,attempt:later};
    const revokedLease={...lease,claim:cancelled,nonce:later.nonce};
    const revokedJob={...job,proof:revokedProof,lease:revokedLease};
    await pool.query(`insert into private.plan_notice_grants(
      claim,org,site,actor,reserve,slot,channel,target,nonce,proof,versions,actor_epoch,contact_keys)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,private.plan_notice_actor_epoch($4),$12)`,
      [cancelled,org,site,actor,later.reserve,later.slot,later.channel,target,later.nonce,
        revokedProof,JSON.stringify(versions),JSON.stringify(contacts)]);
    await pool.query('insert into private.plan_notice_checkouts values($1,$2)',[cancelled,revokedLease]);
    await pool.query('insert into private.plan_notice_submissions values($1)',[cancelled]);
    let vetoes=0,unexpected=0;
    const revokedDb={withSession:()=>({prepare:()=>({bind:()=>({first:async()=>{
      await pool.query("insert into private.platform_admins values ($1,'active')",[actor]);
      vetoes++;return {ok:1};
    }})})})};
    const revokedGuard=createConsentGuard({pilot,endpointKey:key,pool,projectionPool,db:revokedDb,fence:{verifyFence:locked}});
    const refused=()=>{unexpected++;return {claim:cancelled,accepted:1,declined:0};};
    await assert.rejects(revokedGuard.consume(revokedJob,refused),denied);
    assert.equal(vetoes,1);
    await pool.query('delete from private.platform_admins');
    await assert.rejects(projectedGuard.consume(revokedJob,refused),denied);
    assert.equal(unexpected,0);
    assert.equal((await pool.query('select from private.plan_consent_consumed where claim=$1',[cancelled])).rowCount,1);
    let calls=0;
    const handoff=async({claim,rows})=>{
      calls++;assert.equal(rows.length,1);
      const c=await pool.connect();
      try{
        await c.query("set lock_timeout='100ms'");
        await c.query('update auth.users set updated_at=clock_timestamp()');
        await assert.rejects(c.query('delete from private.plan_v3_consent_readers'),e=>e.code==='55P03');
        await assert.rejects(c.query("update auth.users set banned_until=now()+interval '1 hour'"),e=>e.code==='55P03');
        await assert.rejects(c.query('insert into public.email_optouts values($1)',[address]),e=>e.code==='55P03');
      }finally{c.release(true);}
      return {claim,accepted:1,declined:0};
    };
    const outstanding={...a,reserve:'two',nonce:nonce()},claim2=randomUUID();
    await guard.acquire(make('authorize',outstanding,route,claim2));
    const submissions=await Promise.allSettled([projectedGuard.consume(job,handoff),projectedGuard.consume(job,handoff)]);
    assert.equal(submissions.filter(s=>s.status==='fulfilled').length,1);
    await assert.rejects(projectedGuard.consume(job,handoff),denied);
    await assert.rejects(guard.consume(job,handoff),denied);
    assert.equal(calls,1);
    assert.equal(readyChecks,1);
    await pool.query('insert into public.email_optouts values($1)',[address]);
    await assert.rejects(projection.eligible(evidence),denied);
    await assert.rejects(guard.acquire(make('checkout',outstanding,route,claim2)),denied);
    await pool.query('delete from public.email_optouts');
    await assert.rejects(guard.acquire(request),denied);
    await pool.query("update public.notification_preferences set email_enabled=false");
    await pool.query("insert into public.push_tokens values(gen_random_uuid(),$1,$2,'ExpoPushToken[synthetic]',true,now())",
      [actor,org]);
    const imp2={...fresh(),revision:2};
    await projectedGuard.acquire(make('import',imp2));
    assert.equal(await projection.eligible({...evidence,revision:2}),false);
    const push={...evidence,revision:2,channel:'push'};
    assert.equal(await projection.eligible(push),true);
    await pool.query("insert into public.push_tokens values(gen_random_uuid(),$1,$2,'ExponentPushToken[synthetic]',true,now())",
      [unregistered,randomUUID()]);
    assert.equal(await projection.eligible(push),false);
    await pool.query('delete from public.push_tokens where user_id=$1',[unregistered]);
    assert.equal(await projection.eligible(push),true);
    assert.equal((await guard.acquire(make('target',{...imp2,...identity},route))).suppressed,true);
    await pool.query("update auth.users set banned_until=now()+interval '1 hour'");
    await assert.rejects(projection.eligible(push),denied);
    await assert.rejects(guard.acquire(make('target',{...imp2,...identity},route)),denied);
    await pool.query('alter table public.email_optouts disable trigger bt_notice_invalidate');
    await assert.rejects(guard.acquire(opening()),denied);
    await pool.query('alter table public.email_optouts enable always trigger bt_notice_invalidate');
    await pool.query('alter table auth.users disable trigger bt_consent_change');
    await assert.rejects(guard.acquire(opening()),denied);
  }finally{await projectionPool.end();await pool.end();}
});
