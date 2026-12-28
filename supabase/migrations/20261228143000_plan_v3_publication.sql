-- Install atomically after plan_v3_d1. No login, execute grant, initial
-- approval, cutover, or modification to an existing policy or function.
create table private.plan_v3_publication_approvals (
  org uuid not null,
  site text not null check(length(site) between 1 and 255 and btrim(site)=site and site<>'*'),
  baseline uuid not null,
  actor uuid not null,
  reader regrole not null,
  role text not null check(role in ('admin','conducteur','chef_equipe')),
  role_version bigint not null check(role_version>0),
  company_id text,
  permissions_override jsonb not null check(jsonb_typeof(permissions_override)='object'),
  approved_at timestamptz not null default clock_timestamp(),
  approved_until timestamptz not null,
  revoked boolean not null default false,
  primary key (baseline,actor),
  check (isfinite(approved_at) and isfinite(approved_until) and approved_until>approved_at)
);
alter table private.plan_v3_publication_approvals enable row level security;
revoke all on private.plan_v3_publication_approvals from public,anon,authenticated,service_role;

-- The only permitted change for this actor and immutable baseline is
-- permanent revocation. A fresh approval requires a fresh baseline.
create function private.plan_v3_publication_guard() returns trigger
language plpgsql set search_path='' as $$
begin
  if tg_op='INSERT' then
    new.approved_at:=clock_timestamp();
    return new;
  elsif tg_op='UPDATE' then
    if not old.revoked and new.revoked and
       (to_jsonb(old)-'revoked')=(to_jsonb(new)-'revoked') then
      return new;
    end if;
  end if;
  raise exception 'PLAN_V3_APPROVAL_IMMUTABLE' using errcode='55000';
end $$;
revoke all on function private.plan_v3_publication_guard() from public,anon,authenticated,service_role;
create trigger bt_v3_pub_rows before insert or update or delete on private.plan_v3_publication_approvals
  for each row execute function private.plan_v3_publication_guard();
create trigger bt_v3_pub_truncate before truncate on private.plan_v3_publication_approvals
  for each statement execute function private.plan_v3_publication_guard();
alter table private.plan_v3_publication_approvals enable always trigger bt_v3_pub_rows;
alter table private.plan_v3_publication_approvals enable always trigger bt_v3_pub_truncate;

-- The login cannot choose a user, provide claims, or read the underlying
-- tables. The owner resolves only the full preapproved, fenced roster.
create function private.plan_v3_publication_directory(
  p_org uuid,p_site text,p_baseline uuid,p_nonce text
) returns table (
  org uuid,site text,baseline uuid,nonce text,actor uuid,actor_name text,
  role text,company_id text,role_version bigint,permissions_override jsonb,
  permissions jsonb,approved_until_ms bigint
) language plpgsql volatile security definer set search_path='' as $$
declare
  login oid;
  found_rows bigint;
