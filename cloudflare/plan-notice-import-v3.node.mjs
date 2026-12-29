import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {actor,org,site,fixture,create,req,token,status} from './plan-d1-fixture.mjs';
import {createD1Source} from './plan-d1-source-v3.mjs';
import {createAccountDirectory} from './plan-d1-accounts-v3.mjs';
import {createPlanCoordinator} from './plan-coordinator-v3.mjs';
import {createPlanPublisher} from './plan-publisher-v3.mjs';
import {reconcileExpoReceipts} from './plan-notice-receipts-v3.mjs';
import {createNoticeAuthority,noticeEndpoints} from './plan-notice-authority-v3.mjs';
import {createNoticeImporter,checkNoticeRecipient} from './plan-notice-import-v3.mjs';
import {createPlanNotifier,createPrivateNotifier,suppressNoticeDestination} from './plan-reminders-v3.mjs';
import {createD1NoticeRelay,noticeRelayCounts} from './plan-notice-relay-v3.mjs';
import {createPrivateNoticeJobs,createPrivateNoticeRevocations} from './plan-notice-jobs-v3.mjs';
import {createNoticeWorker,noticeProviderCounts} from './plan-notice-provider-v3.mjs';
import {createPrivateNoticeRuntime,createNoticeCompanyKey,createNoticeQueueCipher} from './plan-notice-runtime-v3.mjs';

const opaque=s=>createHash('sha256').update('synthetic-only:'+s).digest('hex');
const company='example-company-id',label='Test company';
const rejected=promise=>assert.rejects(promise,e=>e.message==='NOTICE_IMPORT'&&!e.cause);

// Execute the projection, joins and opt-out filters on a second SQLite
// connection. Only PostgreSQL-specific syntax and primary checks are mocked.
function source(t) {
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  const flags=['email_enabled','push_enabled','reserve_created_email','reserve_created_push',
    'reserve_status_email','reserve_status_push','reserve_overdue_email','reserve_overdue_push',
    'reserve_critical_email','reserve_critical_push','critical_always_push','quiet_hours_enabled'];
  sql.exec(`CREATE TABLE chantiers(id,organization_id,deleted_at,company_ids);
    CREATE TABLE companies(id,name,organization_id);
    CREATE TABLE organization_memberships(user_id,organization_id,company_id,status,role,role_version,is_primary,updated_at);
    CREATE TABLE profiles(id,organization_id,company_id,role,email);
    CREATE TABLE notification_preferences(user_id,organization_id,
      ${flags.map(k=>k+' INTEGER NOT NULL DEFAULT 1').join(',')},
      quiet_hours_start TEXT DEFAULT '19:00', quiet_hours_end TEXT DEFAULT '07:00',
      quiet_hours_timezone TEXT DEFAULT 'Europe/Paris');
    CREATE TABLE email_optouts(email);
    CREATE TABLE push_tokens(user_id,organization_id,enabled,token);
    CREATE TABLE web_push_subscriptions(user_id,organization_id,subscription);`);
  const add=(name,...args)=>sql.prepare('INSERT INTO '+name+' VALUES('+args.map(()=>'?').join(',')+')').run(...args);
  add('chantiers',site,org,null,JSON.stringify([company]));
  add('companies',company,label,org);
  function member(a) {
    add('organization_memberships',a,org,company,'active','conducteur','5',1,10);
    add('profiles',a,org,company,'conducteur',' Test@Example.Invalid ');
    sql.prepare('INSERT INTO notification_preferences(user_id,organization_id) VALUES(?,?)').run(a,org);
    add('push_tokens',a,org,1,'never-copy-a-push-token');
  }
  member(actor);
  const releases=[],live={enabled:true,queries:0};
  const pool={async connect(){
    let reading=false;
    return {
      async query(q,params=[]) {
        if(q==='BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'){reading=true;return {};}
        assert.ok(reading);
        if(q==='SET LOCAL row_security=off')return {};
        if(['COMMIT','ROLLBACK'].includes(q))return {command:q};
        assert.match(q,/^SELECT /);
        assert.doesNotMatch(q,/auth[.]sessions/);
        if(q.includes('auth.users')){
          assert.match(q,/confirmed_at IS NOT NULL/);
          assert.match(q,/banned_until/);
          live.queries++;
          return {rows:live.enabled?[{ok:1}]:[]};
        }
        if(q.includes('public.chantiers')){
          assert.match(q,/pg_is_in_recovery/);
          assert.match(q,/transaction_read_only/);
          assert.match(q,/row_security/);
          q=q.split('AND NOT pg_catalog')[0];
        }
        let query=q.replaceAll('public.','').replaceAll('btrim(','trim(')
          .replace('=$1::uuid','=?').replace('::text=$2','=?');
        if(q.includes('ANY($2::uuid[])')){
          query=query.replace('=ANY($2::uuid[])',' IN ('+params[1].map(()=>'?').join(',')+')');
          params=params.flat();
        }
        const rows=sql.prepare(query).all(...params);
        if(q.includes('public.chantiers'))for(const row of rows)row.company_ids=JSON.parse(row.company_ids);
        for(const row of rows)for(const k of [...flags,'email_available','push_available'])
          if(row[k]===1||row[k]===0)row[k]=!!row[k];
        return {rows};
      },
      release(discard){releases.push(discard);},
    };
  }};
  return {sql,pool,releases,add,member,live};
}

async function setup(t,assigned=label.toUpperCase(),compact=false) {
  const x=await fixture(t,async({inventory,opts})=>{
    inventory.sheets.companies.push({id:company,name:label,organization_id:org});
    inventory.sheets.site.company_ids=[company];
    inventory.sheets.expected.companies=1;
    opts.pilot.admissions[0].companyId=company;
    const conn=await opts.pool.connect();
    (await conn.query('select * from public.organization_memberships')).rows[0].company_id=company;
    conn.release();
  },{compact});
  const sql=x.sql,src=source(t);
  sql.exec(readFileSync(new URL('./plan-reminders-v3.sql',import.meta.url),'utf8'));
  const operation=randomUUID();
  const added=await x.cmd.createReserve(req,{...create,operation,
    fields:{...create.fields,...(Array.isArray(assigned)?{companies:assigned}:{company:assigned}),deadline:'2020-01-01'}});
  assert.equal(added.refresh,'published');
  const resolved=[],expected={members:1,companies:1,preferences:1};
  const expires=Date.now()+60000;
  const options={db:x.opts.db,pool:src.pool,pilot:{...x.opts.pilot,noticeImport:true},
    companyKey:({kind,value})=>opaque(kind+value),
    verifyNoticeImport:async attempt=>({attempt,expires,complete:true,optoutsVerified:true,legacyFenced:true,...expected}),
    resolveTarget:async request=>{
      resolved.push(request);
      return {request,allowed:true,expires,target:opaque(request.channel+request.actor)};
    }};
  const inspect=channel=>sql.prepare('SELECT * FROM bt_notice_current WHERE channel=? AND actor=?').get(channel,actor);
  const preview=channel=>createPlanNotifier({...x.opts,pilot:{...x.opts.pilot,notices:'preview'},
    companyKey:options.companyKey,verifyNoticeFence:async attempt=>
      ({attempt,complete:true,suppressed:false,legacyFenced:true,expires})})
    .process({token},{reserve:create.reserve,channel});
  const refresh=(revision,override={})=>createNoticeImporter({...options,...override}).refresh(revision);
  return {sql,src,options,inspect,preview,refresh,resolved,expected,x,operation};
}

test('operator import uses the active membership, masked directory and explicit channel preferences',async t=>{
  const {sql,src,options,refresh,inspect,resolved,preview}=await setup(t);
  assert.throws(()=>createNoticeImporter({...options,pilot:{...options.pilot,noticeImport:false}}));
  assert.deepEqual(await refresh(1),{companies:1,policies:2,suppressed:0});
  assert.deepEqual(src.releases,[false]);
  assert.equal(resolved.length,2);
  assert.equal(await preview('email'),'eligible');
  const email=inspect('email'),push=inspect('push');
  assert.equal(email.policyRevision,1);assert.equal(email.role_version,5);
  assert.equal(JSON.parse(email.preferences).push_enabled,undefined);
  assert.equal(JSON.parse(push.preferences).quiet_hours_timezone,'Europe/Paris');
  assert.equal(JSON.parse(push.preferences).email_enabled,undefined);
  const records=JSON.stringify([email,push,resolved]);
  for(const raw of [company,label,'@','never-copy-a-push-token','subscription'])assert.ok(!records.includes(raw));
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_claims').get().n,0);
});

test('email opt-outs are global, normalized and applied before resolving an address, push stays independent',async t=>{
  const {src,refresh,inspect,resolved,preview}=await setup(t);
  src.add('email_optouts',' test@EXAMPLE.invalid ');
  assert.equal((await refresh(1)).suppressed,1);
  assert.deepEqual(resolved.map(x=>x.channel),['push']);
  assert.equal(inspect('email').target,null);
  assert.equal(inspect('email').opted_out,1);
  assert.equal(await preview('email'),'skipped');
  src.sql.exec("DELETE FROM email_optouts; UPDATE notification_preferences SET email_enabled=0");
  assert.equal((await refresh(2)).suppressed,1);
  src.sql.exec("UPDATE notification_preferences SET email_enabled=1,reserve_overdue_email=0,push_enabled=0");
  assert.equal((await refresh(3)).suppressed,1);
  assert.equal(inspect('push').target,null);
  assert.equal(await preview('email'),'skipped');
});

test('only enabled mobile tokens or in-scope browser subscriptions qualify push',async t=>{
  const {src,refresh,inspect,preview}=await setup(t);
  src.sql.exec('UPDATE push_tokens SET enabled=0');
  src.add('web_push_subscriptions',actor,randomUUID(),'wrong-tenant');
  assert.equal((await refresh(1)).suppressed,1);
  assert.equal(inspect('push').target,null);
  src.add('web_push_subscriptions',actor,org,'must-stay-at-source');
  src.sql.exec('UPDATE notification_preferences SET quiet_hours_enabled=0');
  assert.equal((await refresh(2)).suppressed,0);
  assert.equal(await preview('push'),'eligible');
  assert.doesNotMatch(JSON.stringify(inspect('push')),/must-stay-at-source/);
});

test('role changes, inactive memberships or missing preferences replace past grants with tombstones',async t=>{
  const {src,refresh,expected,inspect,preview}=await setup(t);
  await refresh(1);
  src.sql.exec('UPDATE organization_memberships SET role_version=6');
  assert.equal((await refresh(2)).suppressed,2);
  src.sql.exec('UPDATE organization_memberships SET role_version=5; DELETE FROM notification_preferences');
  expected.preferences=0;
  assert.equal((await refresh(3)).suppressed,2);
  src.sql.exec("UPDATE organization_memberships SET status='inactive'");
  expected.members=0;
  assert.equal((await refresh(4)).suppressed,2);
  assert.equal(inspect('email').policyRevision,4);
  assert.equal(await preview('email'),'skipped');
});

test('revoke works during a source outage and a stale refresh cannot restore consent',async t=>{
  const {options,refresh,inspect,preview}=await setup(t);
  const importer=createNoticeImporter({db:options.db,pilot:options.pilot});
  await refresh(1);
  assert.equal((await importer.revoke(actor,'email',3)).suppressed,1);
  assert.equal(await preview('email'),'skipped');
  assert.equal(inspect('push').policyRevision,1);
  await rejected(refresh(2));await rejected(refresh(3));
  assert.equal(inspect('push').directoryRevision,1);
  assert.equal((await importer.revoke(actor,'both',4)).suppressed,2);
  await rejected(importer.revoke(actor,'both',4));
  await rejected(importer.revoke(actor,'sms',5));
  await rejected(importer.revoke(randomUUID(),'both',5));
  assert.equal(inspect('push').target,null);
  await refresh(5);
  assert.equal(await preview('email'),'eligible');
});

test('incomplete snapshots, expired fences and bad vault responses never append a partial grant',async t=>{
  const {options,src,refresh,inspect}=await setup(t);
  await refresh(1);
  for(const patch of [{attempt:{}},{legacyFenced:false},{optoutsVerified:false},{expires:1},{complete:false},
    {companies:2},{members:2},{preferences:0}])await rejected(refresh(2,
    {verifyNoticeImport:async a=>({...await options.verifyNoticeImport(a),...patch})}));
  for(const patch of [{request:{}},{expires:1},{target:'raw@address.invalid'},{allowed:null}])
    await rejected(refresh(2,{resolveTarget:async a=>({...await options.resolveTarget(a),...patch})}));
  await rejected(refresh(2,{companyKey:()=>label}));
  src.sql.exec("UPDATE notification_preferences SET quiet_hours_timezone='not-real'");
  await rejected(refresh(2));
  src.sql.exec('DELETE FROM chantiers');
  await rejected(refresh(2));
  assert.equal(src.releases.at(-1),true);
  assert.equal(inspect('email').directoryRevision,1);
});

test('a late write failure rolls back the full directory and policy batch',async t=>{
  const {sql,refresh,inspect}=await setup(t);
  await refresh(1);
  sql.exec("CREATE TRIGGER refusal BEFORE INSERT ON bt_notice_policies WHEN NEW.channel='push' BEGIN SELECT RAISE(ABORT,'raw failure'); END");
  await rejected(refresh(2));
  assert.equal(inspect('email').policyRevision,1);
  assert.equal(inspect('email').directoryRevision,1);
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_policies').get().n,2);
});

test('a directory update with ambiguous company names cannot redirect notifications',async t=>{
  const {src,refresh,expected,preview}=await setup(t);
  await refresh(1);
  src.add('companies','company-two',label.toUpperCase(),org);
  expected.companies++;
  await refresh(2);
  assert.equal(await preview('email'),'skipped');
});

test('multiple policy chunks commit together and a removed admission cannot reuse a former directory',async t=>{
  const {src,options,sql,refresh,expected}=await setup(t);
  const added=[];
  for(let i=0;i<165;i++){
    const actor=randomUUID();
    added.push(actor);src.member(actor);
    options.pilot.admissions.push({actor,roleVersion:5,companyId:company});
  }
  expected.members+=added.length;expected.preferences+=added.length;
  const bulk=await refresh(1);
  assert.equal(bulk.policies,332);
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_policies').get().n,332);
  options.pilot.admissions.pop();expected.members--;expected.preferences--;
  await refresh(2);
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_current WHERE policyRevision>=directoryRevision AND actor=?')
    .get(added.at(-1)).n,0);
});

test('a concurrent revocation wins against a pending provider lookup and blocked destinations are discarded',async t=>{
  const {options,inspect,refresh}=await setup(t);
  const {revoke}=createNoticeImporter(options);
  await refresh(1);
  let interrupted=false;
  await rejected(refresh(2,{resolveTarget:async request=>{
    if(!interrupted){interrupted=true;await revoke(actor,'email',3);}
    return options.resolveTarget(request);
  }}));
  assert.ok(interrupted);
  assert.equal(inspect('email').policyRevision,3);
  assert.equal(inspect('email').target,null);
  assert.equal(inspect('push').policyRevision,1);
  const result=await refresh(4,{resolveTarget:async request=>({...await options.resolveTarget(request),allowed:false})});
  assert.equal(result.suppressed,2);
  assert.equal(inspect('email').target,null);
  assert.equal(inspect('push').target,null);
});

