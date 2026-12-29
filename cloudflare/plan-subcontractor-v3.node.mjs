import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,unlinkSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture,org,site,actor as fullReader,token as fullToken,req,plan,at,create} from './plan-d1-fixture.mjs';
import {createSubcontractorReserveReader} from './plan-subcontractor-v3.mjs';
import {createPlanCoordinator} from './plan-coordinator-v3.mjs';

const actor=randomUUID(),sessionId=randomUUID(),companyId='firm-1',name='Équipe A';
const assignment={
  a:{company:'  '+name+'  '},b:{companies:[companyId]},c:{companies:['Other',name]},
  d:{company:companyId},e:{company:name.toUpperCase()},f:{companies:[' '+name+' ']},
  g:{company:null,companies:null},h:{company:'Other',responsable_nom:name},
  i:{company:'\t'+name},j:{companies:[name.toLowerCase()]},k:{companies:['x'+companyId]},
  l:{company:'Other',companies:['firm-2',companyId],archived_at:at},
};
const input={actor,org,site,kind:'reserves',known:{}};
const roles=['admin','conducteur','chef_equipe','magasinier','observateur','super_admin',null];
const assignmentOnly=pilot=>({...pilot,subcontractors:pilot.subcontractors.map(p=>({...p,scope:'assigned-reserves-v1'}))});

async function setup(t,{compact=false,records=assignment,scope=[companyId,'firm-2'],other='Other',deleted=false}={}){
  const x=await fixture(t,({inventory})=>{
    inventory.reserves.assignments=inventory.reserves.reserves.map(row=>({plan,reserve:row.id,number:row.plan_number}));
    inventory.reserves.expected.assignments=inventory.reserves.assignments.length;
    inventory.sheets.companies=[{id:companyId,name,organization_id:org,deleted_at:deleted?at:null},
      {id:'firm-2',name:other,organization_id:org}];
    inventory.sheets.expected.companies=2;
    inventory.sheets.site.company_ids=scope;
  },{compact,configurePhotoRows(reserves,pins){
    for(const [id,fields] of Object.entries(records)){
      const pin={id,kind:'reserve',status:'open',title:'Row',plan_id:plan,plan_number:reserves.length+1,plan_x:10,plan_y:20};
      reserves.push({...pin,organization_id:org,chantier_id:site,version:1,created_at:at,
        deleted_at:null,archived_at:null,comments:[],history:[],...fields});
      if(!fields.archived_at&&!fields.deleted_at)pins.push(pin);
    }
  }});
  const expires=Date.now()+120000;
  const {issuer,baseline}=x.opts.pilot;
  const pin={actor,companyId,roleVersion:5,expires};
  const claims={iss:issuer,sub:actor,session_id:sessionId,exp:Math.floor(expires/1000),
    role:'authenticated',aud:'authenticated'};
  const token='test.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.test';
  const session={token};
  const account={actor,org,role:'sous_traitant',company_id:companyId,role_version:'5'};
  const login={actor,session_id:sessionId,not_after_ms:null};
  const state={claims,account,login,auth:true,queries:[],proofs:[],release:[],statements:[]};
  const pool={async connect(){
    let role=false,verified=false;
    return {async query(sql,args){
      state.queries.push(sql);
      if(sql.includes('from auth.users')){
        assert.deepEqual(args,[actor,sessionId]);
        assert.equal(role,false);
        return {rows:state.login?[state.login]:[]};
      }
      if(sql==='SET LOCAL ROLE authenticated')role=true;
      else if(sql.startsWith('select set_config')){
        assert.equal(role,true);
        assert.equal(args[0],actor);
        assert.deepEqual(JSON.parse(args[1]),{sub:actor,session_id:sessionId,role:'authenticated'});
        verified=true;
      }else if(sql.includes('from public.organization_memberships')){
        assert.equal(verified,true);
        assert.deepEqual(args,[actor,org]);
        return {rows:state.account?[state.account]:[]};
      }else if(sql==='COMMIT')return {command:state.badCommit?'ROLLBACK':'COMMIT'};
      else assert.match(sql,/^(BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY|SET LOCAL statement_timeout|ROLLBACK)/);
      return {rows:[]};
    },release(discard){state.release.push(discard);}};
  }};
  const config={pool,pilot:{org,site,baseline,issuer,subcontractors:[pin]},
    auth:{getUser:async s=>s===token&&state.auth?{data:{user:{id:actor}}}:{error:true}},
    db:{withSession(mode){
      const db=x.opts.db.withSession(mode);
      return {prepare(sql){
        state.statements.push(sql);
        return {bind(...args){return {async all(){
          const result=await db.prepare(sql).bind(...args).all();
          return state.intercept?state.intercept(sql,result):result;
        }};}};
      }};
    }},
    async verifyFence(claim){
      state.proofs.push(claim);
      const proof={...await x.opts.verifyExternalFence(claim),liveReadersOnly:true};
      return state.fence?state.fence(proof,state.proofs.length):proof;
    }};
  const reader=createSubcontractorReserveReader(config);
  const read=(fields=input,credentials=session)=>reader.read(credentials,fields);
  return {...x,state,config,session,read};
}

