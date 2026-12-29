import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {execFileSync} from 'node:child_process';
import {noticeEndpoints,createNoticeAuthority} from './plan-notice-authority-v3.mjs';
import {privateNoticePilot} from './plan-notice-runtime-v3.mjs';
import {createConsentGuard} from './plan-consent-guard-v3.mjs';
import {deliveryRpc} from './plan-notice-delivery-v3.mjs';
import {reconcileExpoReceipts} from './plan-notice-receipts-v3.mjs';

const scope={org:randomUUID(),site:'test',baseline:randomUUID()};
const pin={actor:randomUUID(),role:'conducteur',companyId:'team',roleVersion:2};
const raw={...scope,noticeQueueName:'test-queue',noticeRecipients:[pin],mode:'active',expo:'vault',overdue:'individual'};
const nonce=()=>randomBytes(16).toString('hex');
const key=randomBytes(32).toString('hex');
const binding=role=>({connectionString:'postgresql://'+role+'.invalid/test'});
const locked=q=>({...q,validUntil:Date.now()+100000,ddlFenced:true,legacyRoutesFenced:true,sourceWritesFenced:true,
  mediaWritersFenced:true,membershipsFenced:true,reviewsFenced:true,liveReadersOnly:true});
const env={PLAN_NOTICE_PILOT:JSON.stringify(raw),PLAN_NOTICES_V3_MODE:'active',
  PLAN_JOURNAL_MODE:'independent-v1',PLAN_JOURNAL_READ:binding('journal'),
  PLAN_NOTICE_DELIVERY_MODE:'expo-only-v1',PLAN_NOTICE_EXPO_AUTH:'bearer',PLAN_NOTICE_EXPO_TOKEN:'synthetic',
  PLAN_CONSENT_PRIMARY:binding('primary'),PLAN_CONSENT_PROJECTION:binding('projection'),PLAN_NOTICE_TICKETS:binding('tickets'),
  PLAN_NOTICE_ENDPOINT_KEY:key,PLAN_DB:{withSession(){}},PLAN_FENCE:{verifyFence:locked}};
const denied=/^Error: NOTICE_DELIVERY$/;
const flags={accountCurrent:true,membershipCurrent:true,siteAuthorized:true,assignmentVerified:true,
  consentCurrent:true,destinationCurrent:true,writersFenced:true,deliveryExclusive:true,legacyFenced:true,
  policyCutover:true,leaseHeld:true};
function jobFor(attempt,route,expires){
  const lease={claim:randomUUID(),nonce:attempt.nonce,summary:false,expires};
  return {lease,template:attempt.kind,proof:{...flags,claim:lease.claim,attempt,expires,
    transport:'vault',provider:'expo-only-v1',endpointSet:route.endpointSet,destinations:route.destinations}};
}

test('vault refuses preview, mixed configuration, unsupported channels and stale jobs before opening pools',async t=>{
  let opened=0,sent=0;
  class Pool {constructor(){opened++;}}
  t.mock.method(globalThis,'fetch',()=>{sent++;throw Error('forbidden');});
  const job=jobFor({...scope,channel:'push',kind:'status'}, {}, Date.now()+60000);
  for(const delta of [{PLAN_JOURNAL_MODE:undefined},{PLAN_JOURNAL_MODE:'off'},
    {PLAN_JOURNAL_READ:undefined},{PLAN_JOURNAL_READ:env.PLAN_NOTICE_TICKETS},{PLAN_NOTICE_QUEUE_KEY:'forbidden'},{PLAN_NOTICE_EXPO_AUTH:undefined},
    {PLAN_NOTICE_EXPO_AUTH:'standard'},{PLAN_NOTICE_EXPO_TOKEN:undefined},{PLAN_NOTICE_EXPO_TOKEN:key},
    {PLAN_NOTICE_DELIVERY_MODE:undefined},{PLAN_CONSENT_PROJECTION:undefined},{PLAN_NOTICE_TICKETS:env.PLAN_CONSENT_PRIMARY},
    {PLAN_FENCE:null},{PLAN_NOTICE_PILOT:JSON.stringify({...raw,expo:'bearer'})},
    {PLAN_NOTICES_V3_MODE:'preview',PLAN_NOTICE_PILOT:JSON.stringify({...raw,mode:'preview'})}]){
    await assert.rejects(deliveryRpc(Pool,{...env,...delta},[job]),denied);
  }
  for(const args of [[],[job,job],[{...job,address:'forbidden'}],[{...job,template:'custom'}],
    [{...job,proof:{...job.proof,transport:'expo'}}],[{...job,proof:{...job.proof,leaseHeld:false}}],
    [{...job,proof:{...job.proof,provider:undefined}}],
    [{...job,proof:{...job.proof,attempt:{...job.proof.attempt,channel:'email'}}}],
    [{...job,lease:{...job.lease,expires:1}}]]){
    await assert.rejects(deliveryRpc(Pool,env,args),denied);
  }
  assert.equal(opened+sent,0);
});