async function background(t,{role='sous_traitant',assigned=label,useReader=false,shared=false,compact=false}={}) {
  const base=await setup(t,assigned,compact);
  const {src,options,expected}=base;
  const recipient=useReader?actor:randomUUID();
  if(!useReader){src.member(recipient);expected.members++;expected.preferences++;}
  src.sql.prepare('UPDATE profiles SET role=? WHERE id=?').run(role,recipient);
  src.sql.prepare('UPDATE organization_memberships SET role=? WHERE user_id=?').run(role,recipient);
  src.sql.exec('UPDATE notification_preferences SET quiet_hours_enabled=0');
  if(shared)options.resolveTarget=async request=>({request,allowed:true,expires:Date.now()+60000,target:opaque('shared')});
  const pin={actor:recipient,role,companyId:company,roleVersion:5};
  options.pilot.privateNotices='active';
  options.pilot.noticeRecipients=[pin];
  const sent=[],checks=[];
  const opts={...options,
    async verifyNoticeFence(attempt){return {attempt,expires:Date.now()+30000,suppressed:false,legacyFenced:true,complete:true};},
    async verifyPrivateRecipient(attempt){
      checks.push(attempt);
      return {attempt,expires:Date.now()+30000,accountCurrent:true,siteAuthorized:true,assignmentVerified:true,
        destinationCurrent:true,consentCurrent:true,writersFenced:true,deliveryExclusive:true};
    },
    async deliverPrivateNotice(notice,lease){
      assert.equal(lease,checks.at(-1));assert.equal(lease.actor,notice.actor);
      sent.push(notice);return {claim:notice.claim,outcome:'accepted'};
    }};
  const run=(patch={},request={})=>createPrivateNotifier({...opts,...patch}).process(recipient,
    {reserve:create.reserve,channel:'email',...request});
  return {...base,recipient,pin,sent,checks,opts,run};
}

test('assigned subcontractor receives a synthetic private reminder without a session, grant or list',async t=>{
  const {sql,src,refresh,recipient,checks,sent,run,x,opts,operation}=await background(t);
  const scopes=()=>['bt_grants','bt_sync_pages','bt_review'].map(k=>
    sql.prepare('SELECT count(*) n FROM '+k+' WHERE actor=?').get(recipient).n);
  assert.deepEqual(scopes(),[0,0,0]);
  x.flags.live=false;
  await refresh(1);
  assert.equal(await run({pilot:{...opts.pilot,privateNotices:'preview'},deliverPrivateNotice:null}),'eligible');
  assert.equal(sent.length,0);
  assert.equal(await run(),'accepted');
  assert.equal(src.live.queries,3);
  assert.notEqual(checks[1].nonce,checks[2].nonce);
  assert.equal(await run(),'duplicate');
  assert.equal(await run({},{operation,channel:'push'}),'accepted');
  assert.equal(sent.length,2);
  assert.equal(sql.prepare("SELECT count(*) n FROM bt_notice_claims WHERE mode='private'").get().n,2);
  assert.deepEqual(scopes(),[0,0,0]);
  assert.doesNotMatch(JSON.stringify(sent),/Test company|@|subscription|title|photos|token|Bearer|Reader/);
  assert.deepEqual((await createPrivateNotifier(opts).daily(recipient,'email')).counts,{duplicate:1});
});

test('unsupported roles, unregistered actors and inactive dispatch configurations are rejected',async t=>{
  const {opts,recipient,pin,refresh,sent}=await background(t);
  for(const role of ['magasinier','observateur','super_admin','unknown']) {
    const pilot={...opts.pilot,noticeRecipients:[{...pin,role}]};
    assert.throws(()=>createPrivateNotifier({...opts,pilot}));
    assert.throws(()=>createNoticeImporter({...opts,pilot}));
  }
  for(const patch of [{privateNotices:undefined},{noticeRecipients:[]},{noticeRecipients:[{...pin,companyId:null}]}])
    assert.throws(()=>createPrivateNotifier({...opts,pilot:{...opts.pilot,...patch}}));
  assert.throws(()=>createPrivateNotifier({...opts,verifyPrivateRecipient:null}));
  assert.throws(()=>createPrivateNotifier({...opts,deliverPrivateNotice:null,deliverNotice:()=>assert.fail()}));
  await refresh(1);
  const service=createPrivateNotifier(opts);
  await assert.rejects(service.process(actor,{reserve:create.reserve,channel:'email'}),/NOTICE_PRIVATE/);
  await assert.rejects(service.process(recipient,{reserve:create.reserve,actor,channel:'email'}),/NOTICE_PRIVATE/);
  assert.equal(sent.length,0);
});

test('notification assignments follow SQL BTRIM, never Unicode whitespace or generic IDs',async t=>{
  const {refresh,sql,recipient,src,pin,sent}=await background(t);
  await refresh(1);
  const prefs=JSON.parse(sql.prepare("select preferences from bt_notice_current where actor=? and channel='email'").get(recipient).preferences);
  const resolve=reserve=>checkNoticeRecipient(src.pool,{org,site},pin,'email',prefs,reserve,prefs.private_company);
  await resolve({company:' '+label+' '});
  await resolve({companies:[company]});
  await resolve({companies:[label]});
  for(const name of ['\t'+label,label+'\n','\u00a0'+label,company,label.toUpperCase()]){
    await assert.rejects(resolve({company:name}),/NOTICE_IMPORT/);
  }
  assert.equal(sent.length,0);
});

test('no fuzzy subcontractor assignment and no provider submission on stale or incomplete approval',async t=>{
  for(const assigned of ['Other company',label.toUpperCase()]){
    const {refresh,run,sent}=await background(t,{assigned});
    await refresh(1);
    if(assigned==='Other company')assert.equal(await run(),'skipped');
    else await assert.rejects(run(),/NOTICE_PRIVATE/);
    assert.deepEqual(sent,[]);
  }
  const {refresh,run,sent,opts,sql}=await background(t);
  await refresh(1);
  for(const field of ['assignmentVerified','siteAuthorized','accountCurrent','consentCurrent',
    'writersFenced','deliveryExclusive','destinationCurrent','attempt','expires']){
    await assert.rejects(run({verifyPrivateRecipient:async a=>({...await opts.verifyPrivateRecipient(a),[field]:false})}),
      /NOTICE_PRIVATE/);
  }
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_claims').get().n,0);
  assert.deepEqual(sent,[]);
});

test('a stale profile cannot authorize notifications after a primary organization switch',async t=>{
  const {refresh,run,opts,src,recipient,sent,expected}=await background(t);
  const other=randomUUID();
  src.add('organization_memberships',recipient,other,'other','active','conducteur','1',0,11);
  assert.equal((await refresh(1)).suppressed,0);
  let pass=0;
  assert.equal(await run({verifyPrivateRecipient:async a=>{
    if(++pass===2)src.sql.prepare('UPDATE organization_memberships SET is_primary=organization_id=? WHERE user_id=?')
      .run(other,recipient);
    return opts.verifyPrivateRecipient(a);
  }}),'revoked');
  expected.members--;expected.preferences--;
  assert.equal((await refresh(2)).suppressed,2);
  // Two equally recent secondary memberships are also ambiguous.
  src.sql.prepare('UPDATE organization_memberships SET is_primary=0,updated_at=10 WHERE user_id=?').run(recipient);
  assert.equal((await refresh(3)).suppressed,2);
  assert.deepEqual(sent,[]);
});

test('a late opt-out, ban, membership or directory change prevents the private dispatch',async t=>{
  for(const issue of ['optout','role','account','company','preference','withdraw','inactive','generation','site']) {
    const {refresh,run,sent,opts,src,recipient,x}=await background(t);
    await refresh(1);
    let pass=0;
    const value=await run({verifyPrivateRecipient:async a=>{
      const proof=await opts.verifyPrivateRecipient(a);
      if(++pass===2){
        if(issue==='optout')src.add('email_optouts','TEST@example.invalid');
        if(issue==='role')src.sql.exec('UPDATE organization_memberships SET role_version=6');
        if(issue==='account')src.live.enabled=false;
        if(issue==='site')src.sql.prepare('UPDATE chantiers SET company_ids=?').run(JSON.stringify(['different']));
        if(issue==='company')src.sql.exec("UPDATE companies SET name='another'");
        if(issue==='preference')src.sql.exec('UPDATE notification_preferences SET reserve_overdue_email=0');
        if(issue==='inactive')src.sql.exec("UPDATE organization_memberships SET status='inactive'");
        if(issue==='withdraw')await createNoticeImporter(opts).revoke(recipient,'email',2);
        if(issue==='generation')await x.service.rebuild();
      }
      return proof;
    }});
    assert.equal(value,'revoked',issue);
    assert.equal(sent.length,0);
  }
});

test('private and authenticated routes share durable actor and destination deduplication',async t=>{
  for(const sameActor of [true,false]){
    const {refresh,opts,run,x,sent}=await background(t,{useReader:sameActor,
      role:sameActor?'conducteur':'sous_traitant',shared:true});
    await refresh(1);
    const normal=createPlanNotifier({...x.opts,pilot:{...x.opts.pilot,notices:'active'},companyKey:opts.companyKey,
      verifyNoticeFence:opts.verifyNoticeFence,deliverNotice:async n=>{sent.push(n);return {claim:n.claim,outcome:'accepted'};}});
    const result=await Promise.all([run(),normal.process({token},{reserve:create.reserve,channel:'email'})]);
    assert.deepEqual(result.sort(),['accepted','duplicate']);
    assert.equal(sent.length,1);
  }
});

test('exact array assignment by id is accepted, other company ids and private self-push are suppressed',async t=>{
  for(const [assigned,expected] of [[[company],'accepted'],[['different'],'skipped']]){
    const {refresh,run}=await background(t,{assigned});
    await refresh(1);
    assert.equal(await run(),expected);
  }
  const {refresh,run,operation}=await background(t,{role:'conducteur',useReader:true});
  await refresh(1);
  assert.equal(await run({},{operation,channel:'push'}),'skipped');
});

test('a blocked shared email stays blocked across actors, a fresh operator import and both dispatch modes',async t=>{
  const {options,opts,sql,refresh,run,preview,sent,checks}=await background(t,{shared:true});
  await refresh(1);
  assert.equal(await preview('email'),'eligible');
  await suppressNoticeDestination(options.db,'email',opaque('shared'));
  await refresh(2);
  assert.equal(await preview('email'),'skipped');
  assert.equal(await run(),'skipped');
  assert.equal(checks.length,0);
  assert.equal(sent.length,0);
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_claims').get().n,0);
  assert.equal(await run(opts,{channel:'push'}),'accepted');
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_handoffs').get().n,1);
});

test('a private recipient revoked at the provider boundary never reaches the transport',async t=>{
  const {opts,refresh,run,recipient,sql,sent}=await background(t);
  await refresh(1);
  const original=opts.db.prepare;
  let revoked=false;
  opts.db.prepare=q=>{
    if(!revoked&&q.startsWith('INSERT INTO bt_notice_handoffs')){
      sql.prepare(`INSERT INTO bt_notice_policies(org,site,baseline,actor,channel,revision,role_version,target,preferences,opted_out,expires)
        SELECT org,site,baseline,actor,channel,revision+1,role_version,null,'{}',1,expires
        FROM bt_notice_policies WHERE actor=? AND channel='email'`).run(recipient);
      revoked=true;
    }
    return original(q);
  };
  assert.equal(await run(),'revoked');
  assert.ok(revoked);
  assert.deepEqual(sent,[]);
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_handoffs').get().n,0);
});

// No HTTP server or real delivery. Exercise the private scheduled and queue
// handlers with local D1, the isolated account double, and a service binding.
async function jobFixture(t,{mode='active',reply,compact=false}={}) {
  const x=await background(t,{compact});
  const jobs=[],calls=[];
  const pilot={...x.opts.pilot,privateNotices:mode,noticeJobs:mode,noticeRelay:'d1',noticeQueueName:'synthetic'};
  const options={...x.opts,pilot,
    noticeQueue:{async send(body){jobs.push(structuredClone(body));},
      async sendBatch(messages){assert.ok(messages.length<=100);jobs.push(...messages.map(m=>structuredClone(m.body)));}},
    noticeRelay:{authorize:x.opts.verifyPrivateRecipient,async fetch(req){
      const body=await req.json();
      calls.push({body,method:req.method,url:req.url,redirect:req.redirect,key:req.headers.get('idempotency-key')});
      return reply?reply(body):Response.json({claim:body.claim,outcome:'accepted'});
    }}};
  const worker=createPrivateNoticeJobs(options);
  const schedule=(cron='* * * * *')=>worker.scheduled({cron,scheduledTime:Date.now()});
  const consume=(body,handler=worker)=>handler.queue({queue:'synthetic',messages:[{body}]});
  await x.refresh(1);
  return {...x,jobs,calls,pilot,options,worker,schedule,consume};
}
const dailyCron='0 7 * * *';

test('private scheduled jobs require explicit mode, preview cannot cross the delivery boundary',async t=>{
  const {options,worker,schedule,jobs,consume,calls,sql,pilot}=await jobFixture(t,{mode:'preview'});
  assert.deepEqual(Object.keys(worker),['scheduled','queue']);
  for(const change of [{noticeJobs:undefined},{noticeJobs:'active'},{privateNotices:'active'},{noticeImport:false}])
    assert.throws(()=>createPrivateNoticeJobs({...options,pilot:{...pilot,...change}}));
  const active={...options,pilot:{...pilot,privateNotices:'active',noticeJobs:'active'}};
  assert.throws(()=>createPrivateNoticeJobs({...active,noticeRelay:null}));
  assert.deepEqual(await schedule(),{enqueued:2});
  assert.deepEqual(await schedule(dailyCron),{enqueued:2});
  assert.equal(jobs.length,4);
  for(const job of jobs)assert.deepEqual(await consume(job),{eligible:1});
  await assert.rejects(consume(jobs[0],createPrivateNoticeJobs(active)),/^Error: NOTICE_JOB$/);
  assert.equal(calls.length,0);
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_claims').get().n,0);
});

test('recent sealed events and the daily scan submit one private lease per channel even on duplicate cron ticks',async t=>{
  const {jobs,schedule,consume,operation,calls,checks,recipient,sql,sent}=await jobFixture(t);
  for(let i=0;i<2;i++){
    await schedule();await schedule(dailyCron);
  }
  assert.equal(jobs.length,8);
  assert.equal(jobs[0].operation,operation);
  assert.ok(!JSON.stringify(jobs).includes(recipient));
  assert.doesNotMatch(JSON.stringify(jobs),/Test company|@|subscription|title|photos|token|Bearer|Reader/);
  const all=await Promise.all(jobs.map(job=>consume(job)));
  assert.equal(all.filter(x=>x.accepted===1).length,4);
  assert.equal(all.filter(x=>x.duplicate===1).length,4);
  assert.equal(sent.length,0);
  assert.equal(calls.length,4);
  const claims=sql.prepare('SELECT id,channel,kind FROM bt_notice_claims').all();
  assert.deepEqual(claims.map(x=>x.channel+':'+x.kind).sort(),
    ['email:created','email:overdue','push:created','push:overdue']);
  for(const {body,method,url,redirect,key} of calls){
    assert.equal(method,'POST');assert.equal(url,'https://notice.internal/v3/submit');assert.equal(redirect,'manual');
    assert.deepEqual(Object.keys(body).sort(),['claim','expires','nonce']);
    assert.equal(key,body.claim);
    assert.ok(claims.some(c=>c.id===key));assert.ok(checks.some(x=>x.nonce===body.nonce));
  }
  assert.equal(new Set(calls.map(c=>c.key)).size,4);
});

