-- Only after the fence and concurrency fixtures in the disposable PG17 job.
\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'bt_v3_test' or current_user<>'postgres'
     or to_regprocedure('public.test_legacy_rpc()') is null
     or exists(select from private.plan_v3_fence where org is not null)
  then raise exception 'Disposable, inactive fixture required'; end if;
end $$;

begin;
create schema auth;
create schema storage;
create table auth.users(id uuid primary key, role text, confirmed_at timestamptz, deleted_at timestamptz,
  is_anonymous boolean default false, banned_until timestamptz);
create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz);
create table storage.buckets(id text primary key,public boolean);
create table storage.objects(id uuid primary key);
create table public.organization_memberships(organization_id uuid,user_id uuid,role text,company_id text,
  permissions_override jsonb default '{}',status text,is_primary boolean,role_version bigint default 1,
  updated_at timestamptz default now(),created_at timestamptz default now(),primary key(organization_id,user_id));
create table public.profiles(id uuid primary key,organization_id uuid,role text,role_label text,company_id text,
  permissions_override jsonb default '{}',email text,last_read_by_channel jsonb);
create table public.companies(id text primary key,organization_id uuid,name text);
create table private.platform_admins(user_id uuid primary key,status text);
create table private.runtime_security_flags(flag text primary key,enabled boolean,details jsonb);
create table public.tenant_media_objects(id uuid primary key,organization_id uuid,object_key text,status text);
create table public.tenant_media_links(organization_id uuid,asset_id uuid,resource_type text,resource_id text,slot text);
do $$
declare rel regclass;
begin
  foreach rel in array array['public.reserves'::regclass,'public.chantiers'::regclass,'public.site_plans'::regclass,
    'public.inspection_projects'::regclass,'public.site_plan_progress'::regclass,
    'public.organization_memberships'::regclass,'public.profiles'::regclass,'public.companies'::regclass,
    'public.tenant_media_links'::regclass,'public.tenant_media_objects'::regclass,
    'storage.objects'::regclass,'storage.buckets'::regclass,'auth.users'::regclass,'auth.sessions'::regclass]
  loop execute format('alter table %s enable row level security',rel); end loop;
end $$;
\ir ../migrations/20261227101000_plan_v3_authority.sql
insert into auth.users(id,role,confirmed_at) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','authenticated',now());
insert into auth.sessions(id,user_id) select 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',id from auth.users;
insert into public.organization_memberships(organization_id,user_id,role,status,is_primary)
  select '00000000-0000-0000-0000-000000000001',id,'conducteur','active',true from auth.users;
