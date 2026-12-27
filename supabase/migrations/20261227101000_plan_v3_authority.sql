-- Apply atomically after plan_v3_fence. No automatic activation, login,
-- storage grant, object download or change to Supabase-managed tables.
-- The operator first closes D1 reads and drains all old publishers. Only
-- after a fresh D1 mutation claim has durably blocked every generation may
-- the isolated writer use its server-generated nonce in this transaction.
-- PostgreSQL cannot attest to D1, JWT verification or a direct R2/KV write.
-- Keep these external interlocks mandatory, including for administrative DDL.
create table private.plan_v3_authority (
  singleton boolean primary key default true check(singleton),
  org uuid, site text, policy_stamp bytea,
  check ((org is null and site is null and policy_stamp is null) or
         (org is not null and site is not null and policy_stamp is not null))
);
insert into private.plan_v3_authority default values;
alter table private.plan_v3_authority enable row level security;
revoke all on private.plan_v3_authority from public,anon,authenticated,service_role;

-- A new nonce cannot be reused as a content permit or the other way round.
-- A content receipt covers the media links maintained by the existing
-- sync_media_resource_links trigger, never membership or role changes.
alter table private.plan_v3_receipts add column intent text not null default 'reserve'
  check(intent in ('reserve','authority','switch'));

create function private.plan_v3_authority_relations() returns regclass[]
language sql stable set search_path='' as $$
  select array['public.organization_memberships'::regclass,'public.profiles'::regclass,
    'public.companies'::regclass,'private.platform_admins'::regclass,
    'private.runtime_security_flags'::regclass,'public.tenant_media_objects'::regclass,
    'public.tenant_media_links'::regclass];
$$;
revoke all on function private.plan_v3_authority_relations() from public,anon,authenticated,service_role;

create function private.plan_v3_authority_guard() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  target private.plan_v3_authority%rowtype;
  before_org uuid; after_org uuid; before_user uuid; after_user uuid;
  scope_hit boolean := false;
  media boolean := false;
begin
  -- Always take the shared lock, even while disabled. Enabling waits for
  -- previous changes. A stale REPEATABLE READ transaction cannot skip it.
  select * into strict target from private.plan_v3_authority where singleton for share;
  if target.org is null then return null; end if;
  if tg_op='TRUNCATE' or tg_table_name='plan_v3_fence' then
    raise exception 'PLAN_V3_AUTHORITY_FENCED' using errcode='55000';
  end if;

  if tg_table_name='runtime_security_flags' then
    scope_hit := (tg_op<>'INSERT' and old.flag='private_media_storage')
              or (tg_op<>'DELETE' and new.flag='private_media_storage');
  elsif tg_table_name='platform_admins' then
    if tg_op<>'INSERT' then before_user:=old.user_id; end if;
    if tg_op<>'DELETE' then after_user:=new.user_id; end if;
  else
    if tg_op<>'INSERT' then before_org:=old.organization_id; end if;
    if tg_op<>'DELETE' then after_org:=new.organization_id; end if;
    if tg_table_name='organization_memberships' then
      -- A higher-priority active membership in ANOTHER organization can
      -- replace the principal chosen by auth_user_org and server_get_media_candidates.
      if tg_op<>'INSERT' then before_user:=old.user_id; end if;
      if tg_op<>'DELETE' then after_user:=new.user_id; end if;
    elsif tg_table_name='profiles' then
      if tg_op='UPDATE' and
        (old.id,old.organization_id,old.role,old.role_label,old.company_id,old.permissions_override,old.email)
        is not distinct from
        (new.id,new.organization_id,new.role,new.role_label,new.company_id,new.permissions_override,new.email)
      then return null; end if;
      if tg_op<>'INSERT' then before_user:=old.id; end if;
      if tg_op<>'DELETE' then after_user:=new.id; end if;
    elsif tg_table_name='companies' then
      if tg_op='UPDATE' and (old.id,old.organization_id,old.name)
        is not distinct from (new.id,new.organization_id,new.name) then return null; end if;
    elsif tg_table_name in ('tenant_media_links','tenant_media_objects') then
      -- The actual candidate RPC matches both legacy URLs and object keys
      -- before filtering links, including pending media. A new matching
      -- object may not have a link yet. Protect both sides of tenant moves.
      media:=true;
    end if;
    scope_hit:=before_org=target.org or after_org=target.org;
  end if;

  if scope_hit is not true and (before_user is not null or after_user is not null) then
    select exists(select from public.organization_memberships m
      where m.organization_id=target.org and m.user_id in (before_user,after_user)) into scope_hit;
  end if;
  if scope_hit is true and not exists (
    select from private.plan_v3_receipts r where r.tx=pg_current_xact_id()
      and r.org=target.org and r.site=target.site
      and (r.intent='authority' or (media and r.intent='reserve'))
  ) then
    raise exception 'PLAN_V3_AUTHORITY_FENCED' using errcode='55000';
  end if;
  return null;