test('private jobs reject the wrong queue, unexpected fields, wrong scope, stale or oversized batches',async t=>{
  const {worker,jobs,schedule,consume,calls}=await jobFixture(t);
  await assert.rejects(schedule('0 8 * * *'));
  await assert.rejects(worker.scheduled({cron:dailyCron,scheduledTime:Date.now()-400000}));
  await schedule();
  const body=jobs[0];
  await assert.rejects(worker.queue({queue:'another',messages:[{body}]}));
  await assert.rejects(worker.queue({queue:'synthetic',messages:[{body},{body}]}));
  for(const patch of [{actor},{route:'a'.repeat(64)},{operation:'bogus'},{date:'9999-12-30'},{kind:'refresh'}])
    await assert.rejects(consume({...body,...patch}),/^Error: NOTICE_JOB$/);
  for(const patch of [{operation:randomUUID()},{date:'2000-01-01'}])
    assert.deepEqual(await consume({...body,...patch}),{expired:1});
  assert.equal(calls.length,0);
});

test('an event or first daily page crossing midnight cannot consume the next UTC slot',async t=>{
  const {jobs,schedule,options,consume,calls,sql}=await jobFixture(t);
  await schedule();
  await schedule(dailyCron);
  const clock=Date.now;
  const now=t.mock.method(Date,'now',clock);
  const worker=createPrivateNoticeJobs({...options,db:{withSession(mode){
    now.mock.mockImplementation(clock);
    return options.db.withSession(mode);
  }}});
  const yesterday=clock()-86400000;
  for(const job of [jobs[0],jobs[2]]){
    const previous={...job,date:new Date(yesterday).toISOString().slice(0,10)};
    now.mock.mockImplementation(()=>yesterday);
    await assert.rejects(consume(previous,worker),/^Error: NOTICE_JOB$/);
    assert.deepEqual(await consume(previous,worker),{expired:1});
  }
  assert.equal(calls.length,0);
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_claims').get().n,0);
  assert.deepEqual(await consume(jobs[2]),{accepted:1});
});

test('private relay ambiguity consumes the claim and malformed receipts never become acceptance',async t=>{
  for(const reply of [
    ()=>{throw Error('sensitive provider error');},
    ()=>new Response('X'.repeat(257),{headers:{'content-type':'application/json'}}),
    ()=>Response.json({claim:randomUUID(),outcome:'accepted'}),
    ({claim})=>Response.json({claim,outcome:'accepted'},{status:503}),
    ({claim})=>Response.json({claim,outcome:'accepted',providerId:'unexpected'}),
  ]){
    const {jobs,schedule,consume,calls}=await jobFixture(t,{reply});
    await schedule();
    assert.deepEqual(await consume(jobs[0]),{uncertain:1});
    assert.deepEqual(await consume(jobs[0]),{duplicate:1});
    assert.equal(calls.length,1);
  }
});

test('duplicate fields cannot turn an ambiguous relay receipt into an accepted delivery',async t=>{
  for(const wire of [
    claim=>'{"claim":"'+claim+'","outcome":"declined","outcome":"accepted"}',
    claim=>'{"claim":"'+randomUUID()+'","claim":"'+claim+'","outcome":"accepted"}',
    claim=>'{"claim":"'+claim+'","outcome":"declined","outco\\u006de":"accepted"}',
  ]){
    const reply=({claim})=>new Response(wire(claim),{headers:{'content-type':'application/json'}});
    const {jobs,schedule,consume,calls,sql}=await jobFixture(t,{reply});
    await schedule();
    assert.deepEqual(await consume(jobs[0]),{uncertain:1});
    assert.deepEqual(await consume(jobs[0]),{duplicate:1});
    assert.equal(calls.length,1);
    assert.equal(sql.prepare('SELECT outcome FROM bt_notice_results').get().outcome,'uncertain');
  }
});

test('withdrawals keep working without a source or provider and protect already queued work',async t=>{
  const {pilot,options,recipient,jobs,schedule,consume,calls,sql}=await jobFixture(t);
  const withdraw=createPrivateNoticeRevocations({db:options.db,pilot:{...pilot,noticeJobs:undefined}});
  await schedule();
  const {target}=sql.prepare("SELECT target FROM bt_notice_current WHERE actor=? AND channel='email'").get(recipient);
  await assert.rejects(withdraw({kind:'destination',channel:'email',target,actor}));
  await withdraw({kind:'destination',channel:'email',target});
  await withdraw({kind:'membership',channel:'push',actor:recipient,revision:2});
  for(const job of jobs)assert.deepEqual(await consume(job),{skipped:1});
  assert.equal(calls.length,0);
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_claims').get().n,0);
});

test('daily pages continue over the private queue and reevaluate the current D1 generation',async t=>{
  const {jobs,schedule,consume,calls,x}=await jobFixture(t);
  for(const reserve of ['pin-2','pin-3']){
    const result=await x.cmd.createReserve(req,{...create,operation:randomUUID(),reserve,
      fields:{...create.fields,company:label,deadline:'2020-01-01'}});
    assert.equal(result.refresh,'published');
  }
  await schedule(dailyCron);
  assert.deepEqual(await consume(jobs[0]),{accepted:2});
  assert.equal(jobs.length,3);
  assert.deepEqual(Object.keys(jobs[2].cursor).sort(),['after','gen']);
  assert.deepEqual(await consume(jobs[2]),{accepted:1});
  assert.equal(jobs.length,3);
  assert.equal(calls.length,3);
});

test('withdrawal redelivery confirms the exact primary tombstones and rejects stale revisions',async t=>{
  const {pilot,options,recipient,refresh}=await jobFixture(t);
  const withdraw=createPrivateNoticeRevocations({db:options.db,pilot});
  const event={kind:'membership',channel:'both',actor:recipient,revision:2};
  for(let i=0;i<2;i++)assert.deepEqual(await withdraw(event),{blocked:true});
  await refresh(3);
  await assert.rejects(withdraw(event),/^Error: NOTICE_JOB$/);
});

test('a provider timeout after handoff is never resent through the private queue',async t=>{
  const {jobs,schedule,consume,calls}=await jobFixture(t,{reply:()=>new Promise(()=>{})});
  await schedule();
  assert.deepEqual(await consume(jobs[0]),{uncertain:1});
  assert.deepEqual(await consume(jobs[0]),{duplicate:1});
  assert.equal(calls.length,1);
});

// Full private queue -> D1 relay -> synthetic provider. Never use a real
// network, vault, account or return a destination to the queue worker.
const relayRequest=(message,patch={})=>new Request('https://notice.internal/v3/submit',{
  method:'POST',headers:{'content-type':'application/json','idempotency-key':message.claim},
  body:JSON.stringify(message),...patch,
});
async function relayFixture(t,{approve,submit,forward,wrap}={}){
  const x=await jobFixture(t);
  const {options,sql,pilot}=x;
  sql.exec(readFileSync(new URL('./plan-notice-relay-v3.sql',import.meta.url),'utf8'));
  const verified=[],submitted=[],posted=[];
  const provider={
    async authorize(attempt,claim){
      verified.push({attempt,claim});
      const proof={...await x.opts.verifyPrivateRecipient(attempt),claim,legacyFenced:true,leaseHeld:!!claim};
      return approve?approve(proof):proof;
    },
    async submit(message,{idempotencyKey,signal}){
      submitted.push({message,idempotencyKey,signal});
      return submit?submit(message):{claim:message.claim,outcome:'accepted'};
    }};
  const relay=createD1NoticeRelay({db:wrap?wrap(options.db,sql):options.db,pilot,noticeProvider:provider});
  const worker=createPrivateNoticeJobs({...options,verifyPrivateRecipient:undefined,noticeRelay:{
    authorize:relay.authorize,
    async fetch(request){
      const body=await request.clone().json();
      posted.push(body);
      return forward?forward({request,body,relay,sql,verified,db:options.db}):relay.fetch(request);
    },
  }});
  await worker.scheduled({cron:'* * * * *',scheduledTime:Date.now()});
  return {...x,relay,verified,submitted,posted,provider,worker,
    consume:(index=0)=>x.consume(x.jobs[index],worker)};
}

test('cutover preserves prior accepted and unresolved slots across account or destination changes',async t=>{
  const x=await relayFixture(t);
  const {options,relay,jobs,pilot,recipient,operation,submitted,sql}=x;
  const {org,site,baseline}=pilot;
  const date=jobs[0].date;
  const slots=[
    // Same recipient, new destination.
    {reserve:create.reserve,channel:'email',slot:'day/'+date,actor:recipient,target:opaque('previous'),outcome:'accepted'},
    // A different actor now uses the original destination.
    {reserve:create.reserve,channel:'push',slot:'event/'+operation,actor:randomUUID(),
      target:opaque('push'+recipient),outcome:'uncertain'},
    // No reliable mapping for old email events, so hold the whole slot.
    {reserve:create.reserve,channel:'email',slot:'event/*',actor:null,target:null,outcome:'uncertain'},
  ];
  const history={org,site,baseline,day:date,expected:3,complete:true,drained:true,slots};
  const worker=createPrivateNoticeJobs({...options,noticeRelay:relay,legacyNoticeHistory:history});
  slots.length=0;
  await worker.scheduled({cron:dailyCron,scheduledTime:Date.now()});
  const consume=job=>worker.queue({queue:'synthetic',messages:[{body:job}]});
  assert.deepEqual(await Promise.all(jobs.map(consume)),[{skipped:1},{skipped:1},{skipped:1},{accepted:1}]);
  assert.deepEqual(await consume(jobs[3]),{duplicate:1});
  assert.equal(submitted.length,1);
  assert.deepEqual(sql.prepare('SELECT channel,slot FROM bt_notice_claims').all().map(row=>({...row})),
    [{channel:'push',slot:'day/'+date}]);
});

test('a cutover history cannot authorize delivery, cross scopes or silently drop an unknown row',async t=>{
  const {options,relay,pilot,jobs,submitted,sql}=await relayFixture(t);
  const {org,site,baseline}=pilot;
  const history={org,site,baseline,day:jobs[0].date,expected:0,complete:true,drained:true,slots:[]};
  const build=(legacyNoticeHistory,patch)=>createPrivateNoticeJobs({...options,noticeRelay:relay,legacyNoticeHistory,...patch});
  const row={reserve:create.reserve,channel:'email',slot:'event/*',actor:null,target:null,outcome:'uncertain'};
  for(const patch of [{site:'different'},{baseline:randomUUID()},{org:randomUUID()},{day:'2000-01-01'},
    {drained:false},{complete:false},{expected:1},{expected:2,slots:[row,row]},
    ...[{target:'contact'},{channel:'sms'},{slot:'event/no-id'},{outcome:'unknown'},{raw:true}]
      .map(change=>({expected:1,slots:[{...row,...change}]}))])
    assert.throws(()=>build({...history,...patch}),/NOTICE_HISTORY/);
  const worker=build(history,{verifyNoticeFence:async attempt=>({...await options.verifyNoticeFence(attempt),legacyFenced:false})});
  await assert.rejects(worker.queue({queue:'synthetic',messages:[{body:jobs[0]}]}),/^Error: NOTICE_JOB$/);
  assert.equal(submitted.length,0);
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_claims').get().n,0);
});

test('the D1 relay accepts only explicitly enabled, private jobs with both provider operations',async t=>{
  const {options,pilot,provider}=await relayFixture(t);
  for(const delta of [{noticeRelay:undefined},{noticeRelay:'external'},{noticeJobs:'preview'},{privateNotices:'preview'}])
    assert.throws(()=>createD1NoticeRelay({...options,pilot:{...pilot,...delta},noticeProvider:provider}));
  for(const bad of [{submit:provider.submit},{authorize:provider.authorize},null])
    assert.throws(()=>createD1NoticeRelay({...options,noticeProvider:bad}));
  assert.throws(()=>createPrivateNoticeJobs({...options,noticeRelay:{fetch:async()=>null}}));
  assert.throws(()=>createPrivateNoticeJobs({...options,pilot:{...pilot,noticeRelay:undefined}}));
});

test('the relay races duplicate requests under a single claim and stores only an irreversible nonce digest',async t=>{
  const responses=[];
  const x=await relayFixture(t,{async forward({request,body,relay}){
    responses.push(...await Promise.all([request,...Array.from({length:7},()=>relayRequest(body))].map(r=>relay.fetch(r))));
    return responses.find(r=>r.status===200);
  }});
  assert.deepEqual(await x.consume(),{accepted:1});
  assert.equal(x.submitted.length,1);
  assert.equal(x.verified.length,2);
  assert.equal(responses.filter(r=>r.status===409).length,7);
  const {message,idempotencyKey}=x.submitted[0];
  assert.deepEqual(Object.keys(message).sort(),['claim','expires','nonce']);
  assert.equal(message.claim,idempotencyKey);
  assert.equal(x.verified[0].claim,null);
  assert.equal(x.verified[1].claim,message.claim);
  assert.equal(x.verified[1].attempt.nonce,message.nonce);
  for(const suffix of ['leases','uses','receipts']){
    const table='bt_notice_relay_'+suffix;
    const row=x.sql.prepare('SELECT * FROM '+table).get();
    assert.equal(row.id,message.claim);
    assert.ok(!JSON.stringify(row).includes(message.nonce));
    assert.throws(()=>x.sql.exec('UPDATE '+table+' SET id=id'));
    assert.throws(()=>x.sql.exec('DELETE FROM '+table));
    assert.throws(()=>x.sql.exec('INSERT OR REPLACE INTO '+table+' SELECT * FROM '+table));
  }
  assert.equal((await x.relay.fetch(relayRequest(message))).status,409);
  assert.deepEqual(await x.consume(),{duplicate:1});
  assert.equal(x.submitted.length,1);
});

test('the relay refuses a forged claim, wrong first nonce, mismatched TTL, malformed JSON or extra data before spending',async t=>{
  const failures=[];
  const x=await relayFixture(t,{async forward({request,body,relay,verified}){
    for(const invalid of [
      relayRequest({...body,claim:randomUUID()}),
      relayRequest({...body,nonce:verified[0].attempt.nonce}),
      relayRequest({...body,expires:body.expires-1}),
      relayRequest({...body,target:'actor'}),
      relayRequest(body,{headers:{'content-type':'application/json','idempotency-key':randomUUID()}}),
      relayRequest(body,{body:'{"nonce":"bad",'+JSON.stringify(body).slice(1)}),
      relayRequest(body,{body:' '.repeat(300)+JSON.stringify(body)}),
      new Request('https://other.invalid/v3/submit',relayRequest(body)),
    ]){
      const response=await relay.fetch(invalid);
      failures.push([response.status,response.headers.get('cache-control'),await response.text()]);
    }
    return relay.fetch(request);
  }});
  assert.deepEqual(await x.consume(),{accepted:1});
  assert.deepEqual(failures,Array.from({length:8},()=>[409,'private, no-store','']));
  assert.equal(x.submitted.length,1);
});

test('incomplete independent approval or a substituted second claim stops before the relay',async t=>{
  for(const patch of [{leaseHeld:false},{claim:randomUUID()},{legacyFenced:false}]){
    const x=await relayFixture(t,{approve:proof=>proof.claim?{...proof,...patch}:proof});
    assert.deepEqual(await x.consume(),{revoked:1});
    assert.equal(x.posted.length,0);
    assert.equal(x.submitted.length,0);
    assert.equal(x.sql.prepare('SELECT count(*) n FROM bt_notice_relay_leases').get().n,0);
  }
});

test('a late opt-out defeats the relay barrier even after the original private handoff',async t=>{
  const x=await relayFixture(t,{async forward({request,relay,db,verified}){
    const {channel,target}=verified[1].attempt;
    await suppressNoticeDestination(db,channel,target);
    return relay.fetch(request);
  }});
  assert.deepEqual(await x.consume(),{uncertain:1});
  assert.equal(x.submitted.length,0);
  assert.equal(x.sql.prepare('SELECT count(*) n FROM bt_notice_relay_uses').get().n,0);
  assert.equal((await x.relay.fetch(relayRequest(x.posted[0]))).status,409);
});