for(const compact of [false,true])test('only assigned rows from sealed D1, compact='+compact,async t=>{
  const x=await setup(t,{compact});
  const expected=x.list('reserves').filter(([key])=>['a','b','c','l'].includes(key));
  const result=await x.read();
  assert.equal(expected.length,4);
  assert.deepEqual(result,{owner:actor,org,kind:'reserves',count:4,items:expected});
  const known=Object.fromEntries(x.list('reserves').map(([key,rev])=>[key,rev]));
  known.b='1/2/(3,4)';
  const reduced=await x.read({...input,known});
  assert.deepEqual(reduced.items,expected.map(([key,rev,row])=>[key,rev,key==='b'?row:null]));
  assert.deepEqual(x.state.release,[false,false,false,false]);
  assert.equal(new Set(x.state.proofs.map(p=>p.nonce)).size,4);
  assert.ok(x.state.proofs.every(p=>p.operation==='authorize'));
  for(const sql of x.state.statements){
    assert.match(sql,/^SELECT /);
    assert.doesNotMatch(sql,/bt_sync_pages|bt_review|bt_catalog|bt_notice/);
  }
  assert.equal(x.sql.prepare('select count(*) n from bt_grants where actor=?').get(actor).n,0);
});

test('company projection rechecks the exact live session, with no access to raw auth data',async t=>{
  const x=await setup(t,{compact:true});
  const {baseline}=x.config.pilot;
  const row={...x.state.account,...x.state.login,site,baseline,not_after_ms:Date.now()+60000};
  const pool={async connect(){
    const c=await x.config.pool.connect();
    return {...c,async query(sql,args){
      if(sql.includes('plan_v3_live.plan_v3_live_account')){
        assert.deepEqual(args,[org,site,baseline,actor,sessionId]);
        return {rows:replies.shift()};
      }
      return c.query(sql,args);
    }};
  }};
  const replies=[[row],[row]];
  const reader=createSubcontractorReserveReader({...x.config,pool,accountMode:'projection-v1'});
  const read=()=>reader.read(x.session,input);
  assert.equal((await read()).count,4);
  for(const rows of [[],[row,row],[{...row,company_id:'firm-2'}],[{...row,role:'admin'}],
    [{...row,session_id:randomUUID()}],[{...row,not_after_ms:0}]]){
    replies.push([row],rows);
    assert.equal(await read(),null);
    assert.equal(replies.length,0);
    assert.equal(x.state.release.at(-1),true);
  }
  assert.ok(x.state.queries.every(sql=>!/(auth\.|public\.|set local role|set_config)/i.test(sql)));
  assert.throws(()=>createSubcontractorReserveReader({...x.config,pool,accountMode:'other'}));
});

test('latest assignment replaces old visibility, even for an exact previously known revision',async t=>{
  const x=await setup(t,{records:{},scope:null});
  const empty={owner:actor,kind:'reserves',org,count:0,items:[]};
  assert.deepEqual(await x.read(),empty);
  assert.equal((await x.cmd.createReserve(req,{...create,fields:{...create.fields,company:name}})).refresh,'published');
  const previous=await x.read();
  assert.equal(previous.count,1);
  const known={pin:previous.items[0][1]};
  // The current D1 edit command deliberately does not support reassignment.
  // Append a synthetic later revision under a real exclusive SQLite claim.
  const coordinator=createPlanCoordinator({db:x.opts.db,source:{d1Baseline:x.opts.pilot.baseline,legacyWritersFenced:async()=>true}});
  await coordinator.mutateSite({org,site},({nonce})=>{
    const row={...previous.items[0][2],company:'Other',version:2};
    const counts={plans:0,reserves:1,events:0,assignments:0,receipts:0};
    x.sql.exec('BEGIN');
    x.sql.prepare('INSERT INTO bt_journal_commits(nonce,org,site,revision,counts) VALUES (?,?,?,2,?)')
      .run(nonce,org,site,JSON.stringify(counts));
    x.sql.prepare("INSERT INTO bt_journal_log VALUES (?,?,2,'reserves','pin',?)")
      .run(org,site,JSON.stringify(row));
    x.sql.prepare('UPDATE bt_journal_commits SET sealed=1 WHERE nonce=?').run(nonce);
    x.sql.exec('COMMIT');
    return {committed:true,nonce};
  });
  assert.equal(await x.read(),null);
  await x.service.rebuild();
  assert.equal(x.list('reserves')[0][2].company,'Other');
  assert.deepEqual(await x.read({...input,known}),empty);
});