end $$;
revoke all on function private.plan_v3_authority_guard() from public,anon,authenticated,service_role;

do $$
declare rel regclass;
begin
  foreach rel in array private.plan_v3_authority_relations() || array['private.plan_v3_fence'::regclass] loop
    execute format('create trigger bt_v3_auth_rows after insert or update or delete on %s for each row execute function private.plan_v3_authority_guard()',rel);
    execute format('create trigger bt_v3_auth_truncate before truncate on %s for each statement execute function private.plan_v3_authority_guard()',rel);
    execute format('alter table %s enable always trigger bt_v3_auth_rows',rel);
    execute format('alter table %s enable always trigger bt_v3_auth_truncate',rel);
  end loop;
end $$;

-- Catalog checks complement the deployment freeze. A disabled trigger,
-- relaxed RLS, changed policy/function, privilege drift or public bucket
-- closes the pilot on the next live check. This never grants storage access.
create function private.plan_v3_policy_stamp() returns bytea
language plpgsql volatile security definer set search_path='' as $$
declare
  guarded regclass[]:=private.plan_v3_authority_relations() || array['private.plan_v3_fence'::regclass];
  relevant regclass[]:=guarded || array['public.chantiers'::regclass,'public.reserves'::regclass,
    'public.site_plans'::regclass,'public.inspection_projects'::regclass,'public.site_plan_progress'::regclass,
    'storage.objects'::regclass,'storage.buckets'::regclass,'auth.users'::regclass,'auth.sessions'::regclass,
    'private.plan_v3_authority'::regclass,'private.plan_v3_receipts'::regclass];
  stamp jsonb;
begin
  if exists (
    select from unnest(guarded) as r(rel) cross join
      (values ('bt_v3_auth_rows',29),('bt_v3_auth_truncate',34)) as expected(name,kind)
    where not exists (
      select from pg_catalog.pg_trigger t
      where t.tgrelid=r.rel and t.tgname=expected.name and t.tgtype=expected.kind
        and t.tgenabled='A' and t.tgqual is null and t.tgattr=''::int2vector
        and t.tgfoid='private.plan_v3_authority_guard()'::regprocedure
    )
  ) or exists (
    select from pg_catalog.pg_class c where c.oid=any(relevant) and not c.relrowsecurity
      and c.oid not in ('private.platform_admins'::regclass,'private.runtime_security_flags'::regclass)
  ) or not exists (
    select from private.runtime_security_flags where flag='private_media_storage' and enabled
  ) or (select count(*) from storage.buckets where id in ('photos','documents') and public is false)<>2
  then return null; end if;

  select jsonb_build_array(
    (select jsonb_agg(jsonb_build_array(c.oid,c.relowner,c.relrowsecurity,c.relforcerowsecurity,c.relacl::text)
       order by c.oid) from pg_catalog.pg_class c where c.oid=any(relevant)),
    (select jsonb_agg(jsonb_build_array(a.attrelid,a.attnum,a.attacl::text) order by a.attrelid,a.attnum)
       from pg_catalog.pg_attribute a where a.attrelid=any(relevant) and a.attacl is not null),
    (select jsonb_agg(to_jsonb(p) order by p.oid) from pg_catalog.pg_policy p where p.polrelid=any(relevant)),
    (select jsonb_agg(jsonb_build_array(f.oid,f.proowner,f.prosecdef,f.proconfig,f.proacl::text,f.prosrc)
       order by f.oid) from pg_catalog.pg_proc f where f.pronamespace='public'::regnamespace and
       (f.proname like 'auth\_%' escape '\' or f.proname in ('get_authorization_context_for_user',
       'reserve_matches_current_user_company','plan_open_visible','plan_compare_visible','server_plan_open',
       'server_plan_read_v2','server_get_media_candidates','server_get_private_media_storage_status'))),
    (select jsonb_agg(jsonb_build_array(r.oid,r.rolbypassrls,r.rolsuper,r.rolinherit) order by r.oid)
       from pg_catalog.pg_roles r where r.rolname in ('anon','authenticated','service_role')),
    (select jsonb_agg(to_jsonb(m) order by m.oid) from pg_catalog.pg_auth_members m
       where m.member in ('anon'::regrole,'authenticated'::regrole,'service_role'::regrole))
  ) into stamp;
  return sha256(convert_to(stamp::text,'UTF8'));
end $$;
revoke all on function private.plan_v3_policy_stamp() from public,anon,authenticated,service_role;