test('a lost spend acknowledgement or a late suppression after use cannot release the relay key',async t=>{
  for(const lost of [true,false]){
    const x=await relayFixture(t,{wrap(db,sql){
      return {withSession(policy){
        const session=db.withSession(policy);
        return {prepare(text){
          const statement=session.prepare(text);
          if(!text.startsWith('INSERT INTO bt_notice_relay_uses'))return statement;
          return {bind(...args){return {async run(){
            const result=await statement.bind(...args).run();
            if(lost)throw Error('ack lost');
            const {channel,target}=sql.prepare('SELECT channel,target FROM bt_notice_claims').get();
            await suppressNoticeDestination(db,channel,target);
            return result;
          }}}};
        }};
      }};
    }});
    assert.deepEqual(await x.consume(),{uncertain:1});
    assert.equal(x.submitted.length,0);
    assert.equal(x.sql.prepare('SELECT count(*) n FROM bt_notice_relay_uses').get().n,1);
    assert.equal((await x.relay.fetch(relayRequest(x.posted[0]))).status,409);
  }
});

test('an ambiguous provider result leaves the relay spent and cannot be promoted or retried',async t=>{
  for(const submit of [
    ()=>{throw Error('private provider error');},
    ({claim})=>({claim,outcome:'accepted',providerDetails:'secret'}),
    ()=>({claim:randomUUID(),outcome:'accepted'}),
  ]){
    const x=await relayFixture(t,{submit});
    assert.deepEqual(await x.consume(),{uncertain:1});
    assert.deepEqual(await x.consume(),{duplicate:1});
    const result=await x.relay.fetch(relayRequest(x.posted[0]));
    assert.equal(result.status,409);
    assert.equal(await result.text(),'');
    assert.equal(x.sql.prepare('SELECT count(*) n FROM bt_notice_relay_receipts').get().n,0);
    assert.equal(x.submitted.length,1);
  }
});

test('receipt disagreement is refused before a conclusive provider decline is recorded',async t=>{
  let blocked=false;
  const x=await relayFixture(t,{submit:({claim})=>({claim,outcome:'declined'}),async forward({request,body,relay,sql}){
    const response=await relay.fetch(request);
    assert.throws(()=>sql.prepare("INSERT INTO bt_notice_results VALUES(?,'accepted',1)").run(body.claim));
    blocked=true;
    return response;
  }});
  assert.deepEqual(await x.consume(),{declined:1});
  assert.ok(blocked);
  assert.equal(x.sql.prepare('SELECT outcome FROM bt_notice_relay_receipts').get().outcome,'declined');
});

test('a delayed abort timer cannot validate a provider receipt outside the relay deadline',async t=>{
  const clock=Date.now;
  const now=t.mock.method(Date,'now',clock);
  const x=await relayFixture(t,{submit:({claim})=>{
    const delayed=clock()+2501;
    now.mock.mockImplementation(()=>delayed);
    return {claim,outcome:'accepted'};
  }});
  const result=await x.consume();
  now.mock.mockImplementation(clock);
  assert.deepEqual(result,{uncertain:1});
  assert.deepEqual(await x.consume(),{duplicate:1});
  assert.equal(x.submitted.length,1);
  assert.deepEqual(await noticeRelayCounts(x.options.db,x.pilot),{
    leases:1,spent:1,accepted:0,declined:0,spentWithoutReceipt:1,unmatchedReceipts:0,
  });
});

test('a provider timeout leaves a consumed but unresolved relay key and an aborted callback',async t=>{
  const x=await relayFixture(t,{submit:()=>new Promise(()=>{})});
  assert.deepEqual(await x.consume(),{uncertain:1});
  assert.deepEqual(await x.consume(),{duplicate:1});
  assert.equal(x.submitted.length,1);
  assert.equal(x.submitted[0].signal.aborted,true);
  assert.equal((await x.relay.fetch(relayRequest(x.posted[0]))).status,409);
  assert.deepEqual(await noticeRelayCounts(x.options.db,x.pilot),{
    leases:1,spent:1,accepted:0,declined:0,spentWithoutReceipt:1,unmatchedReceipts:0,
  });
});

test('a lost worker response preserves the provider receipt for aggregate reconciliation only',async t=>{
  const x=await relayFixture(t,{async forward({request,relay}){
    await relay.fetch(request);
    throw Error('ack lost');
  }});
  assert.deepEqual(await x.consume(),{uncertain:1});
  assert.deepEqual(await x.consume(),{duplicate:1});
  assert.equal(x.submitted.length,1);
  assert.equal((await x.relay.fetch(relayRequest(x.posted[0]))).status,409);
  assert.deepEqual(await noticeRelayCounts(x.options.db,x.pilot),{
    leases:1,spent:1,accepted:1,declined:0,spentWithoutReceipt:0,unmatchedReceipts:1,
  });
  assert.deepEqual(await noticeRelayCounts(x.options.db,{...x.pilot,site:'different'}),{
    leases:0,spent:0,accepted:0,declined:0,spentWithoutReceipt:0,unmatchedReceipts:0,
  });
});

test('an ambiguous or expired response cannot erase the separate provider receipt or trigger a retry',async t=>{
  const clock=Date.now;
  const now=t.mock.method(Date,'now',clock);
  for(const kind of ['duplicate','expired','late']){
    const x=await relayFixture(t,{async forward({request,relay,body}){
      const response=await relay.fetch(request);
      if(kind!=='duplicate'){
        // A delayed JavaScript timer must not extend an already elapsed lease.
        const delayed=kind==='expired'?body.expires:clock()+3001;
        now.mock.mockImplementation(()=>delayed);
        return response;
      }
      const {claim}=await response.json();
      return new Response('{"claim":"'+claim+'","outcome":"declined","outcome":"accepted"}',
        {headers:{'content-type':'application/json'}});
    }});
    const result=await x.consume();
    now.mock.mockImplementation(clock);
    assert.deepEqual(result,{uncertain:1},kind);
    assert.deepEqual(await x.consume(),{duplicate:1});
    assert.equal(x.submitted.length,1);
    assert.deepEqual(await noticeRelayCounts(x.options.db,x.pilot),{
      leases:1,spent:1,accepted:1,declined:0,spentWithoutReceipt:0,unmatchedReceipts:1,
    });
  }
});

test('the D1 relay also handles daily reminders and refuses unreviewed fields before provider authorization',async t=>{
  const x=await relayFixture(t);
  await x.worker.scheduled({cron:dailyCron,scheduledTime:Date.now()});
  assert.deepEqual(await x.consume(2),{accepted:1});
  assert.equal(x.verified[0].attempt.kind,'overdue');
  const attempt=x.verified[0].attempt;
  for(const delta of [{address:'private'},{site:'another'},{companyId:'unmasked'},{kind:'other'}])
    await assert.rejects(x.relay.authorize({...attempt,...delta}),/^Error: NOTICE_RELAY$/);
  assert.equal(x.verified.length,2);
});

// Simulate an isolated cutover after the initial import. The only remaining
// source capability is the live account check. No fallback is available.
async function isolatedJobs(t,{alter,wrap}={}){
  const x=await jobFixture(t);
  const {jobs,schedule,options,sql,src}=x;
  await schedule();
  const old=jobs.splice(0);
  sql.exec(readFileSync(new URL('./plan-notice-relay-v3.sql',import.meta.url),'utf8'));
  const pilot={...options.pilot,privateNoticeSource:'d1'};
  const submitted=[],checks=[];
  const provider={
    async authorize(attempt,claim){
      checks.push({attempt,claim});
      const proof={...await x.opts.verifyPrivateRecipient(attempt),claim,legacyFenced:true,leaseHeld:!!claim,
        membershipCurrent:true,policyCutover:true};
      return alter?alter(proof,x):proof;
    },
    async submit(message){
      submitted.push(message);
      return {claim:message.claim,outcome:'accepted'};
    }};
  const relay=createD1NoticeRelay({db:options.db,pilot,noticeProvider:provider});
  const queries=[];
  const pool={async connect(){
    const conn=await src.pool.connect();
    return {...conn,async query(q,params){
      queries.push(q);
      assert.doesNotMatch(q,/public\.|auth.sessions/);
      if(q.includes('auth.users')){
        assert.match(q,/NOT pg_catalog.pg_is_in_recovery/);
        assert.match(q,/transaction_read_only/);
        assert.deepEqual(params,[x.recipient]);
      }
      return conn.query(q,params);
    }};
  }};
  const config={...options,db:wrap?wrap(options.db):options.db,pilot,pool,noticeRelay:relay};
  const worker=createPrivateNoticeJobs(config);
  const tick=cron=>worker.scheduled({cron,scheduledTime:Date.now()});
  await tick('* * * * *');
  return {...x,config,old,checks,queries,submitted,provider,tick,relay,run:job=>x.consume(job??jobs[0],worker)};
}

test('D1 private delivery uses the sealed site and consent ledger, with only auth.users on the identity pool',async t=>{
  const x=await isolatedJobs(t);
  await assert.rejects(x.run(x.old[0]),/NOTICE_JOB/);
  assert.equal(x.queries.length,0);
  await x.tick(dailyCron);
  for(const job of x.jobs)assert.deepEqual(await x.run(job),{accepted:1});
  assert.equal(x.submitted.length,4);
  assert.equal(x.src.live.queries,8);
  assert.ok(x.checks.every(c=>c.attempt.source==='d1'));
  assert.ok(x.queries.every(q=>q==='COMMIT'||q.startsWith('BEGIN')||q.includes('auth.users')));
  assert.deepEqual(await x.run(),{duplicate:1});
  assert.deepEqual(await x.consume(x.old[0]),{duplicate:1});
  assert.equal(x.calls.length,0);
  assert.equal(x.submitted.length,4);
  assert.equal(x.sql.prepare('SELECT count(*) n FROM bt_grants WHERE actor=?').get(x.recipient).n,0);
});

test('D1 source is explicit and binds the job, relay and both independent authorizations',async t=>{
  const x=await isolatedJobs(t);
  for(const privateNoticeSource of ['postgres','unknown',true,null]){
    const pilot={...x.config.pilot,privateNoticeSource};
    assert.throws(()=>createPrivateNoticeJobs({...x.config,pilot}));
    assert.throws(()=>createD1NoticeRelay({...x.config,pilot,noticeProvider:x.provider}));
  }
  for(const key of ['membershipCurrent','policyCutover']){
    for(const late of [false,true]){
      const y=await isolatedJobs(t,{alter:p=>!!p.claim===late?{...p,[key]:false}:p});
      if(late)assert.deepEqual(await y.run(),{revoked:1});
      else await assert.rejects(y.run(),/NOTICE_JOB/);
      assert.equal(y.submitted.length,0);
      assert.equal(y.sql.prepare('SELECT count(*) n FROM bt_notice_relay_leases').get().n,0);
    }
  }
  assert.deepEqual(await x.run(),{accepted:1});
  const {source:unused,...original}=x.checks[0].attempt;
  await assert.rejects(x.relay.authorize(original),/NOTICE_RELAY/);
  await assert.rejects(x.relay.authorize({...original,source:'unknown'}),/NOTICE_RELAY/);
});

test('D1-only jobs stop on a late account ban, revoked membership, opt-out or new active generation',async t=>{
  for(const race of ['account','membership','destination','generation']){
    const x=await isolatedJobs(t,{async alter(proof,x){
      if(proof.claim){
        if(race==='account')x.src.live.enabled=false;
        if(race==='membership')await createNoticeImporter(x.opts).revoke(x.recipient,'both',2);
        if(race==='destination')await suppressNoticeDestination(x.opts.db,'email',proof.attempt.target);
        if(race==='generation')await x.x.service.rebuild();
      }
      return proof;
    }});
    assert.deepEqual(await x.run(),{revoked:1},race);
    assert.equal(x.submitted.length,0);
    assert.equal(x.sql.prepare('SELECT count(*) n FROM bt_notice_handoffs').get().n,0);
  }
});

test('a malformed, incomplete or stale sealed catalogue cannot authorize a D1 notification',async t=>{
  for(const error of ['invalid','partial','old','site','wrongCase','alias']){
    const x=await isolatedJobs(t,{wrap(db){
      return {withSession(mode){
        const d=db.withSession(mode);
        return {prepare(query){
          const statement=d.prepare(query);
          if(!query.startsWith('SELECT p.part,p.parts,p.digest,p.payload'))return statement;
          return {bind(...args){return {async all(){
            const result=await statement.bind(...args).all();
            const p=result.results[0];
            if(error==='invalid')p.digest='0'.repeat(64);
            else if(error==='partial')p.parts++;
            else {
              const scope=JSON.parse(Buffer.from(p.payload,'base64'));
              if(error==='old')delete scope.firmNames;
              if(error==='site'){scope.companies.push('another');scope.companyIds=['another'];}
              if(error==='wrongCase')scope.firmNames[0][1]=label.toUpperCase();
              if(error==='alias'){
                scope.companies.push('another');
                scope.firmNames.push(['another',label.toUpperCase()]);
              }
              const bytes=Buffer.from(JSON.stringify(scope));
              p.digest=createHash('sha256').update(bytes).digest('hex');
              p.payload=bytes.toString('base64');
            }
            return result;
          }}}};
        }};
      }};
    }});
    await assert.rejects(x.run(),/NOTICE_JOB/,error);
    assert.equal(x.sql.prepare('SELECT count(*) n FROM bt_notice_claims').get().n,0);
    assert.equal(x.submitted.length,0);
  }
});

async function moreDue(x,count=2){
  for(let i=2;i<=count;i++){
    const result=await x.cmd.createReserve(req,{...create,operation:randomUUID(),reserve:'pin-'+i,
      fields:{...create.fields,company:label,deadline:'2020-01-01'}});
    assert.equal(result.refresh,'published');
  }
}

async function summaryJobs(t,{reply,withdraw,count=2}={}){
  const x=await relayFixture(t);
  await moreDue(x.x,count);
  const {options,provider,sql,submitted,jobs}=x;
  const pilot={...x.pilot,privateOverduePush:'summary'};
  const summaries=[],wrong=[];
  const gateway={...provider,async submitDailySummary(message,{idempotencyKey}){
    summaries.push({message,idempotencyKey});
    return reply?reply(message):{claim:message.claim,outcome:'accepted'};
  }};
  const relay=createD1NoticeRelay({...options,pilot,noticeProvider:gateway});
  const noticeRelay={...relay,async fetchDailySummary(request){
    // Even the same credential cannot reach the single-reserve transport.
    assert.equal(request.url,'https://notice.internal/v3/daily-summary');
    wrong.push((await relay.fetch(relayRequest(await request.clone().json()))).status);
    if(withdraw){
      const {channel,target}=sql.prepare("SELECT channel,target FROM bt_notice_claims WHERE kind='overdue'").get();
      await suppressNoticeDestination(options.db,channel,target);
    }
    return relay.fetchDailySummary(request);
  }};
  const worker=createPrivateNoticeJobs({...options,pilot,noticeRelay});
  jobs.length=0;
  await worker.scheduled({cron:dailyCron,scheduledTime:Date.now()});
  return {...x,pilot,worker,relay,noticeRelay,gateway,summaries,wrong,submitted,
    consume:(index=1)=>worker.queue({queue:'synthetic',messages:[{body:jobs[index]}]})};
}

