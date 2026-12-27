import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {actor,org,site,fixture,create,req,token} from './plan-d1-fixture.mjs';
import {createNoticeImporter} from './plan-notice-import-v3.mjs';
import {createPlanNotifier,createPrivateNotifier,suppressNoticeDestination} from './plan-reminders-v3.mjs';
import {createPrivateNoticeJobs,createPrivateNoticeRevocations} from './plan-notice-jobs-v3.mjs';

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
    CREATE TABLE organization_memberships(user_id,organization_id,company_id,status,role,role_version);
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
    add('organization_memberships',a,org,company,'active','conducteur','5');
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

async function setup(t,assigned=label.toUpperCase()) {
  const x=await fixture(t,async({inventory,opts})=>{
    inventory.sheets.companies.push({id:company,name:label,organization_id:org});
    inventory.sheets.site.company_ids=[company];
    inventory.sheets.expected.companies=1;
    opts.pilot.admissions[0].companyId=company;
    const conn=await opts.pool.connect();
    (await conn.query('select * from public.organization_memberships')).rows[0].company_id=company;
    conn.release();
  });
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

async function background(t,{role='sous_traitant',assigned=label,useReader=false,shared=false}={}) {
  const base=await setup(t,assigned);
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
async function jobFixture(t,{mode='active',reply}={}) {
  const x=await background(t);
  const jobs=[],calls=[];
  const pilot={...x.opts.pilot,privateNotices:mode,noticeJobs:mode,noticeQueueName:'synthetic'};
  const options={...x.opts,pilot,
    noticeQueue:{async send(body){jobs.push(structuredClone(body));},
      async sendBatch(messages){assert.ok(messages.length<=100);jobs.push(...messages.map(m=>structuredClone(m.body)));}},
    noticeRelay:{async fetch(req){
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
    assert.equal(method,'POST');assert.equal(url,'https://notice.internal/v3/submit');assert.equal(redirect,'error');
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
