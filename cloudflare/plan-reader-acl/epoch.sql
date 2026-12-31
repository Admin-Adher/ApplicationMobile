-- Install as one transaction. This does not grant access to any plan.
-- The application must compare the exact version on its private, immutable
-- projection with a fresh authenticated stamp BEFORE releasing any data.
-- On a miss use a new, fully authorized source read or deny the request.
set local lock_timeout = '2s';
set local search_path = '';

create table private.plan_reader_versions_v1 (
  slot smallint primary key check (slot between 0 and 127),
  generation uuid not null default gen_random_uuid()
);
alter table private.plan_reader_versions_v1 enable row level security;
revoke all on private.plan_reader_versions_v1 from public, anon, authenticated, service_role;
insert into private.plan_reader_versions_v1(slot) select generate_series(0,127);

create function private.plan_reader_sources_v1() returns regclass[]
language sql stable set search_path = ''
as $sources$
  select array[
    'public.organization_memberships'::regclass, 'private.platform_admins'::regclass,
    'public.profiles'::regclass, 'public.companies'::regclass,
    'private.runtime_security_flags'::regclass,
    'public.tenant_media_objects'::regclass, 'public.tenant_media_links'::regclass,
    'public.chantiers'::regclass, 'public.site_plans'::regclass,
    'public.inspection_projects'::regclass, 'public.reserves'::regclass,
    'public.site_plan_progress'::regclass,
    'private.plan_reviews'::regclass, 'private.plan_room_references'::regclass,
    'private.plan_preparation'::regclass
  ]
$sources$;
revoke all on function private.plan_reader_sources_v1() from public, anon, authenticated, service_role;

-- A version update commits or rolls back WITH its source row. There is no
-- asynchronous webhook or max(sequence) race between out-of-order commits.
-- Generate another value even for a second change inside the same transaction.
create function private.plan_reader_changed_v1() returns trigger
language plpgsql security definer set search_path = ''
as $changed$
declare
  home smallint := pg_backend_pid() % 128;
begin
  if tg_op = 'UPDATE' then
    -- Ignore non-authoritative profile/UI activity and housekeeping.
    if tg_table_name = 'profiles' then
      if (old.id,old.organization_id,old.role,old.company_id,old.permissions_override)
          is not distinct from
         (new.id,new.organization_id,new.role,new.company_id,new.permissions_override)
      then return null; end if;
    elsif tg_table_name = 'companies' then
      if (old.id,old.organization_id,old.name)
          is not distinct from (new.id,new.organization_id,new.name)
      then return null; end if;
    elsif tg_table_name = 'reserves' then
      if (old.id,old.organization_id,old.chantier_id,old.plan_id,old.company,old.companies,
          old.title,old.status,old.kind,old.plan_number,old.plan_x,old.plan_y,old.deleted_at,old.archived_at)
          is not distinct from
         (new.id,new.organization_id,new.chantier_id,new.plan_id,new.company,new.companies,
          new.title,new.status,new.kind,new.plan_number,new.plan_x,new.plan_y,new.deleted_at,new.archived_at)
      then return null; end if;
    elsif tg_table_name = 'plan_preparation' then
      if (old.org,old.site,old.plan,old.asset,old.source,old.version,old.etag,old.r2_manifest,old.payload)
          is not distinct from
         (new.org,new.site,new.plan,new.asset,new.source,new.version,new.etag,new.r2_manifest,new.payload)
      then return null; end if;
    end if;
  end if;
  -- Writers prefer a stable per-backend slot. Skip any held by other
  -- transactions instead of serializing unrelated updates on a single row.
  update private.plan_reader_versions_v1 set generation=gen_random_uuid()
   where slot=(select v.slot from private.plan_reader_versions_v1 v
                order by (v.slot=home) desc, v.slot limit 1 for update skip locked);
  if not found then raise exception 'Plan reader version unavailable' using errcode='55P03'; end if;
  return null;
end
$changed$;
revoke all on function private.plan_reader_changed_v1() from public, anon, authenticated, service_role;

do $install$
declare src regclass;
begin
  foreach src in array private.plan_reader_sources_v1() loop
    execute format('create trigger bt_reader_rows_v1 after insert or update or delete on %s for each row execute function private.plan_reader_changed_v1()',src);
    execute format('create trigger bt_reader_clear_v1 after truncate on %s for each statement execute function private.plan_reader_changed_v1()',src);
    execute format('alter table %s enable always trigger bt_reader_rows_v1, enable always trigger bt_reader_clear_v1',src);
  end loop;
end
$install$;

-- Policy changes, schema replacement, ACL changes, and disabling/re-enabling
-- a trigger must invalidate previous decisions, even without business writes.
-- Catalog row versions cover definition and ownership changes without
-- deparsing every function or scanning business tables on the read path.
-- A restore/clone must start with new version slots before serving traffic.
create function private.plan_reader_epoch_v1() returns text
language plpgsql stable security definer
set search_path = '' set plan_cache_mode = 'force_generic_plan'
as $epoch$
declare
  src regclass[] := private.plan_reader_sources_v1();
  rels regclass[] := src || array[
    'auth.users'::regclass,'auth.sessions'::regclass,'storage.buckets'::regclass,
    'private.plan_preparation_sources'::regclass,'private.plan_reader_versions_v1'::regclass
  ];
  result text;