test('private push summary holds one site/day slot across concurrent pages, redelivery and a rebuild',async t=>{
  const x=await summaryJobs(t,{count:3});
  const {sql,summaries,submitted,wrong,consume}=x;
  const pages=await Promise.all([consume(),consume()]);
  assert.deepEqual(pages.map(c=>c.deferred),[1,1]);
  assert.equal(pages.filter(c=>c.summarized===1).length,1);
  assert.equal(pages.filter(c=>c.duplicate===1).length,1);
  assert.deepEqual(await consume(2),{deferred:1});
  assert.deepEqual(await consume(3),{deferred:1});
  await x.x.service.rebuild();
  assert.deepEqual(await consume(),{duplicate:1,deferred:1});
  assert.deepEqual(wrong,[409]);
  assert.equal(submitted.length,0);
  assert.equal(summaries.length,1);
  const {message,idempotencyKey}=summaries[0];
  assert.deepEqual(Object.keys(message).sort(),['claim','expires','nonce']);
  assert.equal(message.claim,idempotencyKey);
  for(const name of ['claims','results','push_summaries','relay_uses','relay_receipts'])
    assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_'+name).get().n,1);
  assert.throws(()=>sql.exec('DELETE FROM bt_notice_push_summaries'));
  assert.throws(()=>sql.exec('UPDATE bt_notice_push_summaries SET id=id'));
  assert.throws(()=>sql.exec('INSERT OR REPLACE INTO bt_notice_push_summaries SELECT * FROM bt_notice_push_summaries'));
  // Regular email and new event notifications use the regular relay.
  assert.deepEqual(await consume(0),{accepted:2});
  const start=x.jobs.length;
  await x.worker.scheduled({cron:'* * * * *',scheduledTime:Date.now()});
  assert.deepEqual(await consume(start+1),{accepted:1});
  assert.equal(submitted.length,3);
  assert.equal(summaries.length,1);
});

test('declined, missing or revoked push summary receipts never fall back or free a daily slot',async t=>{
  for(const state of ['declined','uncertain','withdraw']){
    const x=await summaryJobs(t,{withdraw:state==='withdraw',reply:({claim})=>{
      if(state==='uncertain')throw Error('offline');
      return {claim,outcome:'declined'};
    }});
    const result=await x.consume();
    assert.deepEqual(result,state==='withdraw'?{uncertain:1,skipped:1}:{[state]:1,deferred:1});
    await x.consume();
    assert.equal(x.summaries.length,state==='withdraw'?0:1);
    assert.equal(x.submitted.length,0);
    assert.equal(x.sql.prepare("SELECT count(*) n FROM bt_notice_results WHERE outcome='accepted'").get().n,0);
  }
});

test('private push summary requires explicit support at every layer and rejects mismatched jobs',async t=>{
  const x=await summaryJobs(t);
  const {options,pilot,provider,gateway,noticeRelay,jobs}=x;
  assert.throws(()=>createPrivateNotifier({...x.opts,pilot}));
  assert.throws(()=>createD1NoticeRelay({...options,pilot,noticeProvider:provider}));
  assert.throws(()=>createD1NoticeRelay({...options,pilot,noticeProvider:{...provider,submitDailySummary:provider.submit}}));
  assert.throws(()=>createPrivateNoticeJobs({...options,pilot}));
  for(const privateOverduePush of [true,false,'other']){
    const p={...pilot,privateOverduePush};
    assert.throws(()=>createPrivateNoticeJobs({...options,pilot:p,noticeRelay}));
    assert.throws(()=>createD1NoticeRelay({...options,pilot:p,noticeProvider:gateway}));
  }
  const ordinary=createPrivateNoticeJobs(options);
  await assert.rejects(ordinary.queue({queue:'synthetic',messages:[{body:jobs[1]}]}),/^Error: NOTICE_JOB$/);
  assert.equal(x.summaries.length+x.submitted.length,0);
});

test('one shared destination or actor consumes only one summary across reserves and transport changes',async t=>{
  const {opts,options,sql,refresh,recipient,x,sent}=await background(t,{shared:true});
  await moreDue(x,3);
  options.pilot.noticeRecipients.push({actor,companyId:company,role:'conducteur',roleVersion:5});
  await refresh(1);
  const sentSummaries=[];
  const service=createPrivateNotifier({...opts,pilot:{...opts.pilot,privateOverduePush:'summary'},
    async deliverPrivateSummary(message){
      sentSummaries.push(message);return {claim:message.claim,outcome:'accepted'};
    }});
  const request=(user,reserve)=>service.process(user,{reserve,channel:'push'});
  assert.deepEqual((await Promise.all([request(actor,'pin-2'),request(recipient,'pin')])).sort(),['deferred','summarized']);
  const winner=sql.prepare('SELECT actor,reserve FROM bt_notice_claims').get();
  assert.equal(await request(winner.actor,winner.reserve),'duplicate');
  await refresh(2,{resolveTarget:async request=>({request,allowed:true,expires:Date.now()+60000,target:opaque('changed')})});
  assert.equal(await request(winner.actor,'pin-3'),'deferred');
  await assert.rejects(createPrivateNotifier(opts).process(winner.actor,{reserve:'pin-3',channel:'push'}),/NOTICE_PRIVATE/);
  assert.equal(sentSummaries.length,1);
  assert.deepEqual(Object.keys(sentSummaries[0]).sort(),['claim','expires','nonce']);
  assert.deepEqual(sent,[]);
});

test('a summary marker failure rolls back the claim and an existing regular push holds the day',async t=>{
  const x=await summaryJobs(t);
  x.sql.exec(`CREATE TRIGGER fail_marker BEFORE INSERT ON bt_notice_push_summaries
    BEGIN SELECT RAISE(ABORT,'no marker'); END`);
  await assert.rejects(x.consume(),/NOTICE_JOB/);
  assert.equal(x.sql.prepare('SELECT count(*) n FROM bt_notice_claims').get().n,0);
  x.sql.exec('DROP TRIGGER fail_marker');
  assert.equal(await x.run({},{channel:'push'}),'accepted');
  assert.deepEqual(await x.consume(),{duplicate:1,deferred:1});
  assert.equal(x.summaries.length+x.submitted.length,0);
  assert.equal(x.sql.prepare('SELECT count(*) n FROM bt_notice_push_summaries').get().n,0);
});

test('status transitions and seven-day administrator escalations never become summaries',async t=>{
  const {opts,run,refresh,x,sent}=await background(t,{role:'admin'});
  await refresh(1);
  const pilot={...opts.pilot,privateOverduePush:'summary'};
  const patch={pilot,deliverPrivateSummary:()=>assert.fail('wrong route'),
    db:{withSession(mode){
      const session=opts.db.withSession(mode);
      return {prepare(text){
        if(text.includes('max(c.streak)')){
          assert.match(text,/NOT EXISTS.*bt_notice_push_summaries/);
          return {bind:()=>({first:()=>({streak:7})})};
        }
        return session.prepare(text);
      }};
    }}};
  assert.equal(await run(patch,{channel:'push'}),'accepted');
  const operation=randomUUID();
  assert.equal((await x.cmd.changeReserveStatus(req,{...status,operation})).refresh,'published');
  assert.equal(await run(patch,{channel:'push',operation}),'accepted');
  assert.deepEqual(sent.map(n=>n.kind),['escalation','status']);
});

// Use the real private jobs, relay and gateway. Only the independent
// provider lock, destination vault and vendor network are synthetic.
async function gatewayFixture(t,{mode='active',summary=false,transport='expo',alter,
    reply,save,deliver,deviceCount=1,preflight,compact=false,release,vaultOnly=false}={}){
  const x=await jobFixture(t,{mode,compact});
  const {options,sql,opts,jobs,consume}=x;
  sql.exec(readFileSync(new URL('./plan-notice-relay-v3.sql',import.meta.url),'utf8'));
  sql.exec(readFileSync(new URL('./plan-notice-provider-v3.sql',import.meta.url),'utf8'));
  const pilot={...options.pilot,privateNoticeSource:'d1',noticeGateway:'private-v1',...(vaultOnly?{}:{noticeExpo:'bearer'}),
    ...(summary?{privateOverduePush:'summary'}:{})};
  const stamps=new Map(),checkout=[],sent=[],saved=[],vault=[];
  const noticeAuthority={
    async authorize(attempt,claim,phase){
      assert.equal(phase,mode);
      const proof={...await opts.verifyPrivateRecipient(attempt),claim,legacyFenced:true,leaseHeld:!!claim,
        membershipCurrent:true,policyCutover:true,endpointSet:opaque('route'),
        transport:attempt.channel==='email'?'vault':transport,destinations:attempt.channel==='email'?1:deviceCount};
      if(claim)stamps.set(claim,proof);
      return preflight?preflight(proof):proof;
    },
    async checkout(lease){
      checkout.push(lease);
      const proof=stamps.get(lease.claim);
      const result={...proof,historyClear:true,sameEndpoints:true,leaseCurrent:true};
      return alter?alter(result,x):result;
    },
    async releaseExpo(lease){
      const result={claim:lease.claim,endpointSet:stamps.get(lease.claim).endpointSet,
        tokens:Array.from({length:deviceCount},(_,i)=>'ExpoPushToken[fixture_'+i+']')};
      return release?release(result):result;
    },
    async storeExpoTickets(lease,tickets){
      saved.push({lease,tickets});
      return save?save(lease,tickets):{claim:lease.claim,stored:tickets.length};
    },
    async deliverPrivate(lease,template){
      vault.push({lease,template});
      return deliver?deliver(lease,template):{claim:lease.claim,accepted:1,declined:0};
    },
  };
  const config={...options,pilot,noticeAuthority,...(vaultOnly?{}:{expoAccessToken:'synthetic'})};
  const worker=createNoticeWorker(config);
  await worker.scheduled({cron:dailyCron,scheduledTime:Date.now()});
  return {...x,config,worker,pilot,stamps,checkout,sent,saved,vault,run:(index=1)=>consume(jobs[index],worker),
    async network(url,init){
      sent.push({url,init});
      if(reply)return reply(init);
      return Response.json({data:Array.from({length:deviceCount},(_,i)=>({status:'ok',id:'ticket-'+i}))});
    }};
}
function offline(t){
  let x;
  t.mock.method(globalThis,'fetch',(...args)=>x.network(...args));
  return async options=>(x=await gatewayFixture(t,options));
}

test('gateway sends only minimal Expo data and binds all device tickets to a single immutable call',async t=>{
  const x=await offline(t)({summary:true,deviceCount:2});
  assert.deepEqual(Object.keys(x.worker),['scheduled','queue']);
  assert.deepEqual(await x.run(),{summarized:1});
  assert.deepEqual(await x.run(),{duplicate:1});
  assert.equal(x.sent.length,1);
  const [{url,init}]=x.sent;
  assert.equal(url,'https://exp.host/--/api/v2/push/send');
  assert.equal(init.redirect,'manual');
  assert.equal(init.headers.authorization,'Bearer synthetic');
  assert.deepEqual(JSON.parse(init.body),[0,1].map(i=>({to:'ExpoPushToken[fixture_'+i+']',title:'BuildTrack',
    body:'Consultez les réserves en retard dans BuildTrack.',sound:'default',channelId:'buildtrack'})));
  assert.equal(x.saved.length,1);
  assert.deepEqual(x.saved[0].tickets,[0,1].map(i=>({outcome:'accepted',ticket:'ticket-'+i})));
  assert.equal(x.saved[0].lease.summary,true);
  assert.equal(x.vault.length,0);
  for(const name of ['approvals','calls','reports']){
    const table='bt_notice_provider_'+name;
    const rows=x.sql.prepare('SELECT * FROM '+table).all();
    assert.equal(rows.length,1);
    assert.doesNotMatch(JSON.stringify(rows),/ticket-|fixture_|synthetic|Token|Bearer/);
    assert.throws(()=>x.sql.exec('DELETE FROM '+table),/permanent/);
    assert.throws(()=>x.sql.exec('UPDATE '+table+' SET id=id'),/immutable/);
    assert.throws(()=>x.sql.exec('INSERT OR REPLACE INTO '+table+' SELECT * FROM '+table),/unavailable/);
  }
  assert.equal(x.sql.prepare("SELECT accepted FROM bt_notice_provider_reports").get().accepted,2);
});

test('gateway preview never checks out a destination or authorizes a submission',async t=>{
  const x=await offline(t)({mode:'preview'});
  assert.deepEqual(await x.run(),{eligible:1});
  assert.deepEqual(await x.run(0),{eligible:1});
  assert.equal(x.checkout.length+x.saved.length+x.sent.length+x.vault.length,0);
  assert.equal(x.sql.prepare('SELECT count(*) n FROM bt_notice_provider_approvals').get().n,0);
  for(const patch of [{noticeGateway:'unknown'},{privateNoticeSource:undefined},{privateNotices:'active'}])
    assert.throws(()=>createNoticeWorker({...x.config,pilot:{...x.pilot,...patch}}));
  await x.schedule(dailyCron);
  await assert.rejects(x.run(3),/NOTICE_JOB/);
});

test('gateway requires live cutover, a private vault and explicit endpoint ownership before dispatch',async t=>{
  const setup=offline(t);
  const x=await setup();
  for(const patch of [{expoAccessToken:undefined},{noticeAuthority:{}},
    {noticeAuthority:{...x.config.noticeAuthority,releaseExpo:undefined}},
    {noticeAuthority:{...x.config.noticeAuthority,storeExpoTickets:undefined}},
    {pilot:{...x.pilot,noticeExpo:'invalid'}}]) assert.throws(()=>createNoticeWorker({...x.config,...patch}));
  for(const patch of [{historyClear:false},{sameEndpoints:false},{leaseCurrent:false},{legacyFenced:false},
    {consentCurrent:false},{accountCurrent:false},{membershipCurrent:false},{leaseHeld:false},{policyCutover:false},
    {expires:Date.now()-1},{claim:randomUUID()},{endpointSet:opaque('other')},{tokens:['not-a-token']},
    {transport:'vault',tokens:undefined}]){
    const y=await setup({alter:proof=>({...proof,...patch})});
    assert.deepEqual(await y.run(),{uncertain:1});
    assert.equal(y.sent.length+y.vault.length,0);
    assert.deepEqual(await y.run(),{duplicate:1});
  }
});

test('gateway rechecks the primary after checkout and refuses a late withdrawal or generation change',async t=>{
  const setup=offline(t);
  for(const change of ['withdraw','generation','earlyTokens']){
    const x=await setup({deviceCount:2,async alter(proof,y){
      if(change==='withdraw')await suppressNoticeDestination(y.options.db,'push',proof.attempt.target);
      if(change==='generation')await y.x.service.rebuild();
      if(change==='earlyTokens')proof.tokens=['ExpoPushToken[fixture_0]','ExpoPushToken[fixture_1]'];
      return proof;
    }});
    if(change==='generation')await assert.rejects(x.run(),/NOTICE_JOB/);
    else assert.deepEqual(await x.run(),{uncertain:1});
    assert.equal(x.sql.prepare("SELECT count(*) n FROM bt_notice_results WHERE outcome='uncertain'").get().n,1);
    assert.equal(x.sent.length+x.saved.length,0);
    assert.equal(x.sql.prepare('SELECT count(*) n FROM bt_notice_provider_calls').get().n,0);
  }
});

