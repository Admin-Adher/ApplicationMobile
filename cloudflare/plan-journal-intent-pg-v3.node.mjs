import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,unlinkSync} from 'node:fs';
import {randomUUID,generateKeySync,createHash,randomBytes} from 'node:crypto';
import {createServer} from 'node:net';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {createPostgresPlanIntentStore,postgresPlanIntentStorage} from './plan-journal-intent-pg-v3.mjs';
import {createPrivateJournal} from './plan-journal-private-v3.mjs';
import {privateJournalClient} from './plan-journal-channel-v3.mjs';
import {actor,org,site,req} from './plan-d1-fixture.mjs';
import {setupReplay} from './plan-journal-replay-fixture.mjs';
import {stores} from './plan-journal-transition-fixture.mjs';
import {createPlanService} from './plan-service-v3.mjs';

const sql=readFileSync(new URL('./plan-validation-journal-v3.postgres.sql',import.meta.url),'utf8');
const apiSql=readFileSync(new URL('./plan-journal-api-v3.postgres.sql',import.meta.url),'utf8');
const inspectSql=readFileSync(new URL('./plan-journal-inspect-v3.postgres.sql',import.meta.url),'utf8');
const storeSql=readFileSync(new URL('./plan-journal-intent-pg-v3.postgres.sql',import.meta.url),'utf8');
const signature='plan_intent_api_v3.entry(uuid,text,uuid,text,text,bytea,text)';
const nonce=()=>randomBytes(16).toString('hex');
const digest=text=>createHash('sha256').update(text).digest('hex');
const signal=()=>AbortSignal.timeout(4500);
const frame=n=>Buffer.concat([Buffer.from('bt-intent-1:'),randomBytes(n)]);
const veto=(p,code='55000')=>assert.rejects(p,{code});
const closed=p=>assert.rejects(p,{message:'PLAN_JOURNAL_CLOSED'});

