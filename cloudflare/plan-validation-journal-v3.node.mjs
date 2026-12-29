import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,unlinkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const sql=readFileSync(new URL('./plan-validation-journal-v3.postgres.sql',import.meta.url),'utf8');
const apiSql=readFileSync(new URL('./plan-journal-api-v3.postgres.sql',import.meta.url),'utf8');
const inspectSql=readFileSync(new URL('./plan-journal-inspect-v3.postgres.sql',import.meta.url),'utf8');
const noticeSql=readFileSync(new URL('./plan-journal-notice-check-v3.postgres.sql',import.meta.url),'utf8');
test('operator notice check adds no trigger, table, write or grant',()=>{
  assert.doesNotMatch(noticeSql.replace(/--[^\n]*/g,'').replaceAll("'INSERT'","''"),
    /\b(trigger|alter|insert|delete|update|truncate|grant|drop)\b|create\s+table/i);
});

const bin=process.env.PLAN_TEST_PG_BIN;
const require=createRequire(import.meta.url);
let pg;
try { pg=require('pg'); } catch {}
test('journal admission, projection and proof against an isolated primary',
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
  const {buildPlanJournalManifest,createPlanJournalReader}=await import('./plan-journal-projection-v3.mjs');
  const {createJournalControl,createJournalProjector,commandDigest}=await import('./plan-journal-control-v3.mjs');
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
  const org=randomUUID(),site='fixture',epoch=randomUUID(),actor=randomUUID(),plan='test';
  const baseArgs=[org,site,epoch];
  const query={org,site,actor,plan,compare:false};
  const payload=JSON.stringify({visible:{actor,org,site:{id:site},plan:{id:plan}},
    service:{authority:{user_id:actor,organization_id:org,membership_status:'active'},project:site,plan}});
  const build=revision=>buildPlanJournalManifest({org,site,epoch,revision,generation:randomUUID()},[{query,payload}]);
  const first=build('0'),second=build('1'),third=build('2');
  const veto=(promise,code='55000')=>assert.rejects(promise,{code});
  const readRoles=['journal_reader','journal_authorizer','journal_projector'];
  const randomNonce=()=>randomUUID().replaceAll('-','');
  const nonce=randomNonce(),hash='f'.repeat(64),operation=randomUUID();
  const args=[...baseArgs,operation,actor,'edit',hash,'0',nonce];
  const [readFn,authFn,projectFn]=['read','authorize','project'].map(k=>'plan_journal_api_v3.plan_v3_journal_'+k);
  const authTypes='uuid,text,uuid,text,uuid,text,text,bigint,text';
  const sig=[readFn+'(uuid,text,text)',authFn+'('+authTypes+')',projectFn+'('+authTypes+',uuid,text)'];
  const call=async(c,fn,params)=>{
    const sql='select '+fn+'('+params.map((_,i)=>'$'+(i+1)).join(',')+') as proof';
    return (await c.query(sql,params)).rows[0].proof;
  };
  await t.test('installation requires parked fences and grants no access',async()=>{
    await db.query('update private.plan_v3_fence set org=$1,site=$2',[org,site]);
    await veto(db.query('begin;'+sql+'commit;'));
    await db.query('rollback;update private.plan_v3_fence set org=null,site=null');
    await db.query('begin;'+sql+noticeSql+apiSql+inspectSql+'commit;');
    for(const role of ['anon','authenticated','service_role']){
      for(const entry of sig)assert.equal((await db.query('select has_function_privilege($1,$2,\'EXECUTE\') ok',[role,entry])).rows[0].ok,false);
      for(const table of ['scopes','operations','projections']){
        const name='private.plan_v3_journal_'+table;
        assert.equal((await db.query("select has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') ok",[role,name])).rows[0].ok,false);
        assert.equal((await db.query('select count(*) n from '+name)).rows[0].n,'0');
      }
    }
    for(const [i,name] of readRoles.entries())await db.query(
      "create role "+name+" login noinherit password '"+password+"';grant usage on schema plan_journal_api_v3 to "+name+
      ';grant execute on function '+sig[i]+' to '+name);
    await db.query("create role journal_notices login noinherit password '"+password+"';"+
      'grant usage on schema private to journal_notices;'+
      'grant insert on private.plan_notice_grants,private.plan_notice_checkouts,private.plan_notice_submissions to journal_notices;'+
      'grant execute on function private.plan_v3_journal_notice_check(uuid,text,uuid,uuid,text) to journal_notices');
  });
  const reader=await connect(readRoles[0]),writer=await connect(readRoles[1]),projector=await connect(readRoles[2]);
  const rival=await connect(readRoles[1]);
  const notices=await connect('journal_notices');
  const notice=h=>call(notices,'private.plan_v3_journal_notice_check',[...baseArgs,h.generation,randomNonce()]);
  const read=(challenge=randomNonce(),name=site)=>call(reader,readFn,[org,name,challenge]);
  const authorize=(a=args,c=writer)=>call(c,authFn,a);
  const project=(a=args,h=second.head,c=projector)=>call(c,projectFn,[...a,h.generation,h.digest]);
  const inspect=(c=projector,grant=args,challenge=randomNonce())=>
    call(c,projectFn,[...grant,null,'inspect-v1:'+challenge]);
  const gate=createPlanJournalReader({minimum:first.head,pool:reader});
  const consume=(published,load)=>gate.read(query,load??(async()=>({
    manifest:published.manifest,revision:published.head.revision,generation:published.head.generation,payload
  })),new AbortController().signal);
  await t.test('no implicit activation, no direct access, no role substitution',async()=>{
    await veto(read());await veto(authorize());await veto(project());
    for(const conn of [reader,writer,projector]){
      await veto(call(conn,'private.plan_v3_journal_read',[org,site,randomNonce()]),'42501');
      const [rights]=(await conn.query("select has_schema_privilege('private','usage') as raw, count(*)::int as permitted from pg_proc where pronamespace='plan_journal_api_v3'::regnamespace and has_function_privilege(oid,'execute')")).rows;
      assert.deepEqual(rights,{raw:false,permitted:1});
      await veto(conn.query('select * from private.plan_v3_journal_operations'),'42501');
      await veto(conn.query('delete from private.plan_v3_journal_projections'),'42501');
      await veto(conn.query('insert into private.plan_v3_journal_scopes default values'),'42501');
    }
    await veto(inspect());
    const api=(await db.query("select proname from pg_proc where pronamespace='plan_journal_api_v3'::regnamespace order by proname")).rows;
    assert.deepEqual(api.map(x=>x.proname),[authFn,projectFn,readFn].map(n=>n.split('.')[1]));
    for(const [i,conn] of [reader,writer,projector].entries()){
      for(const [j,entry] of sig.entries()){
        const result=await conn.query("select has_function_privilege($1,'EXECUTE') as allowed",[entry]);
        assert.equal(result.rows[0].allowed,i===j);
      }
      await veto(call(conn,'private.plan_v3_journal_project',[...args,null,'inspect-v1:'+randomNonce()]),'42501');
    }
    await veto(call(projector,'plan_journal_api_v3.plan_v3_journal_inspect',
      [...baseArgs,operation,randomNonce()]),'42883');
    await veto(inspect(reader),'42501');await veto(inspect(writer),'42501');
    await veto(authorize(args,projector),'42501');await veto(project(args,second.head,writer),'42501');
    await db.query('set role journal_reader');
    try{await veto(call(db,readFn,[org,site,randomNonce()]));}finally{await db.query('reset role');}
  });
  const {installRenewal,exerciseRenewal}=await import('./plan-journal-renew-pg-fixture.mjs');
  await t.test('inactive renewal upgrade, no grants and explicit opt-in for each dedicated role',async()=>{
    await installRenewal(db,readRoles);
  });
  await t.test('seed and live proof use distinct baseline and generation',async()=>{
    await db.query('update private.plan_v3_fence set org=$1,site=$2',[org,site]);
    await db.query('update private.plan_v3_authority set org=$1,site=$2,d1_baseline=$3',baseArgs);
    await db.query(`insert into private.plan_v3_journal_scopes(org,site,epoch,fence_epoch,reader,authorizer,projector)
      select $1,$2,$3,installation::text||'/'||revision::text,'journal_reader','journal_authorizer','journal_projector'
      from private.plan_fence_epoch_v3`,baseArgs);
    await veto(read());
    await db.query('insert into private.plan_v3_journal_projections(org,site,epoch,revision,generation,digest) values($1,$2,$3,0,$4,$5)',
      [...baseArgs,first.head.generation,first.head.digest]);
    await veto(authorize());
    const challenge=randomNonce();
    const {observedAt,...proof}=await read(challenge);
    assert.ok(Number.isSafeInteger(observedAt));
    assert.deepEqual(proof,{...first.head,challenge});
    assert.deepEqual(await consume(first),JSON.parse(payload));
    await veto(read('X'.repeat(32)));await veto(read(randomNonce(),'wrong'));
    await reader.query('begin isolation level repeatable read');
    try{await veto(read());}finally{await reader.query('rollback');}
    await db.query('grant select on private.plan_v3_journal_operations to journal_reader');
    try{await veto(read());}finally{await db.query('revoke select on private.plan_v3_journal_operations from journal_reader');}
    await db.query("insert into auth.users values($1,'authenticated',now(),null,false,null)",[actor]);
    await db.query("insert into public.organization_memberships values($1,$2,'conducteur',1,null,'{}','active',true,now())",[org,actor]);
    await db.query("insert into public.profiles values ($1,$2,'conducteur',null,'{}')",[actor,org]);
    await db.query(`insert into private.plan_v3_live_pins values($1,$2,$3,$4,'anon','conducteur',1,null,
      '{}',false,now(),now()+interval '1 hour')`,[...baseArgs,actor]);
    await db.query("insert into private.plan_v3_publication_approvals select * from private.plan_v3_live_pins");
    await db.query("update private.plan_v3_publication_approvals set reader='authenticated'");
  });
  await t.test('stale requests, invalid privileges, expired pins and legacy operations fail closed',async()=>{
    for(const [idx,v] of [[0,randomUUID()],[1,'wrong'],[2,randomUUID()],[3,''],[4,randomUUID()],[5,'delete'],
      [5,'unknown'],[6,'INVALID'],[7,'1'],[7,'-1'],[8,null]])await veto(authorize(args.with(idx,v)));
    for(const [table,column] of [['auth.users',"banned_until=now()+interval '1 hour'"],
      ['public.organization_memberships',"status='inactive'"],['private.plan_v3_live_pins','revoked=true'],
      ['private.plan_v3_publication_approvals',"approved_until=now()"]]){
      await db.query('begin;update '+table+' set '+column+';commit');
      await veto(authorize());
      await db.query("update auth.users set banned_until=null; update public.organization_memberships set status='active';"+
        "update private.plan_v3_live_pins set revoked=false;update private.plan_v3_publication_approvals set approved_until=now()+interval '1 hour'");
    }
    for(const table of ['public.reserve_outbox_operations','private.plan_v3_creations','public.site_plan_progress_operations']){
      const id=randomUUID();await db.query('insert into '+table+' values ($1)',[id]);await veto(authorize(args.with(3,id)));
    }
    const used=randomNonce();await db.query('insert into private.plan_v3_receipts values($1)',[used]);
    await veto(authorize(args.with(8,used)));
    await veto(project());await veto(inspect());
    await veto(db.query('begin;'+inspectSql+'commit;'));
    await db.query('rollback');
  });
  await t.test('notice check protects only the dispatch transaction and never locks consent',async()=>{
    await db.query('insert into public.notification_preferences values($1,true)',[actor]);
    await veto(notice(second.head));
    await notices.query('begin');
    try {
      assert.equal(await notice(first.head),true);
      await notices.query('insert into private.plan_notice_grants values($1)',[randomUUID()]);
      await veto(authorize(),'55P03');
      await db.query("set lock_timeout='300ms';update public.notification_preferences set subscribed=false");
      assert.equal((await db.query('select subscribed from public.notification_preferences')).rows[0].subscribed,false);
    } finally {await notices.query('rollback');}
  });
  await t.test('rollback reopens only the uncommitted admission, competitors cannot cross a pending operation',async()=>{
    await writer.query('begin');
    try{
      assert.equal((await authorize()).state,'pending');
      await veto(read(),'55P03');await veto(authorize(args,rival),'55P03');
      await veto(inspect(),'55P03');
    }finally{await writer.query('rollback');}
    assert.deepEqual(await consume(first),JSON.parse(payload));
    const pending=await authorize();
    assert.deepEqual(pending,{org,site,epoch,operation,actor,kind:'edit',requestHash:hash,expectedRevision:'0',
      revision:'1',nonce,state:'pending',generation:null,digest:null});
    assert.deepEqual(await authorize(args,rival),pending);
    await veto(read());await assert.rejects(consume(first),/PLAN_JOURNAL_CLOSED/);
    await veto(notice(first.head));
    await db.query('delete from public.notification_preferences');
    await veto(authorize(args.with(3,randomUUID()).with(8,randomNonce())));
    for(const [idx,v] of [[3,randomUUID()],[4,randomUUID()],[5,'status'],[6,'e'.repeat(64)],[7,1],[8,randomNonce()]]){
      await veto(authorize(args.with(idx,v)));await veto(project(args.with(idx,v)));
    }
    await veto(project(args,first.head));
    await veto(project(args,{generation:epoch,digest:hash}));
    await veto(project(args,{generation:randomUUID(),digest:'x'}));
    await veto(read());
  });
  await t.test('projection login can inspect only the exact pending grant and predecessor on the primary',async()=>{
    const challenge=randomNonce();
    const {observedAt,...record}=await inspect(projector,args,challenge);
    assert.ok(Number.isSafeInteger(observedAt));
    assert.deepEqual(record,{grant:{org,site,epoch,operation,actor,kind:'edit',requestHash:hash,
      expectedRevision:'0',nonce},previous:first.head.generation,priorDigest:first.head.digest,challenge});
    for(const c of [reader,writer])await veto(inspect(c),'42501');
    for(const [idx,v] of [[0,randomUUID()],[1,'wrong'],[2,randomUUID()],[3,randomUUID()],
      [4,randomUUID()],[5,'status'],[6,'e'.repeat(64)],[7,1],[8,randomNonce()]]){
      await veto(inspect(projector,args.with(idx,v)));
      await veto(inspect(projector,args.with(idx,null)));
    }
    for(const malformed of [null,hash,'',challenge,'inspect-v1:','inspect-v1:'+challenge+'a',
      'inspect-v1:'+'X'.repeat(32),'inspect-v2:'+challenge,'inspect-v1:'+challenge+'\n'])
      await veto(call(projector,projectFn,[...args,null,malformed]));
    await veto(call(projector,projectFn,[...args,second.head.generation,'inspect-v1:'+challenge]));
    await veto(call(projector,projectFn,[...args,second.head.generation,null]));
    await projector.query('begin isolation level repeatable read');
    try{await veto(inspect());}finally{await projector.query('rollback');}
    await db.query('update private.plan_v3_live_pins set revoked=true');
    try{
      await veto(inspect());await veto(project());
      const rows=await db.query('select count(*) n from private.plan_v3_journal_projections');
      assert.equal(rows.rows[0].n,'1');
    }finally{await db.query('update private.plan_v3_live_pins set revoked=false');}
    assert.equal((await inspect()).grant.nonce,nonce);
    await db.query('update private.synthetic_exclusion set ready=false');
    try{await veto(inspect(),'42501');}finally{await db.query('update private.synthetic_exclusion set ready=true');}
    await veto(read());
  });
  await t.test('independent verified projection, immutable replay and rollback-resistant reader',async()=>{
    const result=await project();
    await veto(inspect());
    assert.deepEqual(result,{org,site,epoch,operation,actor,kind:'edit',requestHash:hash,expectedRevision:'0',
      revision:'1',nonce,state:'projected',generation:second.head.generation,digest:second.head.digest});
    assert.deepEqual(await project(),result);assert.deepEqual(await authorize(),result);
    await veto(notice(first.head));assert.equal(await notice(second.head),true);
    await veto(project(args,third.head));
    await veto(project(args,{...second.head,digest:hash}));
    assert.deepEqual(await consume(second),JSON.parse(payload));
    await assert.rejects(consume(first),/PLAN_JOURNAL_CLOSED/);
    const next=args.with(3,randomUUID()).with(7,'1').with(8,randomNonce());
    await veto(authorize(next.with(8,nonce)));
    await assert.rejects(consume(second,async()=>{
      await authorize(next);
      return {manifest:second.manifest,revision:'1',generation:second.head.generation,payload};
    }),/PLAN_JOURNAL_CLOSED/);
    await veto(inspect());
    const latest=await inspect(projector,next);
    assert.equal(latest.previous,second.head.generation);assert.equal(latest.priorDigest,second.head.digest);
    assert.equal(latest.grant.expectedRevision,'1');
    await project(next,third.head);
    await veto(inspect(projector,next));
    assert.deepEqual(await consume(third),JSON.parse(payload));
    assert.equal((await authorize()).revision,'1');
    assert.equal((await read()).revision,'2');
    await veto(db.query('update private.plan_v3_journal_operations set actor=null'));
    await veto(db.query('delete from private.plan_v3_journal_projections'));
    await veto(db.query('truncate private.plan_v3_journal_operations,private.plan_v3_journal_projections'));
    const counts=(await db.query(`select
      (select count(*) from private.plan_v3_journal_operations) operations,
      (select count(*) from private.plan_v3_journal_projections) projections,
      (select count(*) from private.plan_v3_receipts) receipts,
      (select count(*) from private.plan_notice_grants) grants,
      (select count(*) from private.plan_notice_submissions) submissions`)).rows[0];
    assert.deepEqual(counts,{operations:'2',projections:'3',receipts:'1',grants:'0',submissions:'0'});
  });
  await t.test('command, independent projector and verified reader agree across three distinct database logins',async()=>{
    const pilot={org,site,baseline:epoch},kind='edit',input={operation:randomUUID(),baseVersion:1,patch:{text:'sample'}};
    const fourth=build('3');
    const observation={org,site,epoch,operation:input.operation,actor,kind,requestHash:commandDigest({org,site,epoch},actor,kind,input),
      expectedRevision:'2',previous:third.head.generation,priorDigest:third.head.digest,
      generation:fourth.head.generation,digest:fourth.head.digest};
    let inspected=0;
    const projection=createJournalProjector({pilot,projectPool:projector,inspectTransition:async event=>{
      assert.deepEqual(event,{org,site,epoch,operation:input.operation,generation:fourth.head.generation});
      inspected++;
      return observation;
    }});
    const control=createJournalControl({pilot,readPool:reader,authorizePool:writer,projection});
    await assert.rejects(control.reserve({actor,kind,input,generation:first.head.generation}),/PLAN_JOURNAL_CLOSED/);
    const permit=await control.reserve({actor,kind,input,generation:third.head.generation});
    await assert.rejects(consume(third),/PLAN_JOURNAL_CLOSED/);
    await veto(notice(third.head));
    await permit.confirm(fourth.head.generation);
    await assert.rejects(permit.confirm(fourth.head.generation),/PLAN_JOURNAL_CLOSED/);
    assert.equal(inspected,1);
    assert.deepEqual(await consume(fourth),JSON.parse(payload));
    assert.equal(await notice(fourth.head),true);
    await veto(control.reserve({actor,kind,input,generation:fourth.head.generation}));
  });
  await t.test('technical renewal and business operations serialize on one immutable journal',async t=>{
    await exerciseRenewal(t,{db,reader,writer,projector,call,read,authorize,project,notice,build,args,veto});
  });
  await t.test('fence and authority revocation prevent stale proofs and new admissions',async()=>{
    await db.query('update private.synthetic_exclusion set ready=false');
    await veto(read(),'42501');await veto(authorize(),'42501');
    await db.query('update private.synthetic_exclusion set ready=true');
    await db.query('update private.plan_v3_authority set org=org');
    await veto(read());await veto(authorize());await veto(project());
    await db.query('update private.plan_v3_journal_scopes set revoked=true');
    await veto(db.query('update private.plan_v3_journal_scopes set revoked=false'));
  });
  await t.test('cross check of one real create with two isolated stores and three primary logins', async t=>{
    const {runCross}=await import('./plan-journal-transition-fixture.mjs');
    const fixture=await runCross(t,db,reader,writer,projector);
    const {exercisePrivateReplay}=await import('./plan-journal-replay-fixture.mjs');
    await exercisePrivateReplay(t,fixture,{reader,writer,projector});
  });
});