test('the Expo-only authority refuses mail and mixed browser/mobile sets at import, before a claim',async()=>{
  const pilot=privateNoticePilot(env),email={kind:'email',ref:pin.actor,version:'v',address:'test@example.invalid'};
  const expo={kind:'expo',ref:randomUUID(),version:'v',address:'ExpoPushToken[test]'};
  const {createHash}=await import('node:crypto');
  const endpoint='https://test.invalid/push';
  const web={kind:'web',ref:createHash('sha256').update(endpoint).digest('hex'),version:'v',address:JSON.stringify({endpoint})};
  let devices=[];
  const vault={connect:async()=>({release(){},async query(q){
    if(q==='BEGIN'||q==='SET LOCAL row_security=off'||q==='COMMIT')return {command:q};
    if(q.includes('public.push_tokens'))return {rows:devices};
    if(q.includes('plan_notice_tickets')||q.includes('plan_notice_daily_holds'))return {rows:[]};
    if(q.includes('plan_v3_d1_locked'))return {rows:[{locked:true}]};
    throw Error('unexpected query');
  }})};
  const authority=createNoticeAuthority({db:env.PLAN_DB,pilot,vault,pool:vault,companyKey:()=>{},endpointKey:key,
    deliveryMode:'expo-only-v1',delivery:{submit(){throw Error('forbidden');}},
    interlock:{acquire:request=>({request,expires:Date.now()+20000,importExclusive:true,
      legacyFenced:true,deliveryExclusive:true,policyCutover:true,suppressed:false,ownershipVerified:true,
      history:{...scope,day:request.attempt.day,drained:true,complete:true,expected:0,slots:[]}})}});
  for(const [channel,rows,expected] of [['email',[email],false],['push',[web],false],['push',[expo,web],false],['push',[expo],true]]){
    devices=rows;
    const r=await authority.resolveTarget({...scope,actor:pin.actor,channel,revision:1,nonce:nonce()});
    assert.equal(r.allowed,expected);
    assert.equal(Object.hasOwn(r,'target'),expected);
  }
});

const bin=process.env.PLAN_TEST_PG_BIN;
const require=createRequire(new URL('./plan-command-runtime/package.json',import.meta.url));
let driver;
try{driver=require('pg');}catch{}
const source=file=>readFileSync(new URL(file,import.meta.url),'utf8');

