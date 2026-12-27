import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {actor,org,site,fixture,create,req,token} from './plan-d1-fixture.mjs';
import {createNoticeImporter} from './plan-notice-import-v3.mjs';
import {createPlanNotifier} from './plan-reminders-v3.mjs';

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
  sql.exec(`CREATE TABLE chantiers(id,organization_id,deleted_at);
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
  add('chantiers',site,org,null);
  add('companies',company,label,org);
  function member(a) {
    add('organization_memberships',a,org,company,'active','conducteur','5');
    add('profiles',a,org,company,'conducteur',' Test@Example.Invalid ');
    sql.prepare('INSERT INTO notification_preferences(user_id,organization_id) VALUES(?,?)').run(a,org);
    add('push_tokens',a,org,1,'never-copy-a-push-token');
  }
  member(actor);
  const releases=[];
  const pool={async connect(){
    let reading=false;
    return {
      async query(q,params=[]) {
        if(q==='BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'){reading=true;return {};}
        assert.ok(reading);
        if(q==='SET LOCAL row_security=off')return {};
        if(['COMMIT','ROLLBACK'].includes(q))return {command:q};
        assert.match(q,/^SELECT /);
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
        for(const row of rows)for(const k of [...flags,'email_available','push_available'])
          if(row[k]===1||row[k]===0)row[k]=!!row[k];
        return {rows};
      },
      release(discard){releases.push(discard);},
    };
  }};
  return {sql,pool,releases,add,member};
}

async function setup(t) {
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
  const added=await x.cmd.createReserve(req,{...create,operation:randomUUID(),
    fields:{...create.fields,company:label.toUpperCase(),deadline:'2020-01-01'}});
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
  return {sql,src,options,inspect,preview,refresh,resolved,expected};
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