test('wrong scope, inherited hints, unknown fields, commands, expired pins and forged credentials fail closed',async t=>{
  const x=await setup(t);
  for(const delta of [{org:randomUUID()},{site:'*'},{site:'other'},{actor:fullReader},{actor:randomUUID()},
    {role:'sous_traitant'},{companyId},{company:name},{kind:'site_plans'},{kind:'report'},{format:'csv_reserves'},
    {patch:{}},{known:[]},{known:{a:'x'}},{known:{b:{}}},{known:{'*':'1/2/(3,4)'}},
    {known:Object.create({a:'1/2/(3,4)'})},{known:Object.fromEntries(Array.from({length:2001},(_,i)=>[i,'1/2/(3,4)']))}]){
    assert.equal(await x.read({...input,...delta}),null);
  }
  for(const credentials of [null,{token:'a.b.c'},{...x.session,actor},{identity:actor},{}]){
    assert.equal(await x.read(input,credentials),null);
  }
  x.state.auth=false;
  assert.equal(await x.read(),null);
  assert.deepEqual(x.state.queries,[]);
  assert.deepEqual(x.state.statements,[]);
  const {pilot}=x.config;
  const [pin]=pilot.subcontractors;
  for(const delta of [{subcontractors:[]},{subcontractors:[pin,pin]},{admissions:[pin]},{noticeRecipients:[pin]},
    {subcontractors:[{...pin,role:'admin'}]},{subcontractors:[{...pin,companyId:null}]},{issuer:'http://auth.invalid/auth/v1'}]){
    assert.throws(()=>createSubcontractorReserveReader({...x.config,pilot:{...pilot,...delta}}),/READ_DISABLED/);
  }
  const expired=createSubcontractorReserveReader({...x.config,pilot:{...pilot,subcontractors:[{...pin,expires:1}]}});
  x.state.auth=true;
  assert.equal(await expired.read(x.session,input),null);
  assert.deepEqual(x.state.queries,[]);
});

test('only the pinned active membership and live session can read, no role escalation',async t=>{
  const x=await setup(t);
  const {account,login}=x.state;
  for(const row of [null,...roles.map(role=>({...account,role})),
    ...[{actor:fullReader},{org:randomUUID()},{role_version:4},{role_version:['5']},{company_id:null},
      {company_id:'firm-2'}].map(p=>({...account,...p}))]){
    x.state.account=row;
    assert.equal(await x.read(),null);
  }
  x.state.account=account;
  for(const row of [null,{...login,actor:fullReader},{...login,session_id:randomUUID()},
    {...login,not_after_ms:1},{...login,not_after_ms:undefined},{...login,not_after_ms:'bad'}]){
    x.state.login=row;
    assert.equal(await x.read(),null);
  }
  x.state.login=login;
  x.state.badCommit=true;
  assert.equal(await x.read(),null);
  assert.ok(x.state.release.length>0&&x.state.release.every(Boolean));
  assert.deepEqual(x.state.statements,[]);
});