test('one private storage function, no grants or policies in migration',()=>{
  const statements=storeSql.replace(/--[^\n]*/g,'');
  assert.doesNotMatch(statements,/\bgrant\s+|create\s+(?:role|policy)|alter\s+role/i);
  assert.equal(statements.match(/create function/ig)?.length,1);
});
const bin=process.env.PLAN_TEST_PG_BIN;
const require=createRequire(import.meta.url);
let pg;
try { pg=require('pg'); } catch {}
test('encrypted intents and receipts on an isolated PostgreSQL primary',
  {skip:(!bin||!pg)&&'Requires PLAN_TEST_PG_BIN and pg'},async t=>{
  // Loopback only. Generate a fresh credential for this local disposable cluster.
  const dir=mkdtempSync(join(tmpdir(),'plan-journal-'));
  const data=join(dir,'pg');
  const run=(cmd,args)=>{
    const r=spawnSync(join(bin,cmd),args,{encoding:'utf8',timeout:20000,env:{LC_ALL:'C'}});
    if(r.status!==0&&args.includes('start'))throw Error(readFileSync(join(dir,'server.log'),'utf8'));
    assert.equal(r.status,0,r.error?.message??r.stderr);
  };
  const clients=[];let started=false,db;
  t.after(async()=>{
    try{await Promise.allSettled([...clients,db].filter(Boolean).map(c=>c.end()));}
    finally{
      if(started)run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);
      rmSync(dir,{recursive:true,force:true});
    }
  });
  const password=randomUUID(), file=join(dir,'password');
  writeFileSync(file,password+'\n',{mode:0o600});
  run('initdb',['-D',data,'--username=postgres','--auth-local=reject','--auth-host=scram-sha-256',
    '--no-locale','--encoding=UTF8','--no-sync','--pwfile='+file]);
  unlinkSync(file);
  const probe=createServer();
  const port=await new Promise((ok,no)=>probe.once('error',no).listen(0,'127.0.0.1',()=>ok(probe.address().port)));
  await new Promise(ok=>probe.close(ok));
  run('pg_ctl',['-D',data,'-l',join(dir,'server.log'),'-o',"-h 127.0.0.1 -k '' -p "+port,'-w','start']);
  started=true;
  db=new pg.Client({host:'127.0.0.1',port,database:'postgres',user:'postgres',password,ssl:false});
  await db.connect();
  const connect=async user=>{
    const c=new pg.Client({host:'127.0.0.1',port,database:'postgres',user,password,ssl:false});
    await c.connect();clients.push(c);return c;
  };
  const epochSql=readFileSync(new URL('./plan-fence-epoch-v3.postgres.sql',import.meta.url),'utf8');
  const {createJournalControl,commandDigest}=await import('./plan-journal-control-v3.mjs');
  await db.query(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema private; create schema auth;
    create table private.plan_v3_fence(singleton boolean primary key,org uuid,site text,drain_org uuid);
    create table private.plan_v3_authority(singleton boolean primary key,org uuid,site text,d1_baseline uuid);
    insert into private.plan_v3_fence(singleton) values(true);
    insert into private.plan_v3_authority(singleton) values(true);
    create table private.synthetic_exclusion(ready boolean);
    insert into private.synthetic_exclusion values(true);
    create function private.plan_v3_d1_locked(uuid,text,uuid) returns boolean language sql as
      'select ready from private.synthetic_exclusion';
    create table private.plan_v3_receipts(nonce text primary key);
    create table private.plan_v3_creations(operation text primary key);
    create table public.reserve_outbox_operations(operation_id text primary key);
    create table public.site_plan_progress_operations(id uuid primary key);
    create table private.plan_notice_grants(claim uuid primary key);
    create table private.plan_notice_checkouts(claim uuid primary key);
    create table private.plan_notice_submissions(claim uuid primary key);
    create table public.notification_preferences(actor uuid primary key,subscribed boolean);
    create table private.platform_admins(user_id uuid,status text);
    create table auth.users(id uuid primary key,role text,confirmed_at timestamptz,deleted_at timestamptz,
      is_anonymous boolean,banned_until timestamptz);
    create table public.organization_memberships(organization_id uuid,user_id uuid,role text,role_version bigint,
      company_id text,permissions_override jsonb,status text,is_primary boolean,updated_at timestamptz);
    create table public.profiles(id uuid,organization_id uuid,role text,company_id text,permissions_override jsonb);
    create table private.plan_v3_live_pins(org uuid,site text,baseline uuid,actor uuid,reader regrole,
      role text,role_version bigint,company_id text,permissions_override jsonb,revoked boolean,
      approved_at timestamptz,approved_until timestamptz);
    create table private.plan_v3_publication_approvals(like private.plan_v3_live_pins);
    begin;${epochSql}commit;
  `);
  const {scope,epoch,operation,input,kind,prior,pilot,target,source}=await stores(t);
  const admin=db;
  const roles=['journal_reader','journal_authorizer','journal_projector','intent_storage','wrong_storage'];
  const auth='uuid,text,uuid,text,uuid,text,text,bigint,text';
  const signatures=['read(uuid,text,text)','authorize('+auth+')','project('+auth+',uuid,text)']
    .map(s=>'plan_journal_api_v3.plan_v3_journal_'+s);
  await db.query('begin;'+sql+apiSql+inspectSql+'commit;');
  await db.query('update private.plan_v3_fence set org=$1,site=$2',[org,site]);
  await veto(db.query('begin;'+storeSql+'commit;'));
  await db.query('rollback;update private.plan_v3_fence set org=null,site=null');
  await db.query('begin;'+storeSql+'commit;');
  for(const name of roles)await db.query("create role "+name+" login noinherit password '"+password+"'");
  for(const name of [...roles,'anon','authenticated','service_role']){
    const r=await db.query(`select has_schema_privilege($1,'plan_intent_api_v3','USAGE') u,
      has_function_privilege($1,$2,'EXECUTE') e,
      exists(select from pg_class c where c.oid in ('private.plan_intent_scopes_v3'::regclass,
        'private.plan_intent_records_v3'::regclass) and (not c.relrowsecurity or
        has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') or
        exists(select from pg_policy p where p.polrelid=c.oid))) t`,[name,signature]);
    assert.deepEqual(r.rows,[{u:false,e:false,t:false}]);
  }
  for(const [i,s] of signatures.entries())await db.query('grant usage on schema plan_journal_api_v3 to '+roles[i]+
    ';grant execute on function '+s+' to '+roles[i]);
  await db.query('grant usage on schema plan_intent_api_v3 to intent_storage,wrong_storage;grant execute on function '+
    signature+' to intent_storage,wrong_storage');
  const [reader,writer,projector,store,wrong]=await Promise.all(roles.map(connect));
  const pool=new pg.Pool({host:'127.0.0.1',port,database:'postgres',user:'intent_storage',
    password,ssl:false,max:4,connectionTimeoutMillis:1000});
  clients.push(pool);
  const raw=async(c,mode,key,value=null,args=[org,site,epoch])=>{
    const challenge=nonce();
    const r=await c.query('select plan_intent_api_v3.entry($1,$2,$3,$4,$5,$6,$7) as proof',
      [...args,mode,key,value,challenge]);
    assert.equal(r.rows[0].proof.challenge,challenge);
    return r.rows[0].proof.value;
  };
  const count=()=>raw(store,'count','intent:');
  await veto(count());
  const baseArgs=[org,site,epoch];
  await admin.query('update private.plan_v3_fence set org=$1,site=$2',[org,site]);
  await admin.query('update private.plan_v3_authority set org=$1,site=$2,d1_baseline=$3',baseArgs);
  await admin.query(`insert into private.plan_v3_journal_scopes(org,site,epoch,fence_epoch,reader,authorizer,projector)
      select $1,$2,$3,installation::text||'/'||revision::text,'journal_reader','journal_authorizer','journal_projector'
      from private.plan_fence_epoch_v3`,baseArgs);
  await admin.query('insert into private.plan_v3_journal_projections(org,site,epoch,revision,generation,digest) values($1,$2,$3,0,$4,$5)',
      [...baseArgs,prior.head.generation,prior.head.digest]);
  await admin.query("insert into auth.users values($1,'authenticated',now(),null,false,null)",[actor]);
  await admin.query("insert into public.organization_memberships values($1,$2,'conducteur',5,null,'{}','active',true,now())",[org,actor]);
  await admin.query("insert into public.profiles values ($1,$2,'conducteur',null,'{}')",[actor,org]);
  await admin.query(`insert into private.plan_v3_live_pins values($1,$2,$3,$4,'anon','conducteur',5,null,
    '{}',false,now(),now()+interval '1 hour')`,[...baseArgs,actor]);
  await admin.query(`insert into private.plan_v3_publication_approvals values($1,$2,$3,$4,'authenticated','conducteur',5,null,
    '{}',false,now(),now()+interval '1 hour')`,[...baseArgs,actor]);
  await veto(count());
  const cap=120000;
  await db.query("insert into private.plan_intent_scopes_v3 values($1,$2,$3,'intent_storage',3,$4)",[...baseArgs,cap]);
  assert.equal(await count(),0);
  await t.test('independent login, enrollment, direct privileges, issuer and lock order',async()=>{
    for(const c of [reader,writer,projector])await veto(raw(c,'count','intent:'),'42501');
    await veto(raw(wrong,'count','intent:'));
    await veto(raw(store,'count','intent:',null,[org,'other',epoch]));
    await veto(store.query('select * from private.plan_intent_records_v3'),'42501');
    await veto(store.query('select plan_journal_api_v3.plan_v3_journal_read($1,$2,$3)',[org,site,nonce()]),'42501');
    await db.query('set role intent_storage');await veto(raw(db,'count','intent:'));await db.query('reset role');
    await store.query('begin read only');await veto(count());await store.query('rollback');
    await db.query("alter role intent_storage valid until '2001-01-01'");
    await veto(count());await db.query("alter role intent_storage valid until 'infinity'");
    await db.query('grant select(ciphertext) on private.plan_intent_records_v3 to intent_storage');
    await veto(count());await db.query('revoke select(ciphertext) on private.plan_intent_records_v3 from intent_storage');
    await db.query('grant execute on function '+signatures[0]+' to intent_storage');
    await veto(count());await db.query('revoke execute on function '+signatures[0]+' from intent_storage');
    await db.query('grant wrong_storage to intent_storage');
    await veto(count());await db.query('revoke wrong_storage from intent_storage');
    await db.query('create policy bad on private.plan_intent_records_v3 using(false)');
    await veto(count());await db.query('drop policy bad on private.plan_intent_records_v3');
    await db.query('alter table private.plan_intent_records_v3 disable trigger bt_intent_rows');
    await veto(count());await db.query('alter table private.plan_intent_records_v3 enable always trigger bt_intent_rows');
    await db.query('create schema net;grant usage on schema net to public');
    assert.equal(await count(),0);
    await db.query('create table net.synthetic(id integer);grant select(id) on net.synthetic to public');
    await veto(count());await db.query('revoke select(id) on net.synthetic from public');
    await db.query('begin;select * from private.plan_intent_scopes_v3 for update');
    await veto(count(),'55P03');await db.query('rollback');
    assert.equal(await count(),0);
  });
  const settings={pool,readPool:reader,scope,key:generateKeySync('aes',{length:256}),maxOperations:100,ttlMs:90000};
  const vault=createPostgresPlanIntentStore(settings);
  const ref={...scope,operation},head=prior.head;
  const entry={...ref,actor,kind,requestHash:commandDigest(scope,actor,kind,input),previous:head.generation,
    priorDigest:head.digest,expectedRevision:'0',intentNonce:nonce(),inputJson:JSON.stringify(input)};
  const key='intent:'+digest(operation);
  await t.test('bound parameters, canonical framing, transaction rollback and one permit under concurrency',async()=>{
    const storage=postgresPlanIntentStorage(settings);
    await closed(storage.transaction(async tx=>{
      assert.equal(await tx.get(key),null);
      assert.equal(await tx.count('intent:'),0);
      assert.ok(await tx.create(key,randomBytes(32).toString('base64')));
      throw Error('rollback');
    },signal()));
    assert.equal(await count(),0);
    for(const [mode,name,value] of [['delete',key],['list',key],['count','grant:'],['get',key,frame(32)],
      ['create','bad',frame(32)],['create',key,Buffer.from(entry.inputJson)],['create',key,frame(28)],
      ['create',key,frame(1048605)],['create',key.replace('intent','grant'),frame(40)]])
      await veto(raw(store,mode,name,value));
    await store.query('begin;set local synchronous_commit=off');
    await veto(raw(store,'create',key,frame(40)));await store.query('rollback');
    const admissions=await Promise.allSettled([vault.port.record(entry,signal()),vault.port.record(entry,signal())]);
    assert.equal(admissions.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(await count(),1);
    assert.equal(await vault.readCommand(ref),JSON.stringify({actor,kind,input}));
    await veto(raw(store,'create',key,frame(40)));
    const copy=await db.query('select token,ciphertext from private.plan_intent_records_v3');
    assert.equal(copy.rows[0].token,digest(operation));
    for(const text of [operation,actor,input.fields.title,entry.requestHash,entry.intentNonce])
      assert.ok(!copy.rows[0].ciphertext.includes(text));
  });
  await t.test('the original three roles and the fourth storage login independently seal a complete projection',async()=>{
    const copy=setupReplay(t,{scope,prior,pilot,target,source},{reader,writer,projector});
    const origin='https://controller-integration.vercel.app',secret=()=>randomBytes(32).toString('hex');
    const channel={origin,digest:digest(origin),ingress:secret(),writer:secret(),fence:secret()};
    const endpoint=createPrivateJournal({...settings,pilot,channel,storePool:pool,db:target.opts.db,projectPool:projector,
      checkpoint:copy.options});
    const calls=[];
    const link=role=>privateJournalClient({origin,digest:channel.digest,scope,role,key:channel[role],protection:nonce()},
      async(url,init)=>{calls.push(init.headers['x-bt-call']);return endpoint(new Request(url,init));});
    const projection=link('writer');
    const journal=createJournalControl({pilot,readPool:reader,authorizePool:writer,projection});
    const service=createPlanService({...target.opts,pilot,journal});
    const outcome=await service.commands.createReserve(req,input,actor);
    assert.equal(outcome.refresh,'published');
    assert.equal(copy.state.promoted,1);
    const checkpoint=copy.state.current;
    const remote=await link('ingress').receipt({...ref,challenge:nonce()},signal());
    assert.equal(remote.digest,checkpoint.head.digest);
    assert.deepEqual(calls,['approveTiming','confirmGeneration','receipt']);
    const restarted=createPostgresPlanIntentStore(settings);
    const r=await restarted.port.receipt({...ref,challenge:nonce()},signal());
    assert.equal(r.generation,outcome.generation);assert.equal(r.digest,checkpoint.head.digest);
    assert.equal(r.resultHash,digest(JSON.stringify(outcome.result)));
    assert.equal((await db.query('select count(*) n from private.plan_intent_records_v3')).rows[0].n,'4');
    await veto(db.query('truncate private.plan_intent_records_v3'));
    await veto(db.query('update private.plan_intent_records_v3 set ciphertext=ciphertext'));
    await veto(db.query('delete from private.plan_intent_records_v3'));
    await veto(db.query('update private.plan_intent_scopes_v3 set max_operations=5'));
  });
  await t.test('byte ceiling reserves future slots and a concurrent race cannot exceed the operation limit',async()=>{
    const spent=Number((await db.query('select sum(charge) n from private.plan_intent_records_v3')).rows[0].n);
    const next='intent:'+digest('next'),last=cap-spent-2*24660-32;
    await veto(raw(store,'create',next,frame(last+33+24660)));
    await raw(store,'create',next,frame(last));
    const names=['intent:'+digest('a'),'intent:'+digest('b')];
    const race=await Promise.allSettled(names.map(name=>raw(pool,'create',name,frame(32))));
    assert.equal(race.filter(v=>v.status==='fulfilled').length,1);
    assert.equal(await count(),3);
    await veto(raw(store,'create','intent:'+digest('overflow'),frame(29)));
    for(const phase of ['grant','stage','receipt']){
      const k=next.replace('intent',phase);
      await veto(raw(store,'create',k,frame(8221)));
      await raw(store,'create',k,frame(8220));
    }
    const stats=(await db.query('select sum(charge) reserved,sum(octet_length(ciphertext)) stored from private.plan_intent_records_v3')).rows[0];
    assert.equal(Number(stats.reserved),cap);assert.ok(Number(stats.stored)<=cap);
  });
  await t.test('the typed adapter rejects a forged reply before commit',async()=>{
    const released=[];
    const fake={async connect(){return {
      async query({text}){
        if(text.startsWith('BEGIN'))return {command:'BEGIN'};
        if(text.startsWith('SELECT set_config'))return {command:'SELECT'};
        assert.ok(!text.startsWith('COMMIT'));
        return {command:'SELECT',rowCount:1,rows:[{proof:{challenge:'stale',value:null,observedAt:Date.now()}}]};
      },
      release:closed=>released.push(closed),
    };}};
    const storage=postgresPlanIntentStorage({pool:fake,scope});
    await closed(storage.transaction(tx=>tx.get(key),signal()));
    assert.deepEqual(released,[true]);
  });
  await t.test('fence drift or scope revocation rejects old ciphertext',async()=>{
    await db.query('update private.plan_v3_fence set site=site');
    await veto(count());
    await db.query("update private.plan_v3_journal_scopes set revoked=true");
    await veto(raw(store,'get',key));
  });
});