begin
  select r.oid into login from pg_catalog.pg_roles r
    where r.rolname=session_user and r.rolcanlogin and not r.rolsuper and not r.rolbypassrls
      and not r.rolcreaterole and not r.rolcreatedb and not r.rolreplication
      and r.rolname not in ('anon','authenticated','service_role','authenticator','postgres')
      and not exists(select from pg_catalog.pg_auth_members g where g.member=r.oid);
  if login is null or pg_is_in_recovery() or current_setting('transaction_read_only')<>'on'
     or current_setting('transaction_isolation')<>'repeatable read'
     or p_nonce is null or p_nonce !~ '^[0-9a-f]{32}$'
     or not exists (
       select from pg_catalog.pg_class c
       where c.oid='private.plan_v3_publication_approvals'::regclass and c.relrowsecurity
     )
     or exists (
       select from (values ('bt_v3_pub_rows',31),('bt_v3_pub_truncate',34)) expected(name,kind)
       where not exists (
         select from pg_catalog.pg_trigger t
         where t.tgrelid='private.plan_v3_publication_approvals'::regclass
           and t.tgname=expected.name and t.tgtype=expected.kind and t.tgenabled='A'
           and t.tgqual is null and t.tgattr=''::int2vector
           and t.tgfoid='private.plan_v3_publication_guard()'::regprocedure
       )
     )
     or not exists (
       select from private.plan_v3_authority a
       join private.plan_v3_fence f on f.singleton and f.org=a.org and f.site=a.site
       where a.singleton and a.org=p_org and a.site=p_site and a.d1_baseline=p_baseline
         and a.policy_stamp=private.plan_v3_policy_stamp()
     )
     or not exists (
       select from private.plan_v3_publication_approvals b
       where b.baseline=p_baseline and b.org=p_org and b.site=p_site and b.reader=login
     )
  then raise exception 'PLAN_V3_PUBLICATION_DENIED' using errcode='42501'; end if;

  -- Pin 20260810192253 and one reviewed, semantically identical wrapper
  -- of auth_is_platform_admin. Keep each body, language and config together.
  if exists (
    select from (values
      ('public.auth_user_org()'::regprocedure,'sql','88aa49ccb0ca61e284ea46c22ed77c089d851a5016b423932f932b887b009230'),
      ('public.auth_user_role()'::regprocedure,'plpgsql','cdcbc76f8367b1c2191e5ef33a33148677374cf13471dd2989aa31e7023c5d7b'),
      ('public.auth_is_platform_admin()'::regprocedure,'sql','595f026b0c6978e09c52a322dcbeb9dd398bf0bbc2937815bbe04559ba57ed1e'),
      ('public.auth_user_has_permission(text)'::regprocedure,'plpgsql','305cda5216259efa50eed410b4e2e57a743c32b647dc85bb50f94e64476924bf')
    ) expected(fn,lang,source_hash)
    where not exists (
      select from pg_catalog.pg_proc p join pg_catalog.pg_language l on l.oid=p.prolang
      where p.oid=expected.fn and p.prosecdef and p.provolatile='s' and p.prokind='f'
        and (
          (l.lanname=expected.lang and p.proconfig=array['search_path=""']
            and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=expected.source_hash)
          or
          (p.oid='public.auth_is_platform_admin()'::regprocedure and l.lanname='plpgsql'
            and p.proconfig=array['search_path=""','plan_cache_mode=force_generic_plan']
            and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=
              '14465332bd07e53d0943183513c29c19267e59bb18b8129abe517082b1ae448d')
        )
    )
  ) then raise exception 'PLAN_V3_PUBLICATION_DENIED' using errcode='42501'; end if;

  return query
    select b.org,b.site,b.baseline,p_nonce,b.actor,p.name::text,m.role,m.company_id,m.role_version,
      m.permissions_override,
      -- Only the seven plan flags and three permitted roles. Apply only
      -- explicit booleans. Any malformed override invalidates the roster.
      jsonb_build_object(
        'canCreate',true,'canEdit',true,'canEditOwn',true,'canMovePins',true,
        'canDelete',m.role='admin','canExport',m.role in ('admin','conducteur'),
        'canEditChantier',m.role in ('admin','conducteur')
      ) || coalesce((
        select jsonb_object_agg(k.key,k.value) from jsonb_each(m.permissions_override) k
        where k.key in ('canCreate','canEdit','canEditOwn','canMovePins','canDelete','canExport','canEditChantier')
      ),'{}'::jsonb),
      floor(extract(epoch from b.approved_until)*1000)::bigint
    from private.plan_v3_publication_approvals b
    join auth.users u on u.id=b.actor
    join public.organization_memberships m on m.user_id=b.actor and m.organization_id=b.org
    join public.profiles p on p.id=b.actor and p.organization_id=b.org
    where b.org=p_org and b.site=p_site and b.baseline=p_baseline and b.reader=login and not b.revoked
      and b.approved_at<=clock_timestamp() and b.approved_until>clock_timestamp()
      and u.role='authenticated' and u.confirmed_at is not null and u.deleted_at is null
      and u.is_anonymous is false and (u.banned_until is null or u.banned_until<=clock_timestamp())
      and m.status='active' and m.role=b.role and m.role_version=b.role_version
      and m.company_id is not distinct from b.company_id and m.permissions_override=b.permissions_override
      and p.role=m.role and p.company_id is not distinct from m.company_id
      and coalesce(p.permissions_override,'{}'::jsonb)=m.permissions_override
      and not exists (
        select from jsonb_each(m.permissions_override) k
        where k.key !~ '^can[A-Z][A-Za-z0-9]{0,62}$' or jsonb_typeof(k.value)<>'boolean'
      )
      and not exists (select from private.platform_admins pa where pa.user_id=b.actor and pa.status='active')
      and not exists (
        select from public.organization_memberships x
        where x.user_id=m.user_id and x.status='active' and x.organization_id<>m.organization_id
          and (x.is_primary is null or m.is_primary is null or x.updated_at is null or m.updated_at is null
            or (x.is_primary,x.updated_at)>=(m.is_primary,m.updated_at))
      );
  get diagnostics found_rows=row_count;
  if found_rows=0 or found_rows<>(
    select count(*) from private.plan_v3_publication_approvals b where b.baseline=p_baseline
  ) then raise exception 'PLAN_V3_PUBLICATION_DENIED' using errcode='42501'; end if;
end $$;
revoke all on function private.plan_v3_publication_directory(uuid,text,uuid,text)
  from public,anon,authenticated,service_role;
