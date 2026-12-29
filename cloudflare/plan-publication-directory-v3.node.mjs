import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createPublicationDirectory} from './plan-publication-directory-v3.mjs';
import {networkIsolated} from './plan-network-access-v3.mjs';

const read=file=>readFileSync(new URL('../supabase/migrations/'+file,import.meta.url),'utf8');
const authority=read('20260810192253_organization_membership_authority.sql');
const migration=read('20261228143000_plan_v3_publication.sql');
const helpers=['auth_user_org','auth_user_role','auth_is_platform_admin','auth_user_has_permission'];
const source=name=>authority.slice(authority.indexOf('create or replace function public.'+name+'('))
  .match(/^([\s\S]*?as )\$\$([\s\S]*?)\$\$;/);
const adminWrapper='\nbegin\n  return ('+source('auth_is_platform_admin')[2]+'  );\nend;\n';

const org=randomUUID(),site='site',baseline=randomUUID(),nonce='b'.repeat(32);
const claim={org,site,baseline,nonce};
const admissions=[{actor:randomUUID(),companyId:null,roleVersion:3},
  {actor:randomUUID(),companyId:'C',roleVersion:2}];
const pilot={enabled:true,dataStore:'d1',publication:'directory',org,site,baseline,admissions};
const permissions={canCreate:true,canEdit:false,canEditOwn:true,canMovePins:true,
  canDelete:false,canExport:true,canEditChantier:true};
const overrides={canEdit:false,canViewInventory:true};
const denied=/^Error: PUBLICATION_DIRECTORY$/;
function fixture(){
  const rows=admissions.map(({actor,companyId,roleVersion},i)=>({...claim,actor,actor_name:'Nom '+i,
    company_id:companyId,role_version:String(roleVersion),role:'conducteur',permissions:{...permissions},
    permissions_override:{...overrides},approved_until_ms:String(Date.now()+(i?15000:3600000))}));
  const calls=[];
  const conn={async query(sql,args){
    calls.push({sql,args});
    if(sql.startsWith('select'))return {rows};
    return {command:sql};
  },release(discard){calls.push({discard});}};
  const pool={async connect(){return conn;}};
  return {rows,calls,conn,pool,directory:createPublicationDirectory({pool,pilot})};
}

test('fresh read-only snapshot, exact parameter binding, immutable proofs in pin order',async()=>{
  const {directory,rows,calls}=fixture();
  const [first,second]=rows;
  rows.reverse();
  const before=Date.now();
  const users=await directory.resolveAll(claim);
  assert.deepEqual(users.map(p=>p.actor),admissions.map(p=>p.actor));
  assert.deepEqual(users[0],{...admissions[0],org,site,actorName:'Nom 0',role:'conducteur',permissions,
    permissionsOverride:overrides,expires:users[0].expires,approvedUntil:Number(first.approved_until_ms)});
  assert.ok(users[0].expires>=before+60000&&users[0].expires<=Date.now()+60000);
  assert.equal(users[1].expires,Number(second.approved_until_ms));
  assert.equal(users[1].expires,users[1].approvedUntil);
  assert.ok([users,users[0],users[0].permissions,users[1].permissionsOverride].every(Object.isFrozen));
  assert.deepEqual(calls.map(c=>c.sql),['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
    "SET LOCAL statement_timeout='5s'",
    'select * from plan_publication_api_v3.plan_v3_publication_directory($1::uuid,$2::text,$3::uuid,$4::text) where '+networkIsolated,
    'COMMIT',undefined]);
  assert.deepEqual(calls[2].args,[org,site,baseline,nonce]);
  assert.equal(calls.at(-1).discard,false);
  second.role_version='3';
  await assert.rejects(directory.resolveAll(claim),denied);
  assert.equal(calls.filter(c=>c.sql?.startsWith('select')).length,2);
  assert.equal(calls.at(-2).sql,'ROLLBACK');
  assert.equal(calls.at(-1).discard,true);
});

test('wrong pilot, mutable pins and non-exact scope cannot supply alternate actors',async()=>{
  const {pool,calls}=fixture();
  for(const patch of [{enabled:false},{publication:undefined},{site:'*'},{dataStore:'pg'},{baseline:null},
    {admissions:[]},{admissions:[admissions[0],admissions[0]]},{admissions:[{...admissions[0],token:'x'}]}])
    assert.throws(()=>createPublicationDirectory({pool,pilot:{...pilot,...patch}}),denied);
  const local=structuredClone(pilot);
  const directory=createPublicationDirectory({pool,pilot:local});
  local.admissions[0].actor=randomUUID();
  local.admissions.length=0;
  for(const patch of [{org:randomUUID()},{site:'y'},{baseline:randomUUID()},{nonce:'X'.repeat(32)},{actor:randomUUID()}])
    await assert.rejects(directory.resolveAll({...claim,...patch}),denied);
  assert.equal(calls.length,0);
  assert.equal((await directory.resolveAll(claim))[0].actor,admissions[0].actor);
});