begin
  with hooks as materialized (
    select t.oid, t.xmin::text as version
    from pg_catalog.pg_trigger t
    where t.tgrelid=any(src) and t.tgfoid='private.plan_reader_changed_v1()'::regprocedure
      and t.tgenabled='A' and t.tgqual is null and t.tgattr=''::int2vector
      and t.tgnargs=0 and not t.tgdeferrable and not t.tgisinternal
      and ((t.tgname='bt_reader_rows_v1' and t.tgtype=29) or
           (t.tgname='bt_reader_clear_v1' and t.tgtype=32))
  )
  select encode(sha256(convert_to(jsonb_build_array(
    (select string_agg(generation::text,',' order by slot) from private.plan_reader_versions_v1),
    (select jsonb_agg(jsonb_build_array(oid,version) order by oid) from hooks),
    (select jsonb_agg(jsonb_build_array(c.oid,c.relowner,c.relrowsecurity,c.relforcerowsecurity,c.relacl::text)
        order by c.oid) from pg_catalog.pg_class c where c.oid=any(rels)),
    (select jsonb_agg(jsonb_build_array(a.attrelid,a.attnum,a.attacl::text) order by a.attrelid,a.attnum)
        from pg_catalog.pg_attribute a where a.attrelid=any(rels) and a.attacl is not null),
    (select jsonb_agg(jsonb_build_array(p.oid,p.xmin::text) order by p.oid)
        from pg_catalog.pg_policy p where p.polrelid=any(rels)),
    (select jsonb_agg(jsonb_build_array(v.oid,v.xmin::text) order by v.oid)
        from pg_catalog.pg_rewrite v where v.ev_class=any(rels)),
    (select jsonb_agg(jsonb_build_array(n.oid,n.nspacl::text) order by n.oid)
        from pg_catalog.pg_namespace n where n.nspname in ('public','private','storage','auth')),
    (select jsonb_agg(jsonb_build_array(p.oid,p.xmin::text) order by p.oid)
        from pg_catalog.pg_proc p
        where (p.pronamespace='public'::regnamespace and
          (p.proname like 'auth\_%' escape '\' or p.proname in (
            'get_authorization_context_for_user','chantier_visible_to_current_user',
            'reserve_matches_current_user_company','plan_open_visible','plan_compare_visible',
            'server_plan_open','server_plan_read_v2','server_get_media_candidates',
            'server_get_private_media_storage_status','server_read_media_access','server_read_media_batch',
            'plan_review_memory','plan_room_candidates','plan_room_examples','plan_reader_stamp_v1')))
          or (p.pronamespace='auth'::regnamespace and p.proname in ('uid','jwt','role'))
          or (p.pronamespace='private'::regnamespace and p.proname in (
            'plan_reader_sources_v1','plan_reader_changed_v1','plan_reader_epoch_v1'))),
    (select jsonb_agg(jsonb_build_array(r.oid,r.rolbypassrls,r.rolsuper,r.rolinherit) order by r.oid)
        from pg_catalog.pg_roles r where r.rolname in ('anon','authenticated','service_role')),
    (select jsonb_agg(jsonb_build_array(m.oid,m.xmin::text) order by m.oid)
        from pg_catalog.pg_auth_members m
        where m.member in ('anon'::regrole,'authenticated'::regrole,'service_role'::regrole)),
    (select jsonb_agg(jsonb_build_array(b.id,b.public) order by b.id)
        from storage.buckets b where b.id in ('documents','photos'))
  )::text,'UTF8')),'hex') into result
  where (select count(*) from hooks)=2*cardinality(src)
    and (select count(*) from private.plan_reader_versions_v1)=128
    and not pg_is_in_recovery();
  return result;
end
$epoch$;
revoke all on function private.plan_reader_epoch_v1() from public, anon, authenticated, service_role;

-- The API gateway validates the JWT. Recheck the live account/session on
-- every invocation; caller-supplied user IDs or role metadata are not inputs.
create function public.plan_reader_stamp_v1() returns jsonb
language plpgsql stable security definer
set search_path = '' set plan_cache_mode = 'force_generic_plan'
as $stamp$
declare
  claims jsonb := auth.jwt();
  actor uuid := auth.uid();
  deadline timestamptz;
  stamp text;
begin
  if current_setting('role',true) is distinct from 'authenticated'
     or actor is null or claims->>'sub' is distinct from actor::text
     or claims->>'role' is distinct from 'authenticated'
     or claims->>'aud' is distinct from 'authenticated'
     or coalesce(claims->>'is_anonymous','false') <> 'false'
     or claims->>'client_id' is not null
     or coalesce(claims->>'exp','') !~ '^[0-9]{1,11}$'
     or coalesce(claims->>'session_id','') !~ '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'
  then return null; end if;
  select least(s.not_after,to_timestamp((claims->>'exp')::double precision)) into deadline
    from auth.sessions s join auth.users u on u.id=s.user_id
   where s.id=(claims->>'session_id')::uuid and s.user_id=actor
     and s.oauth_client_id is null
     and u.aud='authenticated' and u.role='authenticated'
     and u.is_anonymous is false and u.deleted_at is null and u.confirmed_at is not null
     and (u.banned_until is null or u.banned_until<=statement_timestamp());
  if not found or deadline is null or deadline<=clock_timestamp() then return null; end if;
  stamp := private.plan_reader_epoch_v1();
  if stamp is null or deadline<=clock_timestamp() then return null; end if;
  return jsonb_build_object('actor',actor,'stamp',
    encode(sha256(convert_to('reader-v1:'||actor::text||':'||stamp,'UTF8')),'hex'));
end
$stamp$;
revoke all on function public.plan_reader_stamp_v1() from public, anon, authenticated, service_role;
grant execute on function public.plan_reader_stamp_v1() to authenticated;
