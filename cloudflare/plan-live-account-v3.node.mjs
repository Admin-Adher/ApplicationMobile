import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const read=file=>readFileSync(new URL('../supabase/migrations/'+file,import.meta.url),'utf8');
const migration=read('20261229114000_plan_v3_live_account.sql');
const consent=read('20261229115000_plan_v3_consent_projection.sql');
const authority=read('20260810192253_organization_membership_authority.sql');
const publication=read('20261228143000_plan_v3_publication.sql');
const functions=['auth_user_org','auth_user_role','auth_is_platform_admin','auth_user_company_id','auth_user_has_permission'];
const source=name=>authority.slice(authority.indexOf('create or replace function public.'+name+'('))
  .match(/^([\s\S]*?as )\$\$([\s\S]*?)\$\$;/);
const flat=s=>s.replace(/--.*/g,'').replaceAll('\n',' ');
const name='plan_v3_live.plan_v3_live_account';
const signature=name+'(uuid,text,uuid,uuid,uuid)';
const pins='private.plan_v3_live_pins';
const approvals='private.plan_v3_publication_approvals';

test('private live projection grants no privileges, never trusts caller claims and pins reviewed permission helpers',()=>{
  const statements=flat(migration);
  assert.doesNotMatch(statements,/\b(grant (?!option)|create role|alter role|set role|set_config|execute format|create or replace|request\.jwt|auth\.uid\()|insert into /i);
  assert.match(statements,/revoke all on function private\.plan_v3_live_account[^;]+from public,anon,authenticated,service_role/i);
  assert.match(statements,/revoke all on function plan_v3_live\.plan_v3_live_account[^;]+from public,anon,authenticated,service_role/i);
  assert.match(statements,/revoke all on schema plan_v3_live from public,anon,authenticated,service_role/i);
  assert.match(statements,/revoke all on private\.plan_v3_live_pins from public,anon,authenticated,service_role/i);
  for(const key of functions)assert.ok(migration.includes(createHash('sha256').update(source(key)[2]).digest('hex')),key);
});

test('consent and live projections enforce the same narrow creator exception',()=>{
  const membership=sql=>sql.match(/and not exists \(\s+select from pg_catalog\.pg_auth_members g[^;]+;/)[0];
  assert.equal(membership(consent),membership(migration));
});

test('both projections use exactly the same relation guards including the extension pins',()=>{
  const rule=sql=>sql.match(/select from pg_catalog\.pg_class c\s+left join \(values[^;]+?else false end\)/)[0];
  assert.equal(rule(consent),rule(migration));
  assert.equal(rule(migration).match(/'pg_cron','1\.6\.4','supabase_admin'/g)?.length,2);
  assert.equal(rule(migration).match(/'pg_stat_statements','1\.11','postgres'/g)?.length,2);
});

// Dedicated local single-user cluster. No listener or production connection.
const bin=process.env.PLAN_TEST_PG_BIN;
test('PostgreSQL live projection requires an independently enrolled login, a current session and immutable pins',
  {skip:!bin&&'Set PLAN_TEST_PG_BIN to a local PostgreSQL bin directory'},t=>{
  const dir=mkdtempSync(join(tmpdir(),'plan-live-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const run=(cmd,args,input)=>{
    const r=spawnSync(join(bin,cmd),args,{input,encoding:'utf8',timeout:20000,env:{LC_ALL:'C'}});
    assert.equal(r.status,0,r.error?.message??r.stderr);
    return r;
  };
  run('initdb',['-D',dir,'--username=supabase_admin','--auth-local=reject','--auth-host=reject','--no-locale','--encoding=UTF8','--no-sync']);
  function sql(input,error){
    const r=run('postgres',['--single','-D',dir,'postgres'],input+'\n');
    const errors=r.stderr.match(/(?:ERROR|PANIC|FATAL):.*/g)??[];
    assert.equal(errors.length,error?1:0,r.stderr.slice(0,2000));
    if(error)assert.match(errors[0],error);
    return r.stdout;
  }
  const org=randomUUID(),site='site',baseline=randomUUID(),other=randomUUID();
  const people=['admin','conducteur','chef_equipe','sous_traitant','conducteur','admin','admin','admin']
    .map((role,i)=>({actor:randomUUID(),session:randomUUID(),role,
      company:i===3?'company':null,overrides:i===2?{canDelete:true,canCreate:false,canViewInventory:false}:
        i===7?{canCreate:'yes'}:{}}));
  const [staff,manager,lead,sub,missing,unbound,short,bad]=people;
  const helpers=functions.map(f=>{
    const [,head,body]=source(f);
    return head.replaceAll('\n',' ')+"E'"+body.replaceAll("'","''").replaceAll('\n','\\n')+"';";
  }).join('\n');
  const inherited=['20260407_seed_demo_rpc.sql','20260424_get_invitation_by_token_rpc.sql',
    '20260609133000_complete_anti_loss_guardrails.sql'].map(file=>{
    const [,head,body]=read(file).match(/(CREATE OR REPLACE FUNCTION public\.(?:demo_profiles_seeded|get_invitation_by_token|enforce_site_plan_file_delete_permission)\([\s\S]*?AS )\$\$([\s\S]*?)\$\$;/);
    return head.replaceAll('\n',' ')+"E'"+body.replaceAll("'","''").replaceAll('\n','\\n')+"';";
  }).join('\n');
  const columns='(org,site,baseline,actor,reader,role,role_version,company_id,permissions_override,approved_until)';
  const add=({role,actor,company,overrides},table,reader,minutes=45)=>
    `insert into ${table}${columns} values('${org}','${site}','${baseline}','${actor}','${reader}','${role}',7,`+
    (company?"'"+company+"'":'null')+`,'${JSON.stringify(overrides)}',clock_timestamp()+interval '${minutes} minutes');`;
  const rows=people.map((person,i)=>{
    const {role,actor,session,company,overrides}=person;
    const c=company?"'"+company+"'":'null',o=JSON.stringify(overrides);
    return `
insert into auth.users values('${actor}','authenticated',now(),null,false,null);
insert into auth.sessions values('${session}','${actor}',${i===6?"now()+interval '2 minutes'":'null'});
insert into public.organization_memberships values('${actor}','${org}','${role}',${c},7,'${o}','active',true,now(),now());
insert into public.profiles values('${actor}','${org}','Reader','${role}',${c},'${o}');
${i===5?'':add(person,pins,'live_reader',30)}
${i===3||i===4?'':add(person,approvals,'publisher',i===1?10:45)}`;
  }).join('\n');
  // Use a real PG17 CREATEROLE grant, with the bootstrap superuser and
  // the managed postgres login deliberately distinct. Each sql() invocation
  // starts a fresh single-user session under the bootstrap identity.
  // Use the stock PG17 extension in this disposable database. Its two views
  // are not queried. Drop installer privileges before creating any login.
  sql(`
create role postgres nologin superuser;
create schema extensions authorization postgres;
set role postgres;
create extension pg_stat_statements with schema extensions version '1.11';`);
  sql(`
alter role postgres login nosuperuser createrole;
set session authorization postgres;
create role live_reader login noinherit;`);
  sql(flat(`do $$ begin
    if (select count(*) from pg_catalog.pg_auth_members where roleid='live_reader'::regrole)<>1
      or not exists(select from pg_catalog.pg_auth_members
        where roleid='live_reader'::regrole and member='postgres'::regrole and grantor=10
          and admin_option and not inherit_option and not set_option)
    then raise exception 'Missing PostgreSQL creator-only administration'; end if;
  end $$;`));
  sql(`
create role anon;
create role authenticated;
create role service_role;
create role other_reader login noinherit;
create role publisher login noinherit;
create schema private;
create schema auth;
create table private.plan_v3_authority(singleton boolean,org uuid,site text,d1_baseline uuid,policy_stamp bytea);
create table private.plan_v3_fence(singleton boolean,org uuid,site text,drain_org uuid);
create function private.plan_v3_policy_stamp() returns bytea language sql as $$select 'stamp'::bytea$$;
create table private.platform_admins(user_id uuid,status text);
create table auth.users(id uuid,role text,confirmed_at timestamptz,deleted_at timestamptz,is_anonymous boolean,banned_until timestamptz);
create table auth.sessions(id uuid,user_id uuid,not_after timestamptz);
create table public.companies(organization_id uuid,id text);
create table public.organization_memberships(user_id uuid,organization_id uuid,role text,company_id text,role_version bigint,permissions_override jsonb,status text,is_primary boolean,updated_at timestamptz,created_at timestamptz);
create table public.profiles(id uuid,organization_id uuid,name text,role text,company_id text,permissions_override jsonb);
create function auth.uid() returns uuid language sql as $$select current_setting('request.jwt.claim.sub')::uuid$$;
insert into private.plan_v3_authority values(true,null,null,null,null);
insert into private.plan_v3_fence values(true,null,null,null);
insert into public.companies values('${org}','company');
${helpers}
revoke execute on all functions in schema public,private,auth from public;
set check_function_bodies=off;
${inherited}
alter function public.demo_profiles_seeded() set search_path='';
create function private.role_label(text) returns text language sql as $$select $1$$;
set check_function_bodies=on;
${flat(publication)}
begin;
${flat(migration)}
commit;
grant usage on schema plan_v3_live to live_reader,other_reader;
grant usage on schema private to publisher;
update private.plan_v3_authority set org='${org}',site='${site}',d1_baseline='${baseline}',policy_stamp='stamp';
update private.plan_v3_fence set org='${org}',site='${site}';
${rows}`);
  const query=(p=staff,values={})=>{
    const v={org,site,baseline,...p,...values};
    return `select row_to_json(r) as result from ${name}('${v.org}','${v.site}','${v.baseline}','${v.actor}','${v.session}') r;`;
  };
  const request=(q,reader='live_reader',mode='repeatable read read only')=>
    `set session authorization ${reader};\nbegin isolation level ${mode};\n${q}\nrollback;`;
  const denied=/PLAN_V3_LIVE_DENIED/;
  const blocked=(p=staff,values={})=>sql(request(query(p,values)),denied);
  const live=p=>JSON.parse(sql(request(query(p))).match(/result = "(\{[^\n]+\})"/)[1]);
  sql(request(query()),/permission denied for function/);
  sql(request(query().replace('plan_v3_live.','private.')),/permission denied for schema/);
  sql(`grant execute on function ${signature} to live_reader,other_reader;`);
  for(const table of [pins,approvals,'public.organization_memberships','public.profiles','auth.sessions'])
    sql(request('select * from '+table+';'),/permission denied/);
  sql(request('set local role authenticated;'),/permission denied/);
  sql(request(query(),'other_reader'),denied);
  for(const mode of ['read committed read only','repeatable read read write','serializable read only'])
    sql(request(query(),'live_reader',mode),denied);
  for(const [person,minutes] of [[staff,30],[manager,10],[lead,30],[sub,30],[short,2]]){
    const row=live(person);
    const {not_after_ms:expiry,...rest}=row;
    const permissions={};
    for(const key of ['canCreate','canEdit','canEditOwn','canMovePins','canDelete','canExport','canEditChantier']){
      const roles=source('auth_user_has_permission')[2].split("when '"+key+"' then v_role in (")[1].split(')')[0];
      permissions[key]=person.overrides[key]??roles.includes("'"+person.role+"'");
    }
    assert.deepEqual(rest,{actor:person.actor,session_id:person.session,org,site,baseline,actor_name:'Reader',
      role:person.role,company_id:person.company,role_version:7,permissions_override:person.overrides,permissions});
    assert.ok(expiry>Date.now()+(minutes-1)*60000&&expiry<=Date.now()+minutes*60000);
  }
  for(const member of [missing,unbound,bad])blocked(member);
  for(const changed of [{org:other},{site:'other'},{baseline:other},{session:manager.session},{actor:sub.actor}])
    blocked(staff,changed);
  const drift=(bad,undo,p=staff)=>{
    sql(bad);
    blocked(p);
    sql(undo);
  };
  // Exercise the real edge, not a second grant with another grantor.
  for(const [bad,undo] of [['set true','set false'],['inherit true','inherit false'],['admin false','admin true']]){
    const change=opts=>'grant live_reader to postgres with '+opts+' granted by supabase_admin;';
    drift(change(bad),change(undo));
    assert.equal(live(staff).actor,staff.actor);
  }
  drift('alter role postgres nocreaterole;','alter role postgres createrole;');
  drift('alter role postgres superuser;','alter role postgres nosuperuser;');
  drift('alter role postgres rename to another_creator;','alter role another_creator rename to postgres;');
  drift('grant live_reader to other_reader with admin true, inherit false, set false granted by supabase_admin;',
    'revoke live_reader from other_reader granted by supabase_admin;');
  drift('grant live_reader to other_reader;','revoke live_reader from other_reader;');
  drift('grant authenticated to live_reader with admin true, inherit false, set false;',
    'revoke authenticated from live_reader;');
  assert.equal(live(staff).actor,staff.actor);
  drift('grant authenticated to live_reader;','revoke authenticated from live_reader;');
  drift('grant usage on schema private to live_reader;','revoke usage on schema private from live_reader;');
  drift('grant execute on function public.demo_profiles_seeded() to live_reader;',
    'revoke execute on function public.demo_profiles_seeded() from live_reader;');
  drift('alter function public.get_invitation_by_token(text) set search_path=private;',
    'alter function public.get_invitation_by_token(text) set search_path=public;');
  const trigger='public.enforce_site_plan_file_delete_permission()';
  sql(request('select '+trigger+';'),/trigger functions can only be called as triggers/);
  drift('alter function '+trigger+' security definer;','alter function '+trigger+' security invoker;');
  drift('grant execute on function '+trigger+' to live_reader;','revoke execute on function '+trigger+' from live_reader;');
  // Direct schema lookup remains unavailable even for PUBLIC view ACLs.
  sql(request('select * from extensions.pg_stat_statements;'),/permission denied for schema/);
  drift('grant usage on schema extensions to live_reader;','revoke usage on schema extensions from live_reader;');
  drift('grant create on schema extensions to live_reader;','revoke create on schema extensions from live_reader;');
  drift('grant select on extensions.pg_stat_statements to live_reader;',
    'revoke select on extensions.pg_stat_statements from live_reader;');
  drift('grant select(userid) on extensions.pg_stat_statements to live_reader;',
    'revoke select(userid) on extensions.pg_stat_statements from live_reader;');
  drift('revoke select on extensions.pg_stat_statements_info from public;',
    'grant select on extensions.pg_stat_statements_info to public;');
  drift('alter extension pg_stat_statements drop view extensions.pg_stat_statements_info;',
    'alter extension pg_stat_statements add view extensions.pg_stat_statements_info;');
  drift('alter schema extensions owner to supabase_admin;','alter schema extensions owner to postgres;');
  assert.equal(live(staff).actor,staff.actor);

  // The embedded cluster has no scheduler. Prove matching names, owners,
  // ACLs and RLS are insufficient, then attach both tables to a real local
  // extension. Substitute its name and version only in this test database.
  sql(`
create schema cron;
create table cron.job(username name);
create table cron.job_run_details(username name);
alter table cron.job enable row level security;
alter table cron.job_run_details enable row level security;
create policy own on cron.job using (username=current_user);
create policy own on cron.job_run_details using (username=current_user);
grant select on cron.job,cron.job_run_details to public;
grant delete on cron.job_run_details to public;`);
  blocked();
  sql('alter extension plpgsql add table cron.job; alter extension plpgsql add table cron.job_run_details;');
  blocked();
  const original=flat(migration.match(/create function private\.plan_v3_live_account\([\s\S]*?\$\$;/)[0])
    .replace('create function','create or replace function');
  const simulated=original.replaceAll("'pg_cron','1.6.4'","'plpgsql','1.0'");
  sql(simulated);
  assert.equal(live(staff).actor,staff.actor);
  for(const name of ['job','job_run_details'])
    sql(request('select * from cron.'+name+';'),/permission denied for schema/);
  drift('grant usage on schema cron to public;','revoke usage on schema cron from public;');
  drift('grant delete on cron.job to public;','revoke delete on cron.job from public;');
  drift('revoke delete on cron.job_run_details from public;','grant delete on cron.job_run_details to public;');
  drift('grant select on cron.job_run_details to live_reader;','revoke select on cron.job_run_details from live_reader;');
  drift('grant select(username) on cron.job to public;','revoke select(username) on cron.job from public;');
  drift('alter table cron.job disable row level security;','alter table cron.job enable row level security;');
  drift('alter policy own on cron.job using (true);','alter policy own on cron.job using (username=current_user);');
  drift('alter policy own on cron.job to other_reader;','alter policy own on cron.job to public;');
  drift('create policy extra on cron.job_run_details using (true);','drop policy extra on cron.job_run_details;');
  drift('alter extension plpgsql drop table cron.job;','alter extension plpgsql add table cron.job;');
  drift('create table cron.extra(n int); grant select on cron.extra to public;','drop table cron.extra;');
  drift('create sequence cron.extra; grant usage on sequence cron.extra to public;','drop sequence cron.extra;');
  assert.equal(live(staff).actor,staff.actor);
  sql('alter extension plpgsql drop table cron.job; alter extension plpgsql drop table cron.job_run_details; drop table cron.job,cron.job_run_details; drop schema cron;');
  sql(original);
  assert.equal(live(staff).actor,staff.actor);

  // Simulate pg_net locally, with no extension, background job or network.
  sql('create schema net; create table net.http_request_queue(id bigint); create table net._http_response(id bigint); grant usage on schema net to public;');
  assert.equal(live(staff).actor,staff.actor);
  drift('grant insert on net.http_request_queue to public;','revoke insert on net.http_request_queue from public;');
  drift('grant select on net._http_response to public;','revoke select on net._http_response from public;');
  drift('grant select(name) on public.profiles to live_reader;','revoke select(name) on public.profiles from live_reader;');
  drift('grant update on public.profiles to public;','revoke update on public.profiles from public;');
  drift('grant execute on function private.plan_v3_publication_directory(uuid,text,uuid,text) to live_reader;',
    'revoke execute on function private.plan_v3_publication_directory(uuid,text,uuid,text) from live_reader;');
  drift('alter role live_reader bypassrls;','alter role live_reader nobypassrls;');
  drift('alter table '+pins+' disable trigger bt_v3_live_rows;','alter table '+pins+' enable always trigger bt_v3_live_rows;');
  drift('alter table '+approvals+' disable row level security;','alter table '+approvals+' enable row level security;');
  drift('update private.plan_v3_authority set d1_baseline=null;',`update private.plan_v3_authority set d1_baseline='${baseline}';`);
  drift("update private.plan_v3_authority set policy_stamp='bad';","update private.plan_v3_authority set policy_stamp='stamp';");
  const user=" where id='"+staff.actor+"';",member=" where user_id='"+staff.actor+"';";
  for(const [change,restore] of [['is_anonymous=true','is_anonymous=false'],['confirmed_at=null','confirmed_at=now()'],
    ['deleted_at=now()','deleted_at=null'],["role='other'","role='authenticated'"],["banned_until=now()+interval '1 hour'",'banned_until=null']])
    drift('update auth.users set '+change+user,'update auth.users set '+restore+user);
  drift('update auth.sessions set not_after=now()'+member,'update auth.sessions set not_after=null'+member);
  drift("insert into private.platform_admins values('"+staff.actor+"','active');","delete from private.platform_admins;");
  drift("insert into public.organization_memberships values('"+staff.actor+"','"+other+"','admin',null,7,'{}','active',true,now(),now());",
    "delete from public.organization_memberships where organization_id='"+other+"';");
  drift('update public.organization_memberships set role_version=8'+member,'update public.organization_memberships set role_version=7'+member);
  drift("update public.profiles set permissions_override='{\"canEdit\":false}'"+user,"update public.profiles set permissions_override='{}'"+user);
  drift("update public.companies set id='other';","update public.companies set id='company';",sub);
  assert.equal(live(staff).actor,staff.actor);
  for(const mutation of ['delete from '+pins+';','truncate '+pins+';',`update ${pins} set approved_until=now()+interval '1 day';`])
    sql(mutation,/PLAN_V3_APPROVAL_IMMUTABLE/);
  sql(`update ${approvals} set revoked=true where actor='${staff.actor}';`);
  blocked();
  sql(`update ${pins} set revoked=true where actor='${sub.actor}';`);
  blocked(sub);
  sql(`update ${pins} set revoked=false where actor='${sub.actor}';`,/PLAN_V3_APPROVAL_IMMUTABLE/);
  sql(`delete from auth.sessions where user_id='${lead.actor}';`);
  blocked(lead);
});