test('missing, extra, duplicate, malformed and stale rows deny the complete roster',async()=>{
  for(const mutate of [rows=>rows.pop(),rows=>rows.push({...rows[0],actor:randomUUID()}),
    rows=>rows[1]=rows[0],...[{actor:randomUUID()},{role:'super_admin'},{actor_name:''},{role_version:'4'},
      {company_id:'X'},{org:randomUUID()},{baseline:randomUUID()},{site:'other'},{nonce:'a'.repeat(32)},
      {permissions_override:{canEdit:true}},{permissions_override:{canEdit:'yes'}},{permissions:{canEdit:false}},
      {session_id:randomUUID()},{approved_until_ms:Date.now()-1},{approved_until_ms:'1e14'},
      {approved_until_ms:Number.MAX_SAFE_INTEGER+1}].map(patch=>rows=>Object.assign(rows[0],patch))]){
    const {directory,rows}=fixture();
    mutate(rows);
    await assert.rejects(directory.resolveAll(claim),denied);
  }
});

test('commit, connection, query and release errors are closed and redacted',async()=>{
  for(const stage of ['connect','query','commit','release']){
    const {directory,pool,conn}=fixture();
    const fail=()=>{throw Error('sensitive database detail');};
    if(stage==='connect')pool.connect=fail;
    if(stage==='release')conn.release=fail;
    if(stage==='query')conn.query=fail;
    if(stage==='commit'){
      const run=conn.query;
      conn.query=async(sql,args)=>sql==='COMMIT'?{command:'ROLLBACK'}:run(sql,args);
    }
    await assert.rejects(directory.resolveAll(claim),denied);
  }
});

test('a slow transaction cannot refresh its own 60-second proof or an expired approval',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  for(const duration of [15000,60000]){
    const {directory,rows,conn}=fixture();
    if(duration===60000)rows[1].approved_until_ms=rows[0].approved_until_ms;
    const run=conn.query;
    conn.query=async(sql,args)=>{
      if(sql==='COMMIT')t.mock.timers.tick(duration);
      return run(sql,args);
    };
    await assert.rejects(directory.resolveAll(claim),denied);
  }
});