test('a stale full-reader grant blocks the scoped path even after a live role change',async t=>{
  const x=await setup(t);
  const {pilot}=x.config;
  const pin={...pilot.subcontractors[0],actor:fullReader};
  Object.assign(x.flags.role,{role:'sous_traitant',company_id:companyId});
  const reader=createSubcontractorReserveReader({...x.config,pool:x.opts.pool,auth:x.opts.auth,
    pilot:{...pilot,subcontractors:[pin]}});
  assert.equal(await reader.read({token:fullToken},{...input,actor:fullReader}),null);
  assert.equal(x.state.statements.length,1);
  assert.match(x.state.statements[0],/NOT EXISTS\(SELECT 1 FROM bt_grants/);
});

test('ambiguous and deleted companies or a restrictive site deny, empty site list allows',async t=>{
  for(const options of [{other:name},{other:name.toUpperCase()},{other:companyId},{deleted:true},{scope:['firm-2']}]){
    const x=await setup(t,options);
    assert.equal(await x.read(),null);
    assert.ok(x.state.statements.every(q=>!q.includes('SELECT r.ref,r.body')));
  }
  assert.equal((await (await setup(t,{scope:[]})).read()).count,4);
});

test('only the explicitly pinned actor gets an assignment-only projection outside the site roster',async t=>{
  const records={...assignment,removed:{company:name,deleted_at:at}};
  const x=await setup(t,{scope:['firm-2'],records});
  const {pilot}=x.config;
  const [pin]=pilot.subcontractors;
  const otherPin={...pin,actor:randomUUID(),scope:'assigned-reserves-v1'};
  const another=createSubcontractorReserveReader({...x.config,pilot:{...pilot,subcontractors:[pin,otherPin]}});
  assert.equal(await another.read(x.session,input),null);
  assert.equal(await x.read({...input,scope:otherPin.scope}),null);
  const reader=createSubcontractorReserveReader({...x.config,pilot:assignmentOnly(pilot)});
  const read=(patch={})=>reader.read(x.session,{...input,...patch});
  const previous=Object.fromEntries(x.list('reserves').map(([key,rev])=>[key,rev]));
  assert.ok(previous.removed);
  const first=await read({known:previous});
  assert.deepEqual(first.items.map(([key])=>key),['a','b','c','l']);
  const known={};
  for(const [key,stamp,row] of first.items){
    assert.notEqual(stamp,previous[key]);
    assert.equal(row.company,name);
    assert.deepEqual(row.companies,[name]);
    assert.equal(row.archived_at,key==='l'?at:null);
    assert.equal(row.assigned_lift_eligible,key!=='l');
    assert.equal(row.version,1);
    known[key]=stamp;
  }
  assert.ok((await read({known})).items.every(([,stamp,row])=>stamp&&row===null));
  for(const patch of [{actor:otherPin.actor},{org:randomUUID()},{site:'another'},{companyId},
    {kind:'site_plans'},{kind:'reserve-report'},{scope:otherPin.scope}])assert.equal(await read(patch),null);
  const account=x.state.account;
  for(const patch of [{role:'conducteur'},{role_version:6},{company_id:'firm-2'},{org:randomUUID()}]){
    x.state.account={...account,...patch};
    assert.equal(await read(),null);
  }
  x.state.account=account;
  x.state.fence=p=>({...p,membershipsFenced:false});
  assert.equal(await read(),null);
  assert.equal(await reader.readSync(x.session,{...input,kind:'site_plans'}),null);
  x.state.fence=undefined;
  x.state.intercept=(sql,r)=>{
    if(sql.includes('SELECT r.ref,r.body'))r.results[0].body=JSON.stringify({...JSON.parse(r.results[0].body),
      description:{uri:'btmedia://unknown'}});
    return r;
  };
  assert.equal(await read(),null);
  assert.equal(x.sql.prepare('select count(*) n from bt_grants where actor=?').get(actor).n,0);
});

test('assignment-only pins cannot resolve deleted or ambiguous names or IDs',async t=>{
  for(const options of [{deleted:true},{other:name},{other:name.toUpperCase()},{other:'Equipe  A'},
    {other:companyId},{other:companyId.toUpperCase()}]){
    const x=await setup(t,{...options,scope:['firm-2']});
    const reader=createSubcontractorReserveReader({...x.config,pilot:assignmentOnly(x.config.pilot)});
    assert.equal(await reader.read(x.session,input),null);
    assert.equal(await reader.readSync(x.session,{...input,kind:'site_plans'}),null);
    assert.ok(x.state.statements.every(q=>!q.includes('SELECT r.ref,r.body')));
  }
});

test('fresh nonce-bound guards before and after projection, session and role revocation during read',async t=>{
  const x=await setup(t);
  for(const key of ['ddlFenced','legacyRoutesFenced','mediaWritersFenced','sourceWritesFenced','membershipsFenced',
    'reviewsFenced','liveReadersOnly','validUntil','nonce','operation','org','site','baseline']){
    x.state.fence=p=>({...p,[key]:false});
    assert.equal(await x.read(),null);
  }
  assert.deepEqual(x.state.statements,[]);
  const {account,login}=x.state;
  for(const revoke of [()=>{x.state.account=null;},()=>{x.state.login=null;},
    ()=>{x.state.account={...account,role_version:6};},()=>{x.state.account={...account,company_id:'firm-2'};}]){
    x.state.account=account;x.state.login=login;
    const start=x.state.proofs.length;
    x.state.fence=(p,n)=>{if(n===start+2)revoke();return p;};
    assert.equal(await x.read(),null);
    assert.equal(x.state.proofs.length,start+2);
  }
  x.state.account=account;
  let cache;
  x.state.fence=p=>cache??=p;
  assert.equal(await x.read(),null);
});

test('read overlapping a real publication or a blocked generation returns no rows',async t=>{
  const x=await setup(t);
  x.state.fence=async(p,n)=>{
    if(n===2)await x.service.rebuild();
    return p;
  };
  assert.equal(await x.read(),null);
  assert.equal(x.state.proofs.length,2);
  assert.equal((await x.read()).count,4);
  x.flags.assets=false;
  assert.equal((await x.cmd.createReserve(req,create)).refresh,'pending');
  assert.equal(await x.read(),null);
});

test('data or catalogue integrity failures, partial D1 errors and injected foreign rows never leak',async t=>{
  const x=await setup(t);
  for(const change of [r=>{r.results[0].digest='0'.repeat(64);},r=>{r.results[0].part++;},
    r=>{r.results[0].payload+='X';},r=>{r.results=[];}]) {
    x.state.intercept=(sql,r)=>{if(sql.includes('bt_sheet_parts'))change(r);return r;};
    assert.equal(await x.read(),null);
  }
  for(const change of [r=>{r.success=false;},r=>{r.results.push(r.results[0]);},r=>{r.results.pop();},
      r=>{r.results=Array(2001).fill(r.results[0]);},r=>{r.results[0].body='{}';},
      r=>{r.results[0].body='{"company":"Other",'+r.results[0].body.slice(1);},
      ...[{company:'Other'},{company:companyId},{company:'\t'+name},{companies:[3,name]},{companies:{[companyId]:true}},
        {id:'z'},{organization_id:randomUUID()},{chantier_id:'other'},{version:0},{title:'y'.repeat(98304)}]
        .map(delta=>r=>{const first=r.results[0];first.body=JSON.stringify({...JSON.parse(first.body),...delta});})]){
    x.state.intercept=(sql,r)=>{if(sql.includes('SELECT r.ref,r.body'))change(r);return r;};
    assert.equal(await x.read(),null);
  }
  x.state.intercept=()=>{throw Error('D1 unavailable');};
  assert.equal(await x.read(),null);
});

// Compare with the production function bodies from this checkout only.
// Disposable, loopback-only PostgreSQL. All identities and rows synthetic.
const bin=process.env.PLAN_TEST_PG_BIN;
const require=createRequire(new URL('./plan-command-runtime/package.json',import.meta.url));
let driver;
try{driver=require('pg');}catch{}
test('PostgreSQL company policy and live RLS checks agree with the scoped D1 projection',
  {skip:(!bin||!driver)&&'Requires local PostgreSQL and the pg driver'},async t=>{
  const x=await setup(t,{scope:['firm-2']});
  const dir=mkdtempSync(join(tmpdir(),'plan-subcontractor-'));
  const data=join(dir,'db'),pw=join(dir,'pgpass');
  const run=(cmd,args,input)=>{
    const r=spawnSync(join(bin,cmd),args,{input,encoding:'utf8',timeout:20000,env:{LC_ALL:'C'}});
    assert.equal(r.status,0,r.error?.message??r.stderr);
    assert.doesNotMatch(r.stderr,/ERROR|PANIC|FATAL/);
    return r.stdout;
  };
  let started=false;
  t.after(()=>{
    if(started)run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);
    rmSync(dir,{recursive:true,force:true});
  });
  const password=randomUUID();
  writeFileSync(pw,password+'\n',{mode:0o600});
  run('initdb',['-D',data,'--username=postgres','--auth-local=reject','--auth-host=scram-sha-256',
    '--no-locale','--encoding=UTF8','--no-sync','--pwfile='+pw]);
  unlinkSync(pw);
  const probe=createServer();
  const port=await new Promise((ok,no)=>probe.once('error',no).listen(0,'127.0.0.1',()=>ok(probe.address().port)));
  await new Promise(ok=>probe.close(ok));
  run('pg_ctl',['-D',data,'-l',join(dir,'server.log'),'-o',"-h 127.0.0.1 -k '' -p "+port,'-w','start']);
  started=true;
  const conn={host:'127.0.0.1',port,database:'postgres',user:'postgres',password,ssl:false,max:1};
  const admin=new driver.Pool(conn),pool=new driver.Pool({...conn,user:'account_reader'});
  const sql=(q,args)=>admin.query(q,args);
  try{
    const source=file=>readFileSync(new URL('../supabase/migrations/'+file,import.meta.url),'utf8');
    const authority=source('20260810192253_organization_membership_authority.sql');
    const visibility=source('20260526103000_restrict_subcontractor_reserve_visibility.sql');
    const policy=source('20260724102529_fix_critical_sync_saturation.sql').match(/CREATE POLICY reserves_select[\s\S]*?;/)[0];
    const helpers=['auth_is_platform_admin','auth_user_org','auth_user_role','auth_user_company_id']
      .map(key=>authority.slice(authority.indexOf('create or replace function public.'+key+'('))
        .match(/^[\s\S]*?\$\$;/)[0]);
    helpers.push(visibility.match(/CREATE OR REPLACE FUNCTION public\.reserve_matches_current_user_company[\s\S]*?\$function\$;/)[0]);
    const values=Object.entries(assignment).map(([key,row])=>`('${key}','${JSON.stringify(row)}')`).join(',');
    await sql(`create role authenticated;
  create role account_reader login noinherit password '${password}';
  grant authenticated to account_reader;
  create schema auth;
  create schema private;
  create table auth.users(id uuid,role text,confirmed_at timestamp,deleted_at timestamp,is_anonymous boolean,banned_until timestamp);
  create table auth.sessions(id uuid,user_id uuid,not_after timestamp);
  create table private.platform_admins(user_id uuid,status text);
  create table public.companies(id text,name text);
  create table public.organization_memberships(user_id uuid,organization_id uuid,role text,company_id text,role_version bigint,permissions_override jsonb,status text,is_primary boolean,updated_at timestamptz,created_at timestamptz);
  create table public.profiles(id uuid,organization_id uuid,role text,company_id text,permissions_override jsonb);
  create table public.samples(id text,data jsonb);
  create table public.chantiers(id text,organization_id uuid,company_ids jsonb);
  create table public.reserves(id text,organization_id uuid,chantier_id text,company text,companies jsonb);
  create function auth.uid() returns uuid language sql as $$select current_setting('request.jwt.claim.sub')::uuid$$;
  ${helpers.join('\n')}
  insert into auth.users values('${actor}','authenticated',now(),null,false,null);
  insert into auth.sessions values('${sessionId}','${actor}',null);
  insert into public.organization_memberships values('${actor}','${org}','sous_traitant','${companyId}',5,'{}','active',true,now(),now());
  insert into public.profiles values('${actor}','${org}','sous_traitant','${companyId}','{}');
  insert into public.companies values('${companyId}','${name}');
  insert into public.samples values ${values};
  insert into public.chantiers values ('${site}','${org}','["firm-2"]');
  insert into public.reserves select id,'${org}','${site}',data->>'company',data->'companies' from public.samples;
  alter table public.reserves enable row level security;
  ${policy}
  alter table public.organization_memberships enable row level security;
  alter table public.profiles enable row level security;
  create policy mine on public.organization_memberships for select to authenticated using(user_id=auth.uid());
  create policy mine on public.profiles for select to authenticated using(id=auth.uid());
  grant usage on schema auth to authenticated,account_reader;
  grant select on auth.sessions,auth.users to account_reader;
  grant select on public.organization_memberships,public.profiles,public.reserves,public.chantiers to authenticated;`);
    assert.equal(await createSubcontractorReserveReader({...x.config,pool}).read(x.session,input),null);
    const reader=createSubcontractorReserveReader({...x.config,pool,pilot:assignmentOnly(x.config.pilot)});
    const read=()=>reader.read(x.session,input);
    const projected=await read();
    assert.equal(projected?.count,4);
    await sql("select set_config('request.jwt.claim.sub',$1,false)",[actor]);
    await sql('set role authenticated');
    const result=await sql('select id from public.reserves order by id');
    await sql('reset role');
    assert.deepEqual(result.rows.map(r=>r.id),projected.items.map(([key])=>key));
    for(const [block,restore] of [
      ["update public.organization_memberships set status='inactive'","update public.organization_memberships set status='active'"],
      ["update public.profiles set company_id='firm-2'","update public.profiles set company_id='firm-1'"],
      [`update public.profiles set permissions_override='{"canEdit":true}'`,"update public.profiles set permissions_override='{}'"],
      ["alter table public.profiles disable row level security","alter table public.profiles enable row level security"],
      ["alter table public.organization_memberships disable row level security","alter table public.organization_memberships enable row level security"],
      [`insert into private.platform_admins values('${actor}','active')`,"delete from private.platform_admins"],
      ["insert into public.organization_memberships select user_id,gen_random_uuid(),role,company_id,role_version,permissions_override,status,is_primary,updated_at,created_at from public.organization_memberships",
        `delete from public.organization_memberships where organization_id<>'${org}'`],
      ["update auth.sessions set not_after=now()","update auth.sessions set not_after=null"],
      ["update auth.users set banned_until=now()+interval '1 hour'","update auth.users set banned_until=null"],
    ]){
      await sql(block);
      assert.equal(await read(),null);
      await sql(restore);
      assert.deepEqual(await read(),projected);
    }
    await t.test('a site lift restores its row, tenant event and actor receipt without a plan number',async sub=>{
      const {setup:lift}=await import('./plan-assigned-lift-fixture.mjs');
      const {readDrainedPlanState,verifyRestoredPlanState}=await import('./plan-d1-recovery-v3.mjs');
      const sample=await lift(sub,{plan_id:null,plan_number:null,plan_x:null,plan_y:null});
      const {db,pilot}=sample.opts;
      assert.equal((await sample.send()).status,200);
      sample.sql.exec("UPDATE bt_generations SET state='blocked' WHERE state='active'");
      const saved=await readDrainedPlanState(db,pilot);
      // Exercise the actual numbering constraint, event and outbox schemas
      // and the composite tenant foreign key in the disposable database.
      const numbers=source('20261221154854_permanent_reserve_plan_numbers.sql');
      const ledger=source('20260615120000_reserve_local_first_slice.sql');
      const tenant=source('20260810193111_enforce_tenant_integrity_and_rpc_scope.sql');
      const ddl=[
        numbers.match(/alter table public\.reserves add constraint reserves_plan_number_valid[\s\S]*?;/)[0],
        ledger.match(/create table if not exists public\.reserve_status_events[\s\S]*?;/)[0],
        ledger.match(/create table if not exists public\.reserve_outbox_operations[\s\S]*?;/)[0],
        tenant.match(/alter table public\.reserve_status_events\s+add column if not exists organization_id[^;]*;/)[0],
        tenant.match(/alter table public\.reserve_status_events add constraint reserve_status_events_tenant_reserve_fkey[^;]*;/)[0],
      ].join('\n').replaceAll('public.','restored.');
      await sql(`create schema restored;
        create table restored.organizations(id uuid primary key);
        create table restored.reserves(id text primary key,organization_id uuid,chantier_id text,
          plan_id text,plan_number integer,plan_x numeric(6,3),plan_y numeric(6,3),version bigint,
          status text,history jsonb,comments jsonb,other jsonb,unique(organization_id,id));
        ${ddl}`);
      await sql('insert into restored.organizations values($1)',[pilot.org]);
      await sql(`insert into restored.reserves
          select * from jsonb_populate_record(null::restored.reserves,$1::jsonb||
            jsonb_build_object('other',$1::jsonb-array['id','organization_id','chantier_id','plan_id','plan_number',
              'plan_x','plan_y','version','status','history','comments']))`,[saved.reserves[0]]);
      await sql(`insert into restored.reserve_status_events
        select * from jsonb_populate_record(null::restored.reserve_status_events,$1)`,[saved.events[0]]);
      const r=saved.receipts[0];
      await sql(`insert into restored.reserve_outbox_operations
        (operation_id,actor_id,entity_type,entity_id,request_hash,result) values ($1,$2,'reserve',$3,$4,$5)`,
        [r.operation,r.actor,r.reserve,r.requestHash,r.receipt]);
      await assert.rejects(sql('update restored.reserves set plan_number=1'),{code:'23514'});
      const rows=async q=>(await sql(q)).rows.map(x=>x.body);
      const reserves=await rows("select (to_jsonb(r)-'other')||r.other as body from restored.reserves r");
      const events=await rows(`select to_jsonb(e)||jsonb_build_object(
        'occurred_at',to_char(occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'created_at',to_char(created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) as body
        from restored.reserve_status_events e`);
      const receipts=await rows(`select jsonb_build_object('operation',operation_id,'actor',actor_id,
        'reserve',entity_id,'requestHash',request_hash,'receipt',result) as body
        from restored.reserve_outbox_operations where entity_type='reserve'`);
      assert.deepEqual(await verifyRestoredPlanState(db,pilot,{...saved,reserves,events,receipts}),
        {counters:1,reserves:1,events:1,assignments:0,receipts:1,plans:1,progress:0,operations:0});
    });
  }finally{await pool.end();await admin.end();}
});