test('gateway keeps partial, malformed and unconfirmed submissions uncertain without retry',async t=>{
  const setup=offline(t);
  const ok={status:'ok',id:'one'},invalid={status:'error',details:{error:'DeviceNotRegistered'}};
  for(const response of [[ok,invalid],[ok],[ok,ok],[invalid,{}],undefined,'lost']){
    const x=await setup({deviceCount:2,reply:()=>response==='lost'?Promise.reject(Error('endpoint secret')):
      Response.json({data:response})});
    assert.deepEqual(await x.run(),{uncertain:1});
    assert.deepEqual(await x.run(),{duplicate:1});
    assert.equal(x.sent.length,1);
    assert.equal(x.sql.prepare('SELECT count(*) n FROM bt_notice_relay_receipts').get().n,0);
    if(response?.[1]===invalid){
      assert.deepEqual(x.saved[0].tickets[1],{outcome:'declined',invalid:true});
      const {accepted,declined}=x.sql.prepare("SELECT * FROM bt_notice_provider_reports").get();
      assert.deepEqual([accepted,declined],[1,1]);
      assert.throws(()=>x.sql.exec("INSERT INTO bt_notice_relay_receipts SELECT id,'accepted',0 FROM bt_notice_provider_calls"),/uncertain/);
    }
  }
  const x=await setup({save:()=>({claim:randomUUID(),stored:1})});
  assert.deepEqual(await x.run(),{uncertain:1});
  assert.equal(x.sent.length,1);
  const y=await setup({reply:()=>Response.json({data:[invalid]})});
  assert.deepEqual(await y.run(),{declined:1});
});

test('private SMTP and browser provider receive a scoped lease and fixed template only',async t=>{
  const setup=offline(t);
  const x=await setup({transport:'vault'});
  for(const index of [0,1])assert.deepEqual(await x.run(index),{accepted:1});
  assert.equal(x.sent.length,0);
  assert.equal(x.vault.length,2);
  for(const {lease,template} of x.vault){
    assert.deepEqual(Object.keys(lease).sort(),['claim','expires','nonce','summary']);
    assert.equal(template,'overdue');
  }
  const y=await setup({transport:'vault',deliver:lease=>({claim:lease.claim,accepted:1,declined:0,private:'forbidden'})});
  assert.deepEqual(await y.run(),{uncertain:1});
  assert.equal(y.sent.length,0);
});

test('gateway rejects equivalent Expo aliases, ambiguous ticket keys and lost report confirmations',async t=>{
  const setup=offline(t);
  const x=await setup({deviceCount:2,release:p=>({...p,tokens:[p.tokens[0],p.tokens[0].replace('Expo','Exponent')]})});
  assert.deepEqual(await x.run(),{uncertain:1});
  assert.equal(x.sent.length,0);
  const z=await setup({reply:()=>new Response('{"data":[{"status":"error","status":"ok","id":"one"}]}',
    {headers:{'content-type':'application/json'}})});
  assert.deepEqual(await z.run(),{uncertain:1});
  assert.equal(z.sent.length,1);
  assert.deepEqual(await noticeProviderCounts(z.config.db,z.pilot),
    {approvals:1,calls:1,reports:0,destinations:1,accepted:0,declined:0,partial:0,unconfirmed:1});
  assert.deepEqual(await z.run(),{duplicate:1});
});

async function runtimeFixture(t,mode='active'){
  const x=await offline(t)({mode});
  const {pilot,config}=x;
  const {org,site,baseline,noticeRecipients,noticeQueueName}=pilot;
  const raw={org,site,baseline,noticeRecipients,noticeQueueName,mode,expo:'bearer',overdue:'individual'};
  const key=opaque('company-mapping-key');
  const companyKey=createNoticeCompanyKey(key,pilot);
  await x.refresh(2,{companyKey});
  const lifecycle={opened:0,closed:0,accounts:0,statements:0};
  class Pool {
    constructor(opts){
      assert.equal(opts.max,1);
      lifecycle.opened++;
    }
    async connect(){
      const conn=await x.src.pool.connect();
      return {...conn,async query(q,params){
        lifecycle.statements++;
        if(q.includes('auth.users')){
          lifecycle.accounts++;
          assert.doesNotMatch(q,/public\.|auth\.sessions/);
          assert.deepEqual(params,[x.recipient]);
        } else assert.ok(['COMMIT','ROLLBACK','BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'].includes(q));
        return conn.query(q,params);
      }};
    }
    async end(){lifecycle.closed++;}
  }
  const history=async request=>{
    const {nonce,...scope}=request;
    assert.match(nonce,/^[a-f0-9]{32}$/);
    return {request,expires:Date.now()+45000,history:{...scope,complete:true,drained:true,expected:0,slots:[]}};
  };
  const env={PLAN_NOTICE_PILOT:JSON.stringify(raw),PLAN_NOTICES_V3_MODE:mode,
    PLAN_NOTICE_COMPANY_KEY:key,PLAN_NOTICE_QUEUE_KEY:opaque('private-queue'),PLAN_DB:config.db,PLAN_NOTICE_QUEUE:config.noticeQueue,
    PLAN_NOTICE_AUTHORITY:{...config.noticeAuthority,history,verifyNoticeFence:config.verifyNoticeFence},
    PLAN_NOTICE_ACCOUNTS:{connectionString:'postgres://local.invalid/account-only'},
    ...(mode==='active'?{PLAN_NOTICE_EXPO_TOKEN:'synthetic'}:{})};
  const worker=createPrivateNoticeRuntime({Pool});
  const schedule=(patch={})=>worker.scheduled({cron:dailyCron,scheduledTime:Date.now()},{...env,...patch});
  const dispatch=(patch={})=>worker.queue({queue:noticeQueueName,messages:[{body:x.jobs[1]}]},{...env,...patch});
  x.jobs.length=0;
  const cipher=await createNoticeQueueCipher(env.PLAN_NOTICE_QUEUE_KEY,pilot);
  return {...x,env,worker,lifecycle,schedule,dispatch,history,key,companyKey,cipher};
}

test('private runtime opens only the account projection and closes the pool once per invocation',async t=>{
  const x=await runtimeFixture(t);
  assert.deepEqual(Object.keys(x.worker),['scheduled','queue']);
  assert.deepEqual(await x.schedule(),{enqueued:2});
  assert.deepEqual(await x.dispatch(),{accepted:1});
  assert.deepEqual(x.lifecycle,{opened:2,closed:2,accounts:2,statements:6});
  assert.deepEqual(await x.dispatch(),{duplicate:1});
  assert.equal(x.sent.length,1);
  assert.deepEqual(await noticeProviderCounts(x.config.db,x.pilot),
    {approvals:1,calls:1,reports:1,destinations:1,accepted:1,declined:0,partial:0,unconfirmed:0});
  assert.deepEqual(await noticeProviderCounts(x.config.db,{...x.pilot,site:'another'}),
    {approvals:0,calls:0,reports:0,destinations:0,accepted:0,declined:0,partial:0,unconfirmed:0});
  assert.equal(x.lifecycle.opened,x.lifecycle.closed);
});

test('runtime requires canonical pins, current reconciled history, scoped company keys and a distinct active credential',async t=>{
  const x=await runtimeFixture(t);
  const {env,companyKey,pilot,schedule}=x;
  assert.notEqual(companyKey({...pilot,kind:'company',value:'same'}),companyKey({...pilot,kind:'alias',value:'same'}));
  assert.throws(()=>companyKey({...pilot,org:randomUUID(),kind:'alias',value:'same'}));
  for(const patch of [{PLAN_NOTICE_PILOT:env.PLAN_NOTICE_PILOT+' '},{PLAN_NOTICE_PILOT:'secret'},
    {PLAN_NOTICES_V3_MODE:'preview'},{PLAN_NOTICE_EXPO_TOKEN:x.key},{PLAN_NOTICE_ACCOUNTS:undefined},
    {PLAN_NOTICE_AUTHORITY:undefined},{PLAN_NOTICE_COMPANY_KEY:'other'},
    {PLAN_NOTICE_QUEUE_KEY:x.key},{PLAN_NOTICE_QUEUE_KEY:undefined},{PLAN_NOTICE_QUEUE_KEY:'invalid'}])
    await assert.rejects(schedule(patch),/^Error: NOTICE_RUNTIME$/);
  for(const alter of [r=>r.request.nonce='unknown',r=>r.history.expected++,r=>r.history.drained=false,
    r=>r.expires=Date.now()-1,r=>r.history.day='2020-06-01',()=>{throw Error('sensitive endpoints');}]){
    const authority={...env.PLAN_NOTICE_AUTHORITY,async history(request){
      const proof=await x.history(request);alter(proof);return proof;
    }};
    await assert.rejects(schedule({PLAN_NOTICE_AUTHORITY:authority}),/^Error: NOTICE_RUNTIME$/);
  }
  assert.equal(x.sent.length+x.vault.length+x.jobs.length,0);
  assert.equal(x.lifecycle.closed,x.lifecycle.opened);
});

test('preview runtime requires no Expo credentials and refuses a live delivery secret',async t=>{
  const x=await runtimeFixture(t,'preview');
  await assert.rejects(x.schedule({PLAN_NOTICE_EXPO_TOKEN:'synthetic'}),/NOTICE_RUNTIME/);
  assert.deepEqual(await x.schedule(),{enqueued:2});
  assert.deepEqual(await x.dispatch(),{eligible:1});
  assert.equal(x.sent.length+x.vault.length+x.checkout.length,0);
});

// Expand just the final projection for queue volume. The main generation,
// account, membership, claim, preference and relay checks stay in place.
function projectedQueue(x,count,due){
  x.sql.exec(`CREATE TEMP TABLE candidates(ref TEXT PRIMARY KEY, due TEXT);
    CREATE TEMP VIEW bt_notice_private AS SELECT
      n.org,n.site,n.gen,n.baseline,n.actor,n.channel,n.target,n.role_version,
      n.policyRevision,n.directoryRevision,n.role,n.expires,c.ref AS reserve,n.revision,
      json_set(n.body,'$.id',c.ref,'$.deadline',c.due) AS body
      FROM main.bt_notice_private n CROSS JOIN candidates c;`);
  const insert=x.sql.prepare('INSERT INTO candidates VALUES(?,?)'),eligible=[];
  for(let i=0;i<count;i++){
    const ref='item '+String(i).padStart(4,'0');
    if(due(i))eligible.push(ref);
    insert.run(ref,due(i)?'01/01/2000':i%2?'—':'2099-12-01');
  }
  const consume=body=>x.worker.queue({queue:x.pilot.noticeQueueName,messages:[{body}]},x.env);
  return {consume,eligible};
}

test('private daily fanout covers 942 rows in one scan, including empty ranges and both sides of each batch',async t=>{
  const x=await runtimeFixture(t,'preview');
  const {consume,eligible}=projectedQueue(x,942,i=>i<200||i===900||i===941);
  await x.schedule();
  const {route}=await x.cipher.open(x.jobs[1]);
  let considered=0;
  for(let i=1;i<x.jobs.length;i++){
    assert.ok(i<250);
    const job=await x.cipher.open(x.jobs[i]),before=x.jobs.length;
    assert.equal(job.route,route);
    if(job.kind==='reminder')assert.deepEqual(Object.keys(job).sort(),['date','kind','reserve','route']);
    const result=await consume(x.jobs[i]);
    assert.ok(x.jobs.length-before<=(i===1?eligible.length:0));
    considered+=result.eligible??0;
  }
  const scans=(await Promise.all(x.jobs.map(x.cipher.open))).filter(j=>j.route===route&&j.kind==='daily');
  assert.equal(scans.length,1);
  assert.equal(considered,eligible.length);
  assert.deepEqual(x.checks.map(c=>c.reserve).sort(),eligible);
  assert.equal(x.lifecycle.accounts,eligible.length);
  assert.equal(x.lifecycle.opened,x.lifecycle.closed);
  assert.equal(x.sent.length+x.vault.length+x.checkout.length,0);
});

test('private queue renewal restarts the scan and re-authorizes old candidates without stale grants',async t=>{
  const x=await runtimeFixture(t,'preview');
  const {consume}=projectedQueue(x,1001,i=>i===0||i===1||i===1000);
  await x.schedule();
  assert.deepEqual(await consume(x.jobs[1]),{eligible:1});
  const cursor=await x.cipher.open(x.jobs[2]),child=await x.cipher.open(x.jobs[3]);
  assert.equal(cursor.kind,'daily');
  assert.equal(child.kind,'reminder');
  const boundary=x.jobs.length;
  await x.x.service.rebuild();
  assert.deepEqual(await consume(x.jobs[2]),{eligible:1});
  assert.equal(x.checks[1].reserve,x.checks[0].reserve);
  assert.notEqual(x.checks[1].gen,cursor.cursor.gen);
  assert.equal((await x.cipher.open(x.jobs[boundary])).cursor.gen,x.checks[1].gen);
  assert.deepEqual(await consume(x.jobs[boundary]),{eligible:1});
  assert.equal(x.checks[2].reserve,'item 1000');
  assert.deepEqual(await consume(x.jobs[3]),{eligible:1});
  assert.equal(x.checks[3].gen,x.checks[1].gen);
  assert.deepEqual(await consume(await x.cipher.seal({...child,date:'2000-01-01'})),{expired:1});
  x.sql.prepare('UPDATE candidates SET due=? WHERE ref=?').run('2099-12-01',child.reserve);
  assert.deepEqual(await consume(x.jobs[3]),{skipped:1});
  x.sql.prepare('UPDATE candidates SET due=? WHERE ref=?').run('2000-01-01',child.reserve);
  x.src.live.enabled=false;
  await assert.rejects(consume(x.jobs[3]),/NOTICE_RUNTIME/);
  x.src.live.enabled=true;
  const late=Date.now()+301000;
  t.mock.method(Date,'now',()=>late);
  if(new Date(late).toISOString().slice(0,10)===child.date)await assert.rejects(consume(x.jobs[3]),/NOTICE_RUNTIME/);
  else assert.deepEqual(await consume(x.jobs[3]),{expired:1});
  assert.equal(x.sent.length+x.vault.length+x.checkout.length,0);
  assert.equal(x.lifecycle.opened,x.lifecycle.closed);
});

test('private active fanout deduplicates all child deliveries across repeated scans and rebuilds',async t=>{
  const x=await offline(t)({summary:true});
  await moreDue(x.x,3);
  assert.deepEqual(await x.run(),{summarized:1});
  assert.equal(x.jobs.length,4);
  await x.x.service.rebuild();
  assert.deepEqual(await x.run(),{duplicate:1});
  assert.equal(x.jobs.length,6);
  for(let i=2;i<x.jobs.length;i++){
    assert.equal(x.jobs[i].kind,'reminder');
    assert.deepEqual(await x.run(i),{deferred:1});
  }
  assert.equal(x.sent.length,1);
  assert.equal(x.checkout.length,1);
  assert.equal(x.checkout[0].summary,true);
});

test('private queue covers 942 overdue reminders in 19 encrypted batches with no clear references',async t=>{
  const x=await runtimeFixture(t,'preview');
  const {consume,eligible}=projectedQueue(x,942,()=>true);
  const sizes=[];
  const original=x.env.PLAN_NOTICE_QUEUE.sendBatch;
  x.env.PLAN_NOTICE_QUEUE.sendBatch=async messages=>{sizes.push(messages.length);return original(messages);};
  await x.schedule();
  assert.deepEqual(await consume(x.jobs[1]),{});
  assert.deepEqual(sizes,[2,...Array(18).fill(50),42]);
  const tasks=x.jobs.slice(2);
  assert.equal(new Set(tasks.map(job=>job.payload)).size,942);
  const ids=[];
  for(const task of tasks){
    assert.deepEqual(Object.keys(task).sort(),['payload','v']);
    assert.equal(task.v,1);
    assert.equal(task.payload.length,1574);
    ids.push((await x.cipher.open(task)).reserve);
  }
  assert.deepEqual(ids,eligible);
  for(const index of [0,49,50,899,900,941])assert.deepEqual(await consume(tasks[index]),{eligible:1});
  assert.equal(x.lifecycle.accounts,6);
  assert.equal(x.sent.length+x.vault.length+x.checkout.length,0);
});

