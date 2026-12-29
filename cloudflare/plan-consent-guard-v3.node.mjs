import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {execFileSync} from 'node:child_process';
import {createConsentGuard} from './plan-consent-guard-v3.mjs';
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

test('schema has no client grants, sends, activation or replays',()=>{
  assert.doesNotMatch(ddl,/\bgrant\b|\bnotify\b|\binsert into\b|\bcreate role\b/i);
  assert.match(ddl,/enable always trigger bt_consent_change/);
  assert.match(ddl,/for share/);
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
      create table public.companies(organization_id uuid,id text);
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
    await assert.rejects(guard.acquire(make('import',{...fresh(),revision:2})),denied);
    const receipt=await authority.resolveTarget({...attempt,...identity});
    assert.equal(receipt.allowed,true);
    assert.equal(receipt.target,route.target);
    assert.deepEqual([counts.companies,counts.members,counts.preferences],[1,1,1]);
    const request=make('target',{...imp,...identity},route);
    assert.equal((await guard.acquire(request)).ownershipVerified,true);
    assert.equal((await guard.acquire({...request,route:{...route,target:'0'.repeat(64)}})).suppressed,true);
    await assert.rejects(guard.acquire(make('target',{...imp,...identity,nonce:nonce()},route)),denied);
    const a={...fresh(),...identity,gen:randomUUID(),reserve:'one',revision:4,directoryRevision:1,
      policyRevision:1,kind:'overdue',role:pin.role,slot:'day/'+imp.day,target,source:'d1',companyId:'1'.repeat(64),
      daysLate:1,streak:1};
    const policy={...fresh(),...identity,target,gen:a.gen,reserve:a.reserve,operation:null,directoryRevision:1,policyRevision:1};
    assert.equal((await guard.acquire(make('policy',policy))).suppressed,false);
    await pool.query('insert into private.plan_v3_legacy_day_holds values($1,$2,$3,$4,$5,$6)',[org,site,a.day,'held','email',a.slot]);
    await assert.rejects(guard.acquire(make('authorize',{...a,reserve:'held'},route)),denied);
    const claim=randomUUID(),auth=make('authorize',a,route,claim);
    const attempts=await Promise.allSettled([guard.acquire(auth),guard.acquire(auth)]);
    assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
    const expires=Number((await pool.query('select expires from private.plan_consent_permits')).rows[0].expires)-1000;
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
    let calls=0;
    const handoff=async({claim,rows})=>{
      calls++;assert.equal(rows.length,1);
      const c=await pool.connect();
      try{
        await c.query("set lock_timeout='100ms'");
        await c.query('update auth.users set updated_at=clock_timestamp()');
        await assert.rejects(c.query("update auth.users set banned_until=now()+interval '1 hour'"),e=>e.code==='55P03');
        await assert.rejects(c.query('insert into public.email_optouts values($1)',[address]),e=>e.code==='55P03');
      }finally{c.release(true);}
      return {claim,accepted:1,declined:0};
    };
    const outstanding={...a,reserve:'two',nonce:nonce()},claim2=randomUUID();
    await guard.acquire(make('authorize',outstanding,route,claim2));
    await guard.consume(job,handoff);
    await assert.rejects(guard.consume(job,handoff),denied);
    assert.equal(calls,1);
    assert.equal(readyChecks,1);
    await pool.query('insert into public.email_optouts values($1)',[address]);
    await assert.rejects(guard.acquire(make('checkout',outstanding,route,claim2)),denied);
    await pool.query('delete from public.email_optouts');
    await assert.rejects(guard.acquire(request),denied);
    await pool.query("update public.notification_preferences set email_enabled=false");
    const imp2={...fresh(),revision:2};
    await guard.acquire(make('import',imp2));
    assert.equal((await guard.acquire(make('target',{...imp2,...identity},route))).suppressed,true);
    await pool.query("update auth.users set banned_until=now()+interval '1 hour'");
    await assert.rejects(guard.acquire(make('target',{...imp2,...identity},route)),denied);
    await pool.query('alter table public.email_optouts disable trigger bt_notice_invalidate');
    await assert.rejects(guard.acquire(opening()),denied);
    await pool.query('alter table public.email_optouts enable always trigger bt_notice_invalidate');
    await pool.query('alter table auth.users disable trigger bt_consent_change');
    await assert.rejects(guard.acquire(opening()),denied);
  }finally{await pool.end();}
});