for(const assigned of [false,true])test('live signed sync requires matching media controls, bearer and scope, assigned='+assigned,async t=>{
  const {createLiveReader}=await import('./plan-live-reader-v3.mjs');
  const {stripTypeScriptTypes}=await import('node:module');
  const source=readFileSync(new URL('../vercel-app/lib/plan-reader-v3.ts',import.meta.url),'utf8');
  const {signedReaderHeaders}=await import('data:text/javascript;base64,'+
    Buffer.from(stripTypeScriptTypes(source)).toString('base64'));
  for(const name of ['PLAN_LIVE_READS_V3_MODE','BUILDTRACK_PLAN_LIVE_READER_ORIGIN']){
    const value=process.env[name];
    t.after(()=>{if(value===undefined)delete process.env[name];else process.env[name]=value;});
  }
  const x=await setup(t,{compact:true,scope:assigned?['firm-2']:undefined}),{issuer,baseline,admissions}=x.opts.pilot;
  const pilot=assigned?assignmentOnly(x.config.pilot):x.config.pilot;
  const origin='https://reader.fixture.workers.dev';
  process.env.PLAN_LIVE_READS_V3_MODE='active';
  process.env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN=origin;
  const key=()=>randomUUID().replaceAll('-','')+randomUUID().replaceAll('-','');
  const env={PLAN_DB:x.config.db,PLAN_LIVE_READS_V3_MODE:'active',
    PLAN_COMMAND_PILOT:JSON.stringify({org,site,baseline,issuer,admissions}),
    PLAN_READER_SECRET:key(),PLAN_MEDIA_SECRET:key(),PLAN_PHOTO_SECRET:key(),PLAN_SYNC_SECRET:key(),
    PLAN_AUTH_ISSUER:issuer,PLAN_AUTH_PUBLISHABLE_KEY:'sb_publishable_'+key(),
    PLAN_ACCOUNTS:{connectionString:'postgresql://account.invalid/db'},
    PLAN_SUBCONTRACTOR_SYNC:JSON.stringify(pilot),PLAN_FENCE:{verifyFence:x.config.verifyFence}};
  const worker=createLiveReader({Pool:class {connect(){return x.config.pool.connect();} async end(){}},
    async send(url,init){
      assert.equal(url,issuer+'/user');
      assert.equal(init.headers.authorization,'Bearer '+x.session.token);
      return Response.json({id:actor,is_anonymous:false});
    }});
  const run=(change={},settings={},token=x.session.token)=>{
    const path='/private/plan-v3/sync',body=JSON.stringify({...input,...change});
    const headers=signedReaderHeaders(origin,env.PLAN_SYNC_SECRET,path,body,token);
    return worker.fetch(new Request(origin+path,{method:'POST',headers,body}),{...env,...settings});
  };
  if(assigned){
    const ordinary={PLAN_SUBCONTRACTOR_SYNC:JSON.stringify(x.config.pilot)};
    assert.equal((await run({},ordinary)).status,403);
    assert.equal((await run({scope:'assigned-reserves-v1'},ordinary)).status,403);
    for(const [route,secret] of [['read',env.PLAN_READER_SECRET],['media',env.PLAN_MEDIA_SECRET],
      ['photo',env.PLAN_PHOTO_SECRET],['reserve-report',env.PLAN_SYNC_SECRET]]){
      const path='/private/plan-v3/'+route,body=JSON.stringify(input);
      const headers=signedReaderHeaders(origin,secret,path,body,x.session.token);
      const denied=await worker.fetch(new Request(origin+path,{method:'POST',headers,body}),env);
      assert.equal(denied.status,403);
      assert.equal(await denied.text(),'');
    }
    x.state.intercept=(sql,r)=>{
      if(sql.includes('SELECT r.ref,r.body'))for(const item of r.results){
        const uri='btmedia://private';
        item.body=JSON.stringify({...JSON.parse(item.body),description:'See https://fixture.invalid/private',
          uri,photo_uri:uri,photos:[{uri}],comments:[{uri}],history:[{uri}],report:{uri},plan:{uri},
          company_signatures:{private:uri},private_future_field:uri});
      }
      return r;
    };
  }
  const response=await run();
  assert.equal(response.status,200);
  const {data,control}=await response.json();
  assert.equal(control.enabled,true);
  if(assigned){
    assert.deepEqual(data.items.map(([id])=>id),['a','b','c','l']);
    assert.doesNotMatch(JSON.stringify(data),/private|btmedia|https:|plan_|photos?|history|comments|report|firm-2|Other/);
    assert.equal(await x.read(),null);
  }else assert.deepEqual(data,await x.read());
  for(const fields of [{site:'other'},{kind:'site_plans',site:'other'},{kind:'site_plans',known:{old:'bad'}},
    {actor:randomUUID()},{extra:true},{scope:'assigned-reserves-v1'}]){
    assert.equal((await run(fields)).status,403);
  }
  const plans={kind:'site_plans',known:{old:'1/2/(3,4)'}};
  const before=x.state.statements.length;
  const result=await run(plans);
  if(assigned){
    assert.equal(result.status,200);
    assert.deepEqual(await result.json(),{control,data:{owner:actor,kind:'site_plans',org,count:0,items:[]}});
    assert.ok(x.state.statements.slice(before).every(q=>!/(bt_catalog|bt_review|bt_sync_pages|bt_journal_log)/.test(q)));
    assert.equal((await run(plans,{PLAN_SYNC_SECRET:key()})).status,403);
    assert.equal((await run(plans,{},fullToken)).status,403);
  }else assert.equal(result.status,403);
  assert.equal((await run({},{PLAN_SYNC_SECRET:key()})).status,403);
  assert.equal((await run({},{PLAN_SUBCONTRACTOR_SYNC:undefined})).status,403);
  const bad={...pilot,baseline:randomUUID()};
  assert.equal((await run({},{PLAN_SUBCONTRACTOR_SYNC:JSON.stringify(bad)})).status,503);
  x.state.intercept=(sql,r)=>{
    if(sql.includes('AS media'))r.results[0].media='{"enabled":false}';
    return r;
  };
  assert.equal((await run()).status,403);
  assert.equal((await run(plans)).status,403);
  x.state.intercept=undefined;
  x.state.account=null;
  assert.equal((await run()).status,403);
  assert.equal((await run(plans)).status,403);
});