create function private.plan_v3_authority_locked(p_org uuid,p_site text) returns boolean
language plpgsql volatile security definer set search_path='' as $$
declare a private.plan_v3_authority%rowtype;
begin
  if private.plan_v3_locked(p_org,p_site) is not true then return false; end if;
  select * into strict a from private.plan_v3_authority where singleton for share;
  return coalesce(a.org=p_org and a.site=p_site and a.policy_stamp=private.plan_v3_policy_stamp(),false);
end $$;
revoke all on function private.plan_v3_authority_locked(uuid,text) from public,anon,authenticated,service_role;

-- Operator only. Disable after D1 quarantine BEFORE removing the content
-- fence. A damaged policy must never prevent this emergency off switch.
create function private.plan_v3_authority_switch(p_org uuid,p_site text,p_enabled boolean,p_nonce text)
returns text language plpgsql security definer set search_path='' as $$
declare a private.plan_v3_authority%rowtype; stamp bytea;
begin
  if p_enabled is null or p_org is null or p_site is null then
    raise exception 'PLAN_V3_AUTHORITY_SCOPE' using errcode='22023';
  end if;
  perform 1 from private.plan_v3_fence where singleton for share;
  select * into strict a from private.plan_v3_authority where singleton for update;
  if p_enabled then
    if a.org is not null or private.plan_v3_locked(p_org,p_site) is not true then
      raise exception 'PLAN_V3_AUTHORITY_SCOPE' using errcode='55000';
    end if;
    stamp:=private.plan_v3_policy_stamp();
    if stamp is null then raise exception 'PLAN_V3_AUTHORITY_POLICY' using errcode='55000'; end if;
  elsif a.org is distinct from p_org or a.site is distinct from p_site then
    raise exception 'PLAN_V3_AUTHORITY_SCOPE' using errcode='55000';
  end if;
  insert into private.plan_v3_receipts(nonce,org,site,intent) values(p_nonce,p_org,p_site,'switch');
  update private.plan_v3_authority set org=case when p_enabled then p_org end,
    site=case when p_enabled then p_site end,policy_stamp=stamp where singleton;
  return p_nonce;
end $$;
revoke all on function private.plan_v3_authority_switch(uuid,text,boolean,text) from public,anon,authenticated,service_role;

create function private.plan_v3_authority_admit(p_org uuid,p_site text,p_nonce text) returns text
language plpgsql security definer set search_path='' as $$
begin
  if private.plan_v3_authority_locked(p_org,p_site) is not true then
    raise exception 'PLAN_V3_AUTHORITY_FENCED' using errcode='55000';
  end if;
  insert into private.plan_v3_receipts(nonce,org,site,intent) values(p_nonce,p_org,p_site,'authority');
  return p_nonce;
end $$;
revoke all on function private.plan_v3_authority_admit(uuid,text,text) from public,anon,authenticated,service_role;

-- The caller has already verified the JWT. Recheck the exact user/session
-- on the primary for every request. Never return an object, object key,
-- token or ACL. D1 still checks the exact grant and plan. In particular,
-- an expired, deleted, banned or logged-out principal cannot use old data.
create function private.plan_v3_actor_live(p_org uuid,p_site text,p_actor uuid,p_session uuid) returns boolean
language plpgsql volatile security definer set search_path='' as $$
begin
  if private.plan_v3_authority_locked(p_org,p_site) is not true then return false; end if;
  return exists (
    select from auth.users u join auth.sessions s on s.user_id=u.id
    join public.organization_memberships m on m.user_id=u.id and m.organization_id=p_org
    join public.profiles p on p.id=u.id and p.organization_id=m.organization_id
    left join private.platform_admins a on a.user_id=u.id and a.status='active'
    where u.id=p_actor and s.id=p_session and u.role='authenticated'
      and u.confirmed_at is not null and u.deleted_at is null and u.is_anonymous is false
      and (u.banned_until is null or u.banned_until<=clock_timestamp())
      and (s.not_after is null or s.not_after>clock_timestamp())
      and m.status='active' and (m.role in ('admin','conducteur','chef_equipe') or a.user_id is not null)
      and p.role=case when a.user_id is not null then 'super_admin' else m.role end
      and p.company_id is not distinct from m.company_id
      and coalesce(p.permissions_override,'{}'::jsonb)=coalesce(m.permissions_override,'{}'::jsonb)
      -- Media selection does not use created_at to break ties. Reject
      -- any ambiguous principal rather than deriving a broader grant.
      and not exists (
        select from public.organization_memberships x
        where x.user_id=u.id and x.status='active' and x.organization_id<>p_org
          and (x.is_primary is null or m.is_primary is null or x.updated_at is null or m.updated_at is null
               or (x.is_primary,x.updated_at)>=(m.is_primary,m.updated_at))
      )
  );
end $$;
revoke all on function private.plan_v3_actor_live(uuid,text,uuid,uuid) from public,anon,authenticated,service_role;