test('private Expo vault uses the real primary consent gate, persists immutable tickets and never resends',
  {skip:(!bin||!driver)&&'Requires disposable PostgreSQL 17 and pg'},async t=>{
  // Disposable loopback database only. No account, endpoint or external
  // service is contacted. D1, the writer fence and vendor are synthetic.
  const calls=[],polls=[];
  let response=()=>Response.json({data:[{status:'ok',id:'synthetic-a'},{status:'ok',id:'synthetic-b'}]});
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(init.redirect,'manual');
    assert.equal(init.headers.authorization,'Bearer synthetic');
    if(url==='https://exp.host/--/api/v2/push/getReceipts'){
      polls.push(JSON.parse(init.body).ids);return Response.json({data:{'synthetic-a':{status:'ok'}}});
    }
    assert.equal(url,'https://exp.host/--/api/v2/push/send');
    calls.push(JSON.parse(init.body));
    return response();
  });
  const dir=mkdtempSync(join(tmpdir(),'bt-vault-')),data=join(dir,'db');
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
  const connect=user=>new driver.Pool({host:'127.0.0.1',port,password,database:'postgres',user,max:4,ssl:false});
  const pool=connect('postgres'),projectionPool=connect('consent_reader'),tickets=connect('ticket_writer');
  const journal=connect('journal_reader'),generation=randomUUID();
  const registry=new Map([[env.PLAN_JOURNAL_READ,journal],[env.PLAN_CONSENT_PRIMARY,pool],[env.PLAN_CONSENT_PROJECTION,projectionPool],
    [env.PLAN_NOTICE_TICKETS,tickets]].map(([b,p])=>[b.connectionString,p]));
  let opened=0,closed=0;
  class Pool{
    constructor({connectionString}){this.pool=registry.get(connectionString);opened++;}
    connect(){return this.pool.connect();}
    end(){closed++;}
  }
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
    await pool.query(source('./plan-consent-guard-v3.postgres.sql'));
    await pool.query(source('../supabase/migrations/20261229115000_plan_v3_consent_projection.sql'));
    await pool.query(`
      create function private.plan_v3_notice_drained(uuid,text) returns boolean language sql as $$select true$$;
      create role consent_reader login noinherit password '${password}';
      create role journal_reader login noinherit password '${password}';
      create schema plan_journal_api_v3;
      create table private.fixture_journal (gen uuid);
      insert into private.fixture_journal values ('${generation}');
      create function plan_journal_api_v3.plan_v3_journal_read(uuid,text,text) returns jsonb
        language sql volatile security definer set search_path='' as $$
          select jsonb_build_object('org',$1,'site',$2,'epoch','${scope.baseline}','generation',gen,
            'digest',repeat('a',64),'revision','1','challenge',$3,
            'observedAt',floor(extract(epoch from clock_timestamp())*1000)::bigint)
            from private.fixture_journal for share
        $$;
      revoke all on schema plan_journal_api_v3 from public;
      grant usage on schema plan_journal_api_v3 to journal_reader;
      grant execute on all functions in schema plan_journal_api_v3 to journal_reader;
      create role ticket_writer login noinherit password '${password}';
      revoke execute on all functions in schema private from public;
      grant usage on schema plan_v3_consent to consent_reader;
      grant execute on all functions in schema plan_v3_consent to consent_reader;
      grant usage on schema private to ticket_writer;
      grant select on private.plan_notice_grants,private.plan_notice_checkouts,private.plan_notice_submissions,
        private.plan_consent_consumed,private.plan_notice_tickets,private.plan_notice_receipts to ticket_writer;
      grant insert on private.plan_notice_tickets to ticket_writer;`);
    const {actor}=pin,{org,site,baseline}=scope;
    await pool.query("insert into private.plan_v3_fence values(true,$1,$2)",[org,site]);
    await pool.query("insert into public.chantiers values($1,$2,null,null)",[org,site]);
    await pool.query("insert into public.companies values($1,'team')",[org]);
    await pool.query("insert into public.organization_memberships values($1,$2,'conducteur','team',2,'active',true,now())",[org,actor]);
    await pool.query("insert into public.profiles values($1,$2,null,'team','conducteur')",[actor,org]);
    await pool.query("insert into auth.users values($1,'authenticated',now(),now(),now(),null,null,false,null)",[actor]);
    await pool.query('insert into public.notification_preferences values($1,$2,true,true)',[actor,org]);
    await pool.query(`insert into public.push_tokens(id,user_id,organization_id,token,enabled,updated_at)
      select gen_random_uuid(),$1,$2,'ExpoPushToken[synthetic_'||n||']',true,now() from generate_series(1,2) n`,[actor,org]);
    await pool.query("insert into private.plan_notice_epochs(actor) values($1)",[actor]);
    await pool.query(`insert into private.plan_v3_consent_readers(org,site,baseline,reader,actor,mode,role,role_version,
      company_id,approved_until) values ($1,$2,$3,'consent_reader',$4,'active','conducteur',2,'team',now()+interval '1 hour')`,
      [org,site,baseline,actor]);
    let live=true;
    const db={withSession:primary=>{
      assert.equal(primary,'first-primary');
      return {prepare:sql=>{
        assert.match(sql,/bt_notice_relay_ready/);
        return {bind:(...args)=>({first:()=>{assert.equal(args.length,8);return {ok:Number(live)};}})};
      }};
    }};
    const current={...env,PLAN_DB:db};
    const guard=createConsentGuard({pilot:privateNoticePilot(current),pool,projectionPool,db,fence:env.PLAN_FENCE,endpointKey:key});
    const day=new Date().toISOString().slice(0,10);
    const acquire=(phase,attempt,route=null,claim=null)=>guard.acquire({phase,mode:'active',attempt,route,claim,challenge:nonce()});
    const {expires}=await acquire('import',{...scope,day,revision:1,nonce:nonce()});
    const devices=(await pool.query("select 'expo' as kind,id::text ref,updated_at::text version,token address from public.push_tokens order by id::text")).rows;
    const {endpointSet,target,versions,contacts}=noticeEndpoints(key,{...scope,actor,channel:'push'},devices);
    const route={endpointSet,target,transport:'vault',destinations:2};
    const issue=async reserve=>{
      const attempt={...scope,actor,nonce:nonce(),day,roleVersion:2,channel:'push',role:pin.role,gen:generation,
        reserve,revision:4,directoryRevision:1,policyRevision:1,kind:'overdue',slot:'day/'+day,target,source:'d1',
        companyId:'1'.repeat(64),daysLate:1,streak:1};
      const job=jobFor(attempt,route,Math.min(expires-100,Date.now()+25000));
      const {claim}=job.lease;
      await acquire('authorize',attempt,route,claim);
      await pool.query(`insert into private.plan_notice_grants(
        claim,org,site,actor,reserve,slot,channel,target,nonce,proof,versions,actor_epoch,contact_keys)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,private.plan_notice_actor_epoch($4),$12)`,
        [claim,org,site,actor,reserve,attempt.slot,'push',target,attempt.nonce,job.proof,JSON.stringify(versions),JSON.stringify(contacts)]);
      await pool.query('insert into private.plan_notice_checkouts values($1,$2)',[claim,job.lease]);
      await pool.query('insert into private.plan_notice_submissions values($1)',[claim]);
      return job;
    };
    const deliver=job=>deliveryRpc(Pool,current,[job]);
    const success=await issue('first'),{claim}=success.lease;
    await pool.query('grant update on private.plan_notice_tickets to ticket_writer');
    await assert.rejects(deliver(success),denied);
    await pool.query('revoke update on private.plan_notice_tickets from ticket_writer');
    assert.equal(calls.length,0);
    // A generation mismatch must fail before durable consumption. At
    // handoff, the reader must still hold the shared lock on this scope.
    await pool.query('update private.fixture_journal set gen=gen_random_uuid()');
    await assert.rejects(deliver(success),denied);
    assert.equal((await pool.query('select from private.plan_consent_consumed')).rowCount,0);
    assert.equal(calls.length,0);
    await pool.query('update private.fixture_journal set gen=$1',[generation]);
    const accepted=response;
    let locked=false;
    response=async()=>{
      await assert.rejects(pool.query('select from private.fixture_journal for update nowait'),{code:'55P03'});
      locked=true;
      return accepted();
    };
    const attempt=await Promise.allSettled([deliver(success),deliver(success)]);
    assert.equal(locked,true);
    assert.equal((await pool.query('select from private.fixture_journal for update nowait')).rowCount,1);
    assert.deepEqual(attempt.filter(r=>r.status==='fulfilled').map(r=>r.value),[{claim,accepted:2,declined:0}]);
    assert.equal(calls.length,1);
    assert.deepEqual(calls[0],devices.map(r=>({to:r.address,title:'BuildTrack',sound:'default',
      channelId:'buildtrack',body:'Une réserve est en retard.'})));
    const ledger=async()=> (await pool.query('select position,endpoint,ticket,invalid from private.plan_notice_tickets order by position')).rows;
    assert.deepEqual(await ledger(),versions.map((endpoint,position)=>({position,endpoint,
      ticket:position?'synthetic-b':'synthetic-a',invalid:false})));
    await assert.rejects(deliver(success),denied);
    const options={...scope,vault:pool,expo:'bearer',expoAccessToken:'synthetic',transport:'expo-only-v1'};
    for(const override of [{transport:'expo'},{transport:'email'},{site:'wrong'},{baseline:randomUUID()}])
      await assert.rejects(reconcileExpoReceipts({...options,...override},claim),/NOTICE_RECEIPTS/);
    assert.equal(polls.length,0);
    assert.deepEqual(await reconcileExpoReceipts(options,claim),{ok:1,invalid:0,failed:0,pending:1});
    assert.deepEqual(polls,[['synthetic-a','synthetic-b']]);
    // No outgoing acknowledgement, no second submission, no partial record.
    response=()=>{throw Error('uncertain');};
    const lost=await issue('lost');
    await assert.rejects(deliver(lost),denied);
    await assert.rejects(deliver(lost),denied);
    assert.equal(calls.length,2);
    response=()=>Response.json({data:[{status:'ok',id:'synthetic-c'},{status:'ok',id:'synthetic-b'}]});
    const conflict=await issue('conflicting-ticket');
    await assert.rejects(deliver(conflict),denied);
    await assert.rejects(deliver(conflict),denied);
    assert.equal(calls.length,3);
    assert.equal((await ledger()).length,2);
    const veto=await issue('veto');
    live=false;
    await assert.rejects(deliver(veto),denied);
    live=true;
    await assert.rejects(deliver(veto),denied);
    assert.equal(calls.length,3);
    const queued=await issue('queued');
    response=()=>Response.json({data:[{status:'ok',id:'synthetic-d'},
      {status:'error',details:{error:'DeviceNotRegistered'}}]});
    const mixed=await issue('partial');
    assert.deepEqual(await deliver(mixed),{claim:mixed.lease.claim,accepted:1,declined:1});
    await assert.rejects(deliver(mixed),denied);
    assert.equal(calls.length,4);
    assert.equal((await ledger()).filter(r=>r.invalid&&r.ticket===null&&r.endpoint===versions[1]).length,1);
    await assert.rejects(deliver(queued),denied);
    await assert.rejects(deliver(queued),denied);
    const revoked=await issue('revoked');
    await pool.query('update public.notification_preferences set push_enabled=false');
    await assert.rejects(deliver(revoked),denied);
    assert.equal(calls.length,4);
    assert.equal((await pool.query('select from private.plan_consent_consumed')).rowCount,6);
    assert.equal(opened,closed);
  }finally{await Promise.all([pool.end(),projectionPool.end(),tickets.end(),journal.end()]);}
});