test('queue rejects plaintext, altered envelopes and cross-scope reuse before any account or provider call',async t=>{
  const x=await runtimeFixture(t,'preview');
  const {consume}=projectedQueue(x,1001,i=>i===0||i===1);
  await x.schedule();
  await consume(x.jobs[1]);
  const cursor=x.jobs[2],job=x.jobs[3],clear=await x.cipher.open(job);
  assert.equal((await x.cipher.open(cursor)).cursor.after,'item 0999');
  assert.equal(clear.reserve,'item 0001');
  assert.notDeepEqual(await x.cipher.seal(clear),job);
  const before=structuredClone(x.lifecycle);
  for(const invalid of [clear,{...job,v:0},{...job,extra:true},
    {...job,payload:job.payload+'='},{...job,payload:job.payload.slice(0,-2)},
    {...job,payload:(job.payload[0]==='A'?'B':'A')+job.payload.slice(1)}]){
    await assert.rejects(consume(invalid),/^Error: NOTICE_RUNTIME$/);
  }
  for(const patch of [{site:'different'},{baseline:randomUUID()},{noticeQueueName:'other'},
    {noticeJobs:'active'},{privateOverduePush:'summary'},{noticeExpo:'standard'}]){
    const cipher=await createNoticeQueueCipher(x.env.PLAN_NOTICE_QUEUE_KEY,{...x.pilot,...patch});
    await assert.rejects(consume(await cipher.seal(clear)),/^Error: NOTICE_RUNTIME$/);
  }
  await assert.rejects(x.dispatch({PLAN_NOTICE_QUEUE_KEY:opaque('second')}),/^Error: NOTICE_RUNTIME$/);
  assert.deepEqual(x.lifecycle,before);
  assert.equal(x.sent.length+x.vault.length+x.checkout.length,0);
});

test('provider refuses redirection without forwarding any bearer credential or repeating the request',async t=>{
  const x=await offline(t)({reply:()=>Response.redirect('https://different.invalid/',307)});
  assert.deepEqual(await x.run(),{uncertain:1});
  assert.deepEqual(await x.run(),{duplicate:1});
  assert.equal(x.sent.length,1);
  assert.equal(x.sent[0].init.redirect,'manual');
  assert.equal(x.saved.length,0);
});

test('private runtime redacts account and authority exceptions and never logs credentials',async t=>{
  const x=await runtimeFixture(t);
  const logs=[];
  for(const name of ['debug','error','info','log','warn'])t.mock.method(console,name,(...args)=>logs.push(args));
  const sensitive='fixture_credential_never_log';
  const env={...x.env,PLAN_NOTICE_EXPO_TOKEN:sensitive};
  const failing={...env.PLAN_NOTICE_AUTHORITY,async authorize(){throw Error(sensitive);}};
  await x.schedule();
  await assert.rejects(x.dispatch({...env,PLAN_NOTICE_AUTHORITY:failing}),/^Error: NOTICE_RUNTIME$/);
  class BrokenPool {
    constructor(){throw Error(sensitive);}
  }
  const worker=createPrivateNoticeRuntime({Pool:BrokenPool});
  await assert.rejects(worker.queue({queue:x.pilot.noticeQueueName,messages:[{body:x.jobs[1]}]},env),/^Error: NOTICE_RUNTIME$/);
  assert.equal(logs.length,0);
  assert.equal(x.sent.length+x.vault.length+x.checkout.length,0);
  assert.equal(x.sql.prepare("SELECT count(*) n FROM bt_notice_claims").get().n,0);
});

test('FCM credential failure keeps the private job uncertain and never invalidates its device or retries',async t=>{
  const x=await offline(t)({reply:()=>Response.json({data:[{status:'error',details:{error:'InvalidCredentials'}}]})});
  assert.deepEqual(await x.run(),{uncertain:1});
  assert.deepEqual(await x.run(),{duplicate:1});
  assert.equal(x.sent.length,1);
  assert.equal(x.saved.length,0);
  assert.equal(x.sql.prepare("SELECT count(*) n FROM bt_notice_relay_receipts").get().n,0);
  assert.equal(x.sql.prepare("SELECT count(*) n FROM bt_notice_provider_reports").get().n,0);
  assert.equal(x.sql.prepare("SELECT count(*) n FROM bt_notice_results WHERE outcome='uncertain'").get().n,1);
});

test('private daily jobs honor both conservative day holds from legacy claims',async t=>{
  const {options,relay,jobs,pilot,submitted,sql}=await relayFixture(t);
  const {org,site,baseline}=pilot;
  const day=jobs[0].date;
  const slots=['email','push'].map(channel=>({reserve:create.reserve,channel,slot:'day/'+day,
    actor:null,target:null,outcome:'uncertain'}));
  const history={org,site,baseline,day,expected:2,complete:true,drained:true,slots};
  const worker=createPrivateNoticeJobs({...options,noticeRelay:relay,legacyNoticeHistory:history});
  const first=jobs.length;
  await worker.scheduled({cron:dailyCron,scheduledTime:Date.now()});
  const daily=jobs.slice(first);
  assert.equal(daily.length,2);
  for(const body of daily)
    assert.deepEqual(await worker.queue({queue:'synthetic',messages:[{body}]}),{skipped:1});
  assert.equal(submitted.length,0);
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_claims').get().n,0);
});

// Authority integration. Only the independent custody service and provider
// responses are synthetic. Run the ledger constraints on a separate SQLite DB.

async function authorityFixture(t,{journalMode,mode='active',email=false,beforeCheckout,beforeRelease,reply,compact=false,deviceCount=1,vaultOnly=false}={}){
  const x=await gatewayFixture(t,{mode,reply,compact,deviceCount,vaultOnly});
  const {recipient,src,pilot,config}=x;
  const polls=[];
  t.mock.method(globalThis,'fetch',(url,init)=>{
    if(url==='https://exp.host/--/api/v2/push/send')return x.network(url,init);
    assert.equal(url,'https://exp.host/--/api/v2/push/getReceipts');
    polls.push(init);
    return state.poll(init);
  });
  const ledger=new DatabaseSync(':memory:');
  t.after(()=>ledger.close());
  ledger.exec(readFileSync(new URL('./plan-notice-authority-v3.postgres.sql',import.meta.url),'utf8')
    .replaceAll('private.','').replace(/revoke all[\s\S]*?;/,''));
  ledger.exec('ALTER TABLE plan_notice_grants ADD COLUMN actor_epoch TEXT NOT NULL; ALTER TABLE plan_notice_grants ADD COLUMN contact_keys TEXT NOT NULL;');
  const state={locked:true,holds:[],slots:[],denials:{},leases:[],deliveries:[],witnesses:[]};
  const devices=Array.from({length:deviceCount},(_,i)=>({
    kind:'expo',ref:randomUUID(),version:'v1',address:'ExpoPushToken[synthetic_'+i+']',
  }));
  const mail=[{kind:'email',ref:recipient,version:'v1',address:'test@example.invalid'}];
  const endpointKey=opaque('test-vault');
  const vault={async connect(){return {release(){},async query(q,args=[]){
    if(q==='SET LOCAL row_security=off')return {};
    if(['BEGIN','COMMIT','ROLLBACK'].includes(q)){ledger.exec(q);return {command:q};}
    if(q.startsWith('SELECT private.plan_v3_d1_locked'))return {rows:[{locked:state.locked}]};
    if(q.startsWith('SELECT private.plan_v3_journal_notice_check')){
      assert.equal(ledger.isTransaction,true);
      assert.deepEqual(args.slice(0,3),[org,site,pilot.baseline]);
      state.witnesses.push(args);
      return {rows:[{approved:state.witnesses.length!==state.denyAt}]};
    }
    if(q.startsWith('SELECT private.plan_notice_actor_epoch'))return {rows:[{epoch:'1'}]};
    if(q.includes('private.plan_notice_daily_holds'))return {rows:state.holds};
    if(q.includes('public.push_tokens'))return {rows:args[2]==='push'?devices:mail};
    if(q.includes('ANY($1::text[])')){
      q=q.replace('ANY($1::text[])','(SELECT value FROM json_each($1))').replace('t.endpoint=(', 't.endpoint IN (');
      args=[JSON.stringify(args[0])];
    }
    if(q.startsWith('SELECT t.position'))q=q.replace(' AND NOT pg_catalog.pg_is_in_recovery()','');
    if(q.startsWith('INSERT INTO private.plan_notice_receipts'))q=q.split('SELECT ticket')[0]+
      "SELECT json_extract(value,'$.ticket'),json_extract(value,'$.outcome') FROM json_each($1) WHERE true ON CONFLICT(ticket) DO NOTHING";
    else if(q.includes('jsonb_to_recordset'))q=q.split('SELECT $1')[0]+
      "SELECT $1,json_extract(value,'$.position'),json_extract(value,'$.endpoint'),json_extract(value,'$.ticket'),json_extract(value,'$.invalid') FROM json_each($2)";
    const stmt=ledger.prepare(q.replaceAll('private.','').replace(/\$\d+/g,'?'));
    if(q.startsWith('INSERT'))return {rowCount:stmt.run(...args).changes};
    const rows=stmt.all(...args);
    for(const row of rows)for(const k of ['lease','proof','versions'])if(row[k])row[k]=JSON.parse(row[k]);
    return {rows};
  }};}};
  const request={org,site,baseline:pilot.baseline,nonce:'d'.repeat(32),day:new Date().toISOString().slice(0,10)};
  const interlock={async acquire(input){
    const history={...request,complete:true,drained:true,slots:state.slots,expected:state.slots.length};
    delete history.nonce;
    return {request:input,history,legacyFenced:true,deliveryExclusive:true,policyCutover:true,
      historyClear:true,suppressed:false,ownershipVerified:true,leaseHeld:true,expires:Date.now()+45000,
      optoutsVerified:true,importExclusive:true,...x.expected,...state.denials};
  }};
  const delivery={async submit(job){
    state.deliveries.push(job);
    return {claim:job.lease.claim,accepted:1,declined:0};
  }};
  const settings={...config,vault,interlock,endpointKey,journalMode,...(email?{delivery}:{}),
    ...(vaultOnly?{delivery,deliveryMode:'expo-only-v1'}:{})};
  const authority=createNoticeAuthority(settings);
  const noticeAuthority={...authority,async checkout(lease){
    state.leases.push(lease);
    if(beforeCheckout)await beforeCheckout({src,state,devices,x});
    const result=await authority.checkout(lease);
    assert.ok(!Object.hasOwn(result,'tokens'));
    return result;
  },async releaseExpo(lease){
    if(beforeRelease)await beforeRelease({src,state,devices,x});
    return authority.releaseExpo(lease);
  }};
  const {verifyNoticeImport,resolveTarget,verifyNoticeFence}=authority;
  await x.refresh(2,{verifyNoticeImport,resolveTarget});
  const worker=createNoticeWorker({...config,noticeAuthority,verifyNoticeFence});
  const run=(i=1)=>x.consume(x.jobs[i],worker);
  const reconcile=(claim=state.leases[0].claim,patch={})=>reconcileExpoReceipts({
    org,site,baseline:pilot.baseline,expo:'bearer',expoAccessToken:config.expoAccessToken,vault,...patch},claim);
  return {...x,state,devices,ledger,settings,authority,request,worker,run,polls,reconcile};
}

test('private Expo handoff seals one grant without releasing tokens to the queue worker',async t=>{
  const x=await authorityFixture(t,{vaultOnly:true});
  assert.deepEqual(await x.run(),{accepted:1});
  assert.deepEqual(await x.run(),{duplicate:1});
  assert.equal(x.sent.length,0);
  assert.equal(x.state.deliveries.length,1);
  const [{lease,template,proof}]=x.state.deliveries;
  assert.equal(template,'overdue');
  assert.equal(proof.attempt.channel,'push');
  assert.equal(proof.transport,'vault');
  assert.equal(proof.provider,'expo-only-v1');
  assert.equal(proof.leaseHeld,true);
  assert.doesNotMatch(JSON.stringify(x.state.deliveries),/ExpoPushToken/);
  await assert.rejects(x.authority.deliverPrivate(lease,template),/NOTICE_AUTHORITY/);
  await assert.rejects(x.authority.releaseExpo(lease),/NOTICE_AUTHORITY/);
});

test('live authority binds a single Expo checkout, persists tickets and refuses replay',async t=>{
  const x=await authorityFixture(t);
  const {authority,ledger,state,settings}=x;
  assert.throws(()=>createNoticeAuthority({...settings,interlock:null}),/NOTICE_AUTHORITY/);
  assert.deepEqual(await x.run(),{accepted:1});
  assert.deepEqual(await x.run(),{duplicate:1});
  assert.equal(x.sent.length,1);
  assert.equal(ledger.prepare('SELECT ticket FROM plan_notice_tickets').get().ticket,'ticket-0');
  const proof=ledger.prepare('SELECT proof FROM plan_notice_grants').get().proof;
  assert.ok(!proof.includes('ExpoPushToken'));
  const lease=state.leases[0];
  await assert.rejects(authority.checkout(lease),/NOTICE_AUTHORITY/);
  await assert.rejects(authority.releaseExpo(lease),/NOTICE_AUTHORITY/);
  await assert.rejects(authority.storeExpoTickets(lease,[{outcome:'accepted',ticket:'repeat'}]),/NOTICE_AUTHORITY/);
  await assert.rejects(authority.storeExpoTickets({...lease,nonce:'0'.repeat(32)},[]),/NOTICE_AUTHORITY/);
  const {attempt}=JSON.parse(proof);
  for(const delta of [{daysLate:1},{streak:3},{nonce:'z'},{role:'admin'}]){
    await assert.rejects(authority.authorize({...attempt,...delta},null,'active'),/NOTICE_AUTHORITY/);
  }
  state.poll=()=>Response.json({data:{'ticket-0':{status:'error',details:{error:'DeviceNotRegistered'}}}});
  assert.deepEqual(await x.reconcile(),{ok:0,failed:0,invalid:1,pending:0});
  assert.deepEqual(await x.reconcile(),{ok:0,failed:0,invalid:1,pending:0});
  assert.equal(x.polls.length,1);
  await assert.rejects(authority.authorize(JSON.parse(proof).attempt,null,'active'),/NOTICE_AUTHORITY/);
});

test('live authority requires complete historical holds, a primary fence and a live lock even in preview',async t=>{
  const x=await authorityFixture(t,{mode:'preview'});
  const {authority,state,request}=x;
  assert.deepEqual(await x.run(),{eligible:1});
  assert.equal((await authority.history(request)).history.expected,0);
  state.locked=false;
  await assert.rejects(authority.history(request),/NOTICE_AUTHORITY/);
  state.locked=true;
  for(const denial of [{deliveryExclusive:false},{legacyFenced:false},{expires:1},{request:{}}]){
    state.denials=denial;
    await assert.rejects(authority.history(request),/NOTICE_AUTHORITY/);
  }
  state.denials={};
  state.holds=[{reserve:create.reserve,channel:'push',slot:'day/'+request.day}];
  await assert.rejects(authority.history(request),/NOTICE_AUTHORITY/);
  state.slots=[{...state.holds[0],actor:null,target:null,outcome:'uncertain'}];
  assert.deepEqual(await x.run(),{skipped:1});
  assert.equal(x.sent.length,0);
});