test('private migration pins the exact canonical bodies and changes no existing account or access logic',()=>{
  for(const name of helpers){
    const body=source(name)[2];
    assert.ok(migration.includes(createHash('sha256').update(body).digest('hex')),name);
  }
  assert.ok(migration.includes(createHash('sha256').update(adminWrapper).digest('hex')));
  assert.doesNotMatch(migration.replace(/--.*/g,''),/\b(grant|create role|alter role|set role|set_config|execute format|create or replace)\b|auth\.uid\(|auth\.sessions|request\.jwt/i);
  assert.match(migration,/revoke all on function private\.plan_v3_publication_directory[^;]+from public,anon,authenticated,service_role/i);
});

// No server, listener or external database. A disposable single-user cluster
// allows testing the actual function and privileges without any app users.
const bin=process.env.PLAN_TEST_PG_BIN;
test('PostgreSQL account-only authorization, parity, scope and irreversible deadlines',
  {skip:!bin&&'Set PLAN_TEST_PG_BIN to a local PostgreSQL bin directory'},t=>{
  const dir=mkdtempSync(join(tmpdir(),'plan-publication-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const run=(cmd,args,input)=>{
    const r=spawnSync(join(bin,cmd),args,{input,encoding:'utf8',timeout:20000,env:{LC_ALL:'C'}});
    assert.equal(r.status,0,r.error?.message??r.stderr);
    return r;
  };
  run('initdb',['-D',dir,'--username=postgres','--auth-local=reject','--auth-host=reject','--no-locale','--encoding=UTF8']);
  function sql(input,error){
    const r=run('postgres',['--single','-D',dir,'postgres'],input+'\n');
    const errors=r.stderr.match(/(?:ERROR|PANIC|FATAL):.*/g)??[];
    assert.equal(errors.length,error?1:0,r.stderr);
    if(error)assert.match(errors[0],error);
    return r.stdout;
  }
  // Preserve the exact helper bodies including blank lines. They are never
  // invoked in this fixture and no Auth function or session is emulated.
  const definition=(head,body)=>head.replaceAll('\n',' ')+"E'"+body.replaceAll("'","''").replaceAll('\n','\\n')+"';";
  const bodies=helpers.map(name=>{
    const [,head,body]=source(name);
    return definition(head,body);
  }).join('\n');
  const table='private.plan_v3_publication_approvals';
  const name='plan_publication_api_v3.plan_v3_publication_directory';
  const api=readFileSync(new URL('./plan-publication-api-v3.postgres.sql',import.meta.url),'utf8');
  const roster=['admin','conducteur','chef_equipe','chef_equipe'].map((role,i)=>({
    role,actor:randomUUID(),overrides:i===3?{canDelete:true,canCreate:false,canViewInventory:false}:{}
  }));
  const rows=roster.map(({role,actor,overrides})=>{
    const json=JSON.stringify(overrides);
    return `
insert into auth.users values('${actor}','authenticated',now(),null,false,null);
insert into public.organization_memberships values('${actor}','${org}','${role}',null,7,'${json}','active',true,now());
insert into public.profiles values('${actor}','${org}','test','${role}',null,'${json}');
insert into ${table}(org,site,baseline,actor,reader,role,role_version,company_id,permissions_override,approved_until) values ('${org}','site','${baseline}','${actor}','fixture_reader','${role}',7,null,'${json}',clock_timestamp()+interval '1 hour');`;
  }).join('\n');
  sql(`
create role anon;
create role authenticated;
create role service_role;
create role fixture_reader login;
create schema private;
create schema auth;
create table private.plan_v3_authority(singleton boolean,org uuid,site text,d1_baseline uuid,policy_stamp bytea);
create table private.plan_v3_fence(singleton boolean,org uuid,site text);
create function private.plan_v3_policy_stamp() returns bytea language sql as $$select 'stamp'::bytea$$;
create table private.platform_admins(user_id uuid,status text);
create table auth.users(id uuid,role text,confirmed_at timestamptz,deleted_at timestamptz,is_anonymous boolean,banned_until timestamptz);
create table public.organization_memberships(user_id uuid,organization_id uuid,role text,company_id text,role_version bigint,permissions_override jsonb,status text,is_primary boolean,updated_at timestamptz);
create table public.profiles(id uuid,organization_id uuid,name text,role text,company_id text,permissions_override jsonb);
insert into private.plan_v3_authority values(true,'${org}','site','${baseline}','stamp');
insert into private.plan_v3_fence values(true,'${org}','site');
set check_function_bodies=off;
${bodies}
set check_function_bodies=on;
${migration.replace(/--.*/g,'').replaceAll('\n',' ')}
${rows}
${api.replace(/--.*/g,'').replaceAll('\n',' ')}
grant usage on schema plan_publication_api_v3 to fixture_reader;`);
  const query=`select jsonb_object_agg(actor,permissions) as result from ${name}('${org}','site','${baseline}','${nonce}');`;
  const start='set session authorization fixture_reader;\nbegin isolation level repeatable read read only;\n';
  const request=start+query+'\nrollback;';
  sql(request,/permission denied for function/);
  sql(`grant execute on function ${name}(uuid,text,uuid,text) to fixture_reader;`);
  sql(start+'select * from '+table+';',/permission denied for schema/);
  sql(start+query.replace(name,'private.plan_v3_publication_directory'),/permission denied for schema/);
  sql(start+'select * from public.organization_memberships;',/permission denied for table/);
  const verify=()=>{
    const result=JSON.parse(sql(request).match(/result = "(\{[^\n]+\})"/)[1]);
    assert.deepEqual(Object.keys(result).sort(),roster.map(p=>p.actor).sort());
    for(const {actor,role,overrides} of roster){
      const expected={};
      for(const key of Object.keys(permissions)){
        const rule=source('auth_user_has_permission')[2].split("when '"+key+"' then v_role in (")[1].split(')')[0];
        expected[key]=overrides[key]??rule.includes("'"+role+"'");
      }
      assert.deepEqual(result[actor],expected);
    }
  };
  verify();
  const blocked=/PLAN_V3_PUBLICATION_DENIED/;
  const isolated=()=>sql(start+'select '+networkIsolated.replaceAll('\n',' ')+' as isolated;\nrollback;');
  assert.match(isolated(),/isolated = "t"/);
  sql('create schema net; create table net.requests(id integer); grant usage on schema net to public;');
  for(const [grant,revoke] of [
    ['grant insert on net.requests to public','revoke insert on net.requests from public'],
    ['grant select(id) on net.requests to public','revoke select(id) on net.requests from public'],
    ['create function net.dispatch() returns int language sql as $$select 1$$','revoke execute on function net.dispatch() from public'],
    ['create sequence net.seq; grant usage on net.seq to fixture_reader','revoke usage on net.seq from fixture_reader']
  ]){
    sql(grant+';');
    assert.match(isolated(),/isolated = "f"/);
    sql(revoke+';');
    assert.match(isolated(),/isolated = "t"/);
  }
  const [,adminHead,adminBody]=source('auth_is_platform_admin');
  const generic='set plan_cache_mode=force_generic_plan ';
  const wrapperHead=adminHead.replace('language sql','language plpgsql').replace('as ',generic+'as ');
  const install=(head,body)=>sql('set check_function_bodies=off;\n'+definition(head,body));
  install(wrapperHead,adminWrapper);
  verify();
  for(const [head,body] of [
    [wrapperHead,adminWrapper+' '],
    [wrapperHead,adminBody],
    [wrapperHead.replace('language plpgsql','language sql'),adminWrapper],
    [wrapperHead.replace(generic,''),adminWrapper],
    [wrapperHead.replace('force_generic_plan','force_custom_plan'),adminWrapper],
    [wrapperHead.replace('as ',"set enable_sort=off as "),adminWrapper],
    [wrapperHead.replace('stable','volatile'),adminWrapper],
    [wrapperHead.replace('security definer','security invoker'),adminWrapper],
    [adminHead.replace('as ',generic+'as '),adminBody]
  ]){
    install(head,body);
    sql(request,blocked);
  }
  install(adminHead,adminBody);
  verify();
  for(const bad of [request.replace(site,"another"),request.replace(baseline,randomUUID()),
    request.replace(nonce,'?'),request.replace('read only','read write'),request.replace('repeatable read','read committed'),
    request.replace('set session authorization fixture_reader;','')])sql(bad,blocked);
  const actor=roster[0].actor;
  const where=" where id='"+actor+"';";
  for(const [change,restore] of [
    ['update auth.users set deleted_at=now()'+where,'update auth.users set deleted_at=null'+where],
    ['update auth.users set is_anonymous=true'+where,'update auth.users set is_anonymous=false'+where],
    ["update auth.users set banned_until='infinity'"+where,'update auth.users set banned_until=null'+where],
    ['update auth.users set confirmed_at=null'+where,'update auth.users set confirmed_at=now()'+where],
    ["update public.profiles set company_id='x'"+where,'update public.profiles set company_id=null'+where],
    ["update public.organization_memberships set role_version=8;","update public.organization_memberships set role_version=7;"],
    ["update public.organization_memberships set status='suspended';","update public.organization_memberships set status='active';"],
    [`insert into private.platform_admins values('${actor}','active');`,'delete from private.platform_admins;'],
    [`insert into public.organization_memberships values('${actor}','${randomUUID()}','admin',null,7,'{}','active',true,now());`,
      `delete from public.organization_memberships where organization_id<>'${org}';`],
    ["update private.plan_v3_authority set policy_stamp=null;","update private.plan_v3_authority set policy_stamp='stamp';"],
    ['update private.plan_v3_fence set site=null;', "update private.plan_v3_fence set site='site';"],
    [`alter table ${table} disable trigger bt_v3_pub_rows;`,`alter table ${table} enable always trigger bt_v3_pub_rows;`],
    [`alter table ${table} disable row level security;`,`alter table ${table} enable row level security;`],
    ["create or replace function public.auth_user_org() returns uuid language sql stable security definer set search_path='' as $$select null::uuid$$;",
      'set check_function_bodies=off;\n'+bodies]
  ]){
    sql(change);
    sql(request,blocked);
    sql(restore);
  }
  for(const stmt of [`update ${table} set approved_until=now()+interval '1 day';`,`update ${table} set approved_at=now();`,
    `update ${table} set role_version=8;`,`delete from ${table};`,`truncate ${table};`])
    sql(stmt,/PLAN_V3_APPROVAL_IMMUTABLE/);
  verify();
  sql(`update ${table} set revoked=true where actor='${actor}';`);
  sql(request,blocked);
  sql(`update ${table} set revoked=false where actor='${actor}';`,/PLAN_V3_APPROVAL_IMMUTABLE/);
});