insert into public.profiles(id,organization_id,role) select user_id,organization_id,role from public.organization_memberships;
insert into private.runtime_security_flags values ('private_media_storage',true,'{}');
insert into storage.buckets values ('photos',false),('documents',false);
insert into public.companies values ('c','00000000-0000-0000-0000-000000000001','demo');
insert into public.tenant_media_objects values ('cccccccc-cccc-cccc-cccc-cccccccccccc','00000000-0000-0000-0000-000000000001','demo.pdf','ready');
insert into public.tenant_media_links select organization_id,id,'site_plans','p','auto' from public.tenant_media_objects;
-- Confirm disabled-by-default revocation even after the content gate is enabled.
update private.plan_v3_fence set org='00000000-0000-0000-0000-000000000001',site='site';
update public.organization_memberships set status='revoked';
update public.organization_memberships set status='active';
do $$
declare r text; proc regprocedure;
begin
  foreach r in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(r,'private.plan_v3_authority','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
       or has_table_privilege(r,'storage.objects','SELECT')
    then raise exception 'authority or storage grant leaked'; end if;
    for proc in select oid::regprocedure from pg_proc where pronamespace='private'::regnamespace
      and proname in ('plan_v3_authority_guard','plan_v3_authority_relations','plan_v3_authority_locked',
        'plan_v3_authority_admit','plan_v3_authority_switch','plan_v3_actor_live','plan_v3_policy_stamp')
    loop
      if has_function_privilege(r,proc,'EXECUTE') then raise exception 'Function grant leaked %',proc; end if;
    end loop;
  end loop;
end $$;
commit;

do $$
declare o uuid:='00000000-0000-0000-0000-000000000001';
begin
  if private.plan_v3_authority_locked(o,'site') then raise exception 'Enabled by default'; end if;
  update storage.buckets set public=true where id='photos';
  begin
    perform private.plan_v3_authority_switch(o,'site',true,repeat('1',32));
    raise exception 'Public storage allowed';
  exception when sqlstate '55000' then
    if sqlerrm<>'PLAN_V3_AUTHORITY_POLICY' then raise; end if;
  end;
  update storage.buckets set public=false;
  perform private.plan_v3_authority_switch(o,'site',true,repeat('1',32));
end $$;

do $$
declare o uuid:='00000000-0000-0000-0000-000000000001';
  actor uuid:='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'; session_id uuid:='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  q text;
begin
  if private.plan_v3_authority_locked(o,'site') is not true
     or private.plan_v3_authority_locked(o,'other')
     or private.plan_v3_actor_live(o,'site',actor,session_id) is not true
     or private.plan_v3_actor_live(o,'site',actor,actor)
  then raise exception 'Unexpected scope or session'; end if;
  foreach q in array array[
    $q$update public.organization_memberships set status='revoked'$q$,
    $q$update public.organization_memberships set role='observateur',role_version=2$q$,
    $q$update public.organization_memberships set permissions_override='{"canEdit":false}'$q$,
    $q$update public.organization_memberships set organization_id='fc0ff1ce-aabb-4cab-8000-0123456789ab'$q$,
    $q$insert into public.organization_memberships(organization_id,user_id,status,is_primary)
         select 'fc0ff1ce-aabb-4cab-8000-0123456789ab',id,'active',true from auth.users$q$,
    $q$insert into private.platform_admins select id,'active' from auth.users$q$,
    $q$update public.profiles set company_id='other'$q$,
    $q$delete from public.profiles$q$,
    $q$update public.companies set name='other'$q$,
    $q$update private.runtime_security_flags set enabled=false$q$,
    $q$update public.tenant_media_objects set status='delete_pending'$q$,
    $q$insert into public.tenant_media_objects(organization_id,id,status)
         values ('00000000-0000-0000-0000-000000000001','dddddddd-dddd-dddd-dddd-dddddddddddd','pending')$q$,
    $q$delete from public.tenant_media_links$q$,
    $q$truncate public.organization_memberships$q$,
    $q$update private.plan_v3_fence set org=null,site=null$q$
  ] loop
    begin
      execute q;
      raise exception 'Legacy write allowed %',q;
    exception when sqlstate '55000' then
      if sqlerrm<>'PLAN_V3_AUTHORITY_FENCED' then raise; end if;
    end;
  end loop;
  update public.profiles set last_read_by_channel='{}';
  insert into public.companies values ('elsewhere','fc0ff1ce-aabb-4cab-8000-0123456789ab','unchanged');
  begin
    update public.companies set organization_id=o where id='elsewhere';
    raise exception 'NEW scope not fenced';
  exception when sqlstate '55000' then null;
  end;
  -- Auth-managed bans and session revocations remain immediate.
  update auth.users set banned_until=now()+interval '1 hour';
  if private.plan_v3_actor_live(o,'site',actor,session_id) then raise exception 'Banned account'; end if;
  update auth.users set banned_until=null,deleted_at=now();
  if private.plan_v3_actor_live(o,'site',actor,session_id) then raise exception 'Deleted account'; end if;
  update auth.users set deleted_at=null;
  update auth.sessions set not_after=now()-interval '1 minute';
  if private.plan_v3_actor_live(o,'site',actor,session_id) then raise exception 'Expired session'; end if;
  delete from auth.sessions;
  if private.plan_v3_actor_live(o,'site',actor,session_id) then raise exception 'Revoked session'; end if;
  insert into auth.sessions values(session_id,actor,null);
end $$;

-- Catalog drift must disable publication, including policy-only changes.
begin;
alter table public.tenant_media_objects disable trigger bt_v3_auth_rows;
do $$ begin
  if private.plan_v3_authority_locked('00000000-0000-0000-0000-000000000001','site')
  then raise exception 'Disabled trigger'; end if;
end $$;
rollback;
begin;
alter table public.profiles disable row level security;
do $$ begin
  if private.plan_v3_authority_locked('00000000-0000-0000-0000-000000000001','site')
  then raise exception 'Disabled RLS'; end if;
end $$;
rollback;
begin;
create policy changed_for_fixture on public.tenant_media_links for select using(false);
do $$ begin
  if private.plan_v3_authority_locked('00000000-0000-0000-0000-000000000001','site')
  then raise exception 'Changed policy'; end if;
end $$;
rollback;

begin;
select private.plan_v3_admit(org,site,'pin',repeat('2',32)) from private.plan_v3_fence;
update public.tenant_media_links set slot='new';
do $$ begin
  update public.organization_memberships set role='admin';
  raise exception 'Reserve receipt accepted as authority receipt';
exception when sqlstate '55000' then null;
end $$;
rollback;
begin;
select private.plan_v3_authority_admit(org,site,repeat('3',32)) from private.plan_v3_fence;
update public.organization_memberships set status='suspended';
rollback;
do $$
declare o uuid:='00000000-0000-0000-0000-000000000001';
begin
  if exists(select from public.organization_memberships where status<>'active') then raise exception 'Rollback failed'; end if;
  if private.plan_v3_authority_admit(o,'site',repeat('3',32))<>repeat('3',32) then raise exception 'Wrong nonce'; end if;
  update public.organization_memberships set status='revoked';
  if private.plan_v3_actor_live(o,'site','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb')
  then raise exception 'Revoked membership'; end if;
end $$;
do $$
declare o uuid:='00000000-0000-0000-0000-000000000001';
begin
  begin
    update public.organization_memberships set status='active';
    raise exception 'Transaction receipt reused';
  exception when sqlstate '55000' then null;
  end;
  begin
    perform private.plan_v3_authority_admit(o,'site',repeat('3',32));
    raise exception 'Nonce replay';
  exception when unique_violation then null;
  end;
  perform private.plan_v3_authority_switch(o,'site',false,repeat('4',32));
end $$;
update private.plan_v3_fence set org=null,site=null;
update public.organization_memberships set status='active';