for(const [cause,beforeCheckout] of Object.entries({
  account:({src})=>{src.live.enabled=false;},
  preference:({src})=>src.sql.exec('UPDATE notification_preferences SET push_enabled=0'),
  endpoint:({devices})=>{devices[0].version='v2';},
  optout:({state})=>{state.denials.suppressed=true;},
  ownership:({state})=>{state.denials.ownershipVerified=false;},
  fence:({state})=>{state.locked=false;},
  policy:({x})=>createNoticeImporter(x.options).revoke(x.recipient,'push',3),
}))test('live authority stops before transport on checkout change: '+cause,async t=>{
  const x=await authorityFixture(t,{beforeCheckout});
  assert.deepEqual(await x.run(),{uncertain:1});
  assert.equal(x.sent.length,0);
  assert.equal(x.ledger.prepare('SELECT count(*) n FROM plan_notice_checkouts').get().n,0);
});

test('live authority suppresses missing private delivery and refuses duplicate submission',async t=>{
  const x=await authorityFixture(t,{email:true});
  assert.deepEqual(await x.run(0),{accepted:1});
  assert.equal(x.sent.length,0);
  const [{lease,template}]=x.state.deliveries;
  assert.equal(template,'overdue');
  await assert.rejects(x.authority.deliverPrivate(lease,template),/NOTICE_AUTHORITY/);
  assert.equal(x.state.deliveries.length,1);
  const updated=createNoticeAuthority({...x.settings,delivery:undefined});
  const {proof}=x.state.deliveries[0];
  await assert.rejects(updated.authorize(proof.attempt,null,'active'),/NOTICE_AUTHORITY/);
});

test('endpoint keys are stable across version changes and reject duplicate Expo aliases',()=>{
  const key=opaque('test-vault'),a={org,actor,channel:'push'};
  const r={kind:'expo',ref:'endpoint',version:'1',address:'ExpoPushToken[synthetic]'};
  const before=noticeEndpoints(key,a,[r]);
  const after=noticeEndpoints(key,a,[{...r,version:'2'}]);
  assert.equal(before.target,after.target);
  assert.deepEqual(before.contacts,after.contacts);
  const second=noticeEndpoints(key,{...a,actor:randomUUID()},[{...r,address:'ExponentPushToken[synthetic]'},
    {...r,address:'ExpoPushToken[other]',ref:'another'}]);
  assert.notEqual(before.target,second.target);
  assert.equal(before.contacts[0],second.contacts[0]);
  const endpoint='https://example.invalid/push/fixture';
  const web=version=>({kind:'web',version,ref:createHash('sha256').update(endpoint).digest('hex'),
    address:JSON.stringify({endpoint,keys:{auth:version}})});
  assert.deepEqual(noticeEndpoints(key,a,[web('1')]).contacts,noticeEndpoints(key,a,[web('2')]).contacts);
  assert.throws(()=>noticeEndpoints(key,a,[web('1'),web('2')]),/NOTICE_AUTHORITY/);
  assert.throws(()=>noticeEndpoints(key,a,[{...web('1'),ref:opaque('mismatch')}]),/NOTICE_AUTHORITY/);
  assert.notEqual(before.endpointSet,after.endpointSet);
  assert.throws(()=>noticeEndpoints(key,a,[r,{...r,address:'ExponentPushToken[synthetic]'}]),/NOTICE_AUTHORITY/);
});

for(const [cause,beforeRelease] of Object.entries({
  revoked:({src})=>src.sql.exec('UPDATE notification_preferences SET push_enabled=0'),
  reassigned:({devices})=>{devices[0].version='v2';},
  lostLease:({state})=>{state.denials.leaseHeld=false;},
  suppressed:({state})=>{state.denials.suppressed=true;},
})){
  test('a change after checkout withholds Expo tokens and prevents replay: '+cause,async t=>{
    const x=await authorityFixture(t,{beforeRelease});
    assert.deepEqual(await x.run(),{uncertain:1});
    if(cause==='revoked')await assert.rejects(x.run(),/NOTICE_JOB/);
    else assert.deepEqual(await x.run(),cause==='suppressed'?{skipped:1}:{duplicate:1});
    assert.equal(x.sent.length,0);
    assert.equal(x.ledger.prepare('SELECT count(*) n FROM plan_notice_checkouts').get().n,1);
    assert.equal(x.ledger.prepare('SELECT count(*) n FROM plan_notice_submissions').get().n,0);
  });
}

test('authority revokes only the failed Expo endpoint version and never resends its consumed claim',async t=>{
  const x=await authorityFixture(t,{reply:()=>Response.json({data:[{status:'error',details:{error:'DeviceNotRegistered'}}]})});
  assert.deepEqual(await x.run(),{declined:1});
  const proof=JSON.parse(x.ledger.prepare('SELECT proof FROM plan_notice_grants').get().proof);
  await assert.rejects(x.authority.authorize(proof.attempt,null,'active'),/NOTICE_AUTHORITY/);
  x.devices[0].version='v2';
  const next=await x.authority.authorize(proof.attempt,null,'active');
  assert.notEqual(next.endpointSet,proof.endpointSet);
  assert.deepEqual(await x.run(),{duplicate:1});
  assert.equal(x.sent.length,1);
});

test('authority stops an unverified import before any policy is written',async t=>{
  const x=await authorityFixture(t);
  const {verifyNoticeImport,resolveTarget}=x.authority;
  for(const refusal of [{optoutsVerified:false},{importExclusive:false},{preferences:0},{policyCutover:false}]){
    x.state.denials=refusal;
    await rejected(x.refresh(3,{verifyNoticeImport,resolveTarget}));
    assert.equal(x.inspect('push').policyRevision,2);
  }
});

test('compact authority revalidates the live generation after renewal and a status change',async t=>{
  let serial=0;
  const x=await authorityFixture(t,{compact:true,reply:()=>Response.json({data:[{status:'ok',id:'ticket-'+(++serial)}]})});
  const active=()=>x.sql.prepare("SELECT gen,payload FROM bt_compact_links JOIN bt_generations USING(gen) WHERE state='active'").get();
  const first=active();
  const {opts}=x.x,{db,pilot}=opts;
  const loader=createD1Source({...opts,directory:createAccountDirectory(opts),renewFrom:first.gen});
  await loader.preflight({org,site,baseline:pilot.baseline,operation:'authorize',nonce:randomUUID().replaceAll('-','')});
  const coordinator=createPlanCoordinator({db,source:loader});
  const grant={gen:first.gen,actors:pilot.admissions.map(a=>a.actor)};
  const writer={verifyFence:coordinator.verifyFence,
    withExclusive:(scope,fn)=>coordinator.withExclusive(scope,fn,grant)};
  await createPlanPublisher({db,loader,writer}).publishSite(org,site);
  const renewal=active();
  assert.notEqual(renewal.gen,first.gen);
  assert.equal(renewal.payload,first.payload);
  assert.deepEqual(await x.run(),{accepted:1});
  assert.deepEqual(await x.run(),{duplicate:1});
  const operation=randomUUID();
  assert.equal((await x.x.cmd.changeReserveStatus(req,{...status,operation})).refresh,'published');
  const next=active();
  assert.notEqual(next.gen,renewal.gen);
  assert.notEqual(next.payload,renewal.payload);
  assert.deepEqual(await x.run(),{});
  await x.worker.scheduled({cron:'* * * * *',scheduledTime:Date.now()});
  const i=x.jobs.findIndex(j=>j.operation===operation&&j.route===x.jobs[1].route);
  assert.ok(i>=0);
  assert.deepEqual(await x.run(i),{accepted:1});
  assert.deepEqual(await x.run(i),{duplicate:1});
  assert.deepEqual(x.sql.prepare("SELECT kind,gen FROM bt_notice_claims ORDER BY revision").all().map(row=>({...row})),
    [{kind:'overdue',gen:renewal.gen},{kind:'status',gen:next.gen}]);
  assert.equal(x.sent.length,2);
  assert.equal(x.ledger.prepare('SELECT count(*) n FROM plan_notice_tickets').get().n,2);
  x.state.poll=({body})=>Response.json({data:{[JSON.parse(body).ids[0]]:{status:'ok'}}});
  for(const lease of x.state.leases)assert.deepEqual(await x.reconcile(lease.claim),{ok:1,failed:0,invalid:0,pending:0});
  assert.deepEqual(x.polls.map(r=>JSON.parse(r.body)),[{ids:['ticket-1']},{ids:['ticket-2']}]);
  assert.deepEqual(await x.run(i),{duplicate:1});
  assert.equal(x.sent.length,2);
  assert.deepEqual(x.sql.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('private receipt lookup checks scope, keeps missing tickets pending and cannot resubmit',async t=>{
  const x=await authorityFixture(t,{compact:true});
  assert.deepEqual(await x.run(),{accepted:1});
  for(const change of [{org:randomUUID()},{site:'another'},{baseline:randomUUID()},{expoAccessToken:undefined}]){
    await assert.rejects(x.reconcile(undefined,change),/^Error: NOTICE_RECEIPTS$/);
  }
  await assert.rejects(x.reconcile(randomUUID()),/NOTICE_RECEIPTS/);
  assert.equal(x.polls.length,0);
  x.state.poll=()=>Response.json({data:{}});
  assert.deepEqual(await x.reconcile(),{ok:0,failed:0,invalid:0,pending:1});
  const [init]=x.polls;
  assert.equal(init.redirect,'manual');
  assert.equal(init.headers.authorization,'Bearer synthetic');
  assert.deepEqual(JSON.parse(init.body),{ids:['ticket-0']});
  x.state.poll=()=>Response.json({data:{'ticket-0':{status:'error',details:{error:'InvalidCredentials'}}}});
  assert.deepEqual(await x.reconcile(),{ok:0,failed:1,invalid:0,pending:0});
  assert.deepEqual(await x.reconcile(),{ok:0,failed:1,invalid:0,pending:0});
  assert.equal(x.polls.length,2);
  assert.deepEqual(await x.run(),{duplicate:1});
  assert.equal(x.sent.length,1);
});

test('unexpected Expo receipts and ambiguous replies cannot create confirmation or revoke the device',async t=>{
  const x=await authorityFixture(t);
  assert.deepEqual(await x.run(),{accepted:1});
  for(const response of [
    ()=>Promise.reject(Error('synthetic secret')),
    ()=>Response.json({data:{}},{status:503}),
    ()=>Response.json({data:{'ticket-0':{status:'ok'}},errors:[{}]}),
    ()=>Response.json({data:{other:{status:'ok'}}}),
    ()=>Response.json({data:{'ticket-0':{status:'ok',details:{error:'DeviceNotRegistered'}}}}),
    ()=>Response.json({data:{'ticket-0':{status:'error'}}}),
    ()=>new Response('{"data":{"ticket-0":{"status":"error","status":"ok"}}}',{headers:{'content-type':'application/json'}}),
    ()=>Response.json({data:{'ticket-0':{status:'error',message:'x'.repeat(65536)}}}),
  ]){
    x.state.poll=response;
    await assert.rejects(x.reconcile(),e=>e.message==='NOTICE_RECEIPTS'&&!e.cause);
  }
  assert.equal(x.ledger.prepare('SELECT count(*) n FROM plan_notice_receipts').get().n,0);
  assert.deepEqual(await x.run(),{duplicate:1});
  assert.equal(x.sent.length,1);
});

test('receipt polling uses only missing tickets and a conflicting terminal result is immutable',async t=>{
  const x=await authorityFixture(t,{compact:true,deviceCount:2});
  assert.deepEqual(await x.run(),{accepted:1});
  x.state.poll=()=>Response.json({data:{'ticket-1':{status:'ok'}}});
  assert.deepEqual(await x.reconcile(),{ok:1,failed:0,invalid:0,pending:1});
  x.state.poll=()=>{
    x.ledger.exec("INSERT INTO plan_notice_receipts VALUES('ticket-0','DeviceNotRegistered')");
    return Response.json({data:{'ticket-0':{status:'ok'}}});
  };
  await assert.rejects(x.reconcile(),/NOTICE_RECEIPTS/);
  assert.deepEqual(await x.reconcile(),{ok:1,failed:0,invalid:1,pending:0});
  assert.deepEqual(x.polls.map(r=>JSON.parse(r.body)),[{ids:['ticket-0','ticket-1']},{ids:['ticket-0']}]);
  assert.equal(x.sent.length,1);
});

import {noticeRpc} from './plan-notice-authority-runtime-v3.mjs';

test('private RPC isolates both primary logins and never grants operator or transport access to preview',async t=>{
  const x=await authorityFixture(t,{mode:'preview'});
  const {org,site,baseline,noticeRecipients,noticeQueueName}=x.pilot;
  const raw={org,site,baseline,noticeRecipients,noticeQueueName,mode:'preview',expo:'standard',overdue:'individual'};
  const env={PLAN_NOTICE_PILOT:JSON.stringify(raw),PLAN_NOTICES_V3_MODE:'preview',
    PLAN_NOTICE_COMPANY_KEY:opaque('company'),PLAN_NOTICE_ENDPOINT_KEY:x.settings.endpointKey,
    PLAN_NOTICE_ACCOUNTS:{connectionString:'postgresql://accounts.invalid/primary'},
    PLAN_NOTICE_VAULT:{connectionString:'postgresql://ledger.invalid/primary'},
    PLAN_DB:x.settings.db,PLAN_NOTICE_INTERLOCK:x.settings.interlock};
  let opened=0,closed=0;
  class Pool {
    constructor({connectionString}){
      this.real=connectionString===env.PLAN_NOTICE_ACCOUNTS.connectionString?x.settings.pool:x.settings.vault;
      opened++;
    }
    connect(){return this.real.connect();}
    async end(){closed++;}
  }
  assert.equal((await noticeRpc(Pool,env,'history',[x.request])).history.expected,0);
  assert.equal(opened,2);
  assert.equal(closed,2);
  for(const name of ['checkout','releaseExpo','verifyNoticeImport','resolveTarget','deliverPrivate','storeExpoTickets','__proto__','fetch'])
    await assert.rejects(noticeRpc(Pool,env,name,[x.request]),/NOTICE_AUTHORITY/);
  for(const settings of [{PLAN_NOTICE_QUEUE_KEY:opaque('queue')},{PLAN_NOTICE_EXPO_TOKEN:'test'},
    {PLAN_NOTICE_INTERLOCK:null},{PLAN_NOTICE_ENDPOINT_KEY:env.PLAN_NOTICE_COMPANY_KEY},
    {PLAN_NOTICE_VAULT:env.PLAN_NOTICE_ACCOUNTS}])
    await assert.rejects(noticeRpc(Pool,{...env,...settings},'history',[x.request]),/NOTICE_AUTHORITY/);
  assert.equal(opened,2);
  x.state.locked=false;
  await assert.rejects(noticeRpc(Pool,env,'history',[x.request]),/NOTICE_AUTHORITY/);
  assert.equal(opened,4);
  assert.equal(closed,opened);
});

for(const denyAt of [1,2,3,4])test('independent notice journal gates each handoff stage '+denyAt,async t=>{
  const x=await authorityFixture(t,{journalMode:'independent-v1',vaultOnly:true});
  x.state.denyAt=denyAt;
  const response=await x.run().catch(()=>null);
  const calls=x.state.witnesses;
  assert.equal(calls.length,Math.min(3,denyAt));
  for(const a of calls)assert.deepEqual(a,calls[0]);
  for(const [i,name] of ['grants','checkouts','submissions'].entries()){
    assert.equal(x.ledger.prepare('SELECT count(*) n FROM plan_notice_'+name).get().n,Number(i+1<denyAt));
  }
  assert.equal(x.sent.length,0);
  assert.equal(x.state.deliveries.length,Number(denyAt===4));
  if(denyAt===4)assert.deepEqual(response,{accepted:1});
});
