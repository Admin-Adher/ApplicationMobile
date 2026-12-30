-- Install atomically while authority is parked. No account is created,
-- admitted, impersonated or granted access. The live reader and publication
-- directory use different logins. A live result is never itself a D1 grant.
set local lock_timeout='1500ms';
do $$ begin
  perform from private.plan_v3_fence where singleton and org is null and drain_org is null for update;
  if not found then raise exception 'PLAN_V3_INACTIVE_REQUIRED' using errcode='55000'; end if;
  perform from private.plan_v3_authority where singleton and org is null and d1_baseline is null for update;
  if not found then raise exception 'PLAN_V3_INACTIVE_REQUIRED' using errcode='55000'; end if;
end $$;

-- A dedicated entry schema avoids granting the reader USAGE on private.
-- Do not add it to the schemas exposed by PostgREST.
create schema plan_v3_live;
revoke all on schema plan_v3_live from public,anon,authenticated,service_role;

-- A reviewed live pin binds one login and one actor to one baseline.
-- A staff pin additionally requires the corresponding publication approval.
-- A company reader is never a full publisher and must have its own company pin.
create table private.plan_v3_live_pins (
  org uuid not null,
  site text not null check(length(site) between 1 and 255 and btrim(site)=site and site<>'*'
    and site !~ '[[:cntrl:]]'),
  baseline uuid not null check(baseline<>'00000000-0000-0000-0000-000000000000'),
  actor uuid not null,
  reader regrole not null,
  role text not null check(role in ('admin','conducteur','chef_equipe','sous_traitant')),
  role_version bigint not null check(role_version between 1 and 9007199254740991),
  company_id text check(length(company_id) between 1 and 255 and btrim(company_id)=company_id
    and company_id<>'*' and company_id !~ '[[:cntrl:]]'),
  permissions_override jsonb not null check(jsonb_typeof(permissions_override)='object'),
  approved_at timestamptz not null default clock_timestamp(),
  approved_until timestamptz not null,
  revoked boolean not null default false,
  primary key (baseline,actor),
  check (role<>'sous_traitant' or company_id is not null),
  check (isfinite(approved_at) and isfinite(approved_until) and approved_until>approved_at
    and extract(epoch from approved_until)*1000<=9007199254740991)
);
alter table private.plan_v3_live_pins enable row level security;
revoke all on private.plan_v3_live_pins from public,anon,authenticated,service_role;
-- Reuse the immutable approval contract: database timestamp on insertion,
-- then permanent revocation only. Reapproval requires a new baseline.
create trigger bt_v3_live_rows before insert or update or delete on private.plan_v3_live_pins
  for each row execute function private.plan_v3_publication_guard();
create trigger bt_v3_live_truncate before truncate on private.plan_v3_live_pins
  for each statement execute function private.plan_v3_publication_guard();
alter table private.plan_v3_live_pins enable always trigger bt_v3_live_rows;
alter table private.plan_v3_live_pins enable always trigger bt_v3_live_truncate;

create function private.plan_v3_live_account(
  p_org uuid,p_site text,p_baseline uuid,p_actor uuid,p_session uuid
) returns table (
  actor uuid,session_id uuid,org uuid,site text,baseline uuid,actor_name text,
  role text,company_id text,role_version bigint,permissions_override jsonb,
  permissions jsonb,not_after_ms bigint
) language plpgsql volatile security definer set search_path='' as $$
declare
  login oid;
  found_rows bigint;
begin
  -- Check the real connection, never request claims or a caller-selected role.
  select r.oid into login from pg_catalog.pg_roles r
    where r.rolname=session_user and r.rolcanlogin and not r.rolinherit
      and not r.rolsuper and not r.rolbypassrls and not r.rolcreaterole
      and not r.rolcreatedb and not r.rolreplication
      and r.rolname not in ('postgres','anon','authenticated','service_role','authenticator')
      -- PG17 gives a non-superuser creator one administrative edge.
      -- Only the bootstrap superuser's admin-only edge to postgres is
      -- permitted. The reader itself can never be a member of any role.
      and not exists (
        select from pg_catalog.pg_auth_members g
        where g.member=r.oid or (g.roleid=r.oid and not exists (
          select from pg_catalog.pg_roles creator
          join pg_catalog.pg_roles bootstrap on bootstrap.oid=g.grantor
          where creator.oid=g.member and creator.rolname='postgres'
            and creator.rolcreaterole and not creator.rolsuper
            and bootstrap.oid=10 and bootstrap.rolsuper
            and g.admin_option and not g.inherit_option and not g.set_option
        ))
      );
  if login is null or current_setting('role')<>'none' or pg_is_in_recovery()
     or current_setting('transaction_read_only')<>'on'
     or current_setting('transaction_isolation')<>'repeatable read'
     or p_org is null or p_site is null or p_baseline is null or p_actor is null or p_session is null
     or not exists (
       select from private.plan_v3_live_pins b where b.reader=login and b.actor=p_actor
         and b.org=p_org and b.site=p_site and b.baseline=p_baseline and not b.revoked
         and b.approved_at<=clock_timestamp() and b.approved_until>clock_timestamp()
     )
     or exists (select from private.plan_v3_publication_approvals b where b.reader=login)
  then raise exception 'PLAN_V3_LIVE_DENIED' using errcode='42501'; end if;

  -- Direct grants and grants through PUBLIC both matter. Never alter shared
  -- privileges here. The two public read-only invitation/demo RPCs and the
  -- non-callable plan trigger must retain their reviewed definitions,
  -- without an individual grant. Extension tables (including pg_net) count.
  if has_database_privilege(login,current_database(),'CREATE')
     or has_schema_privilege(login,'private','USAGE')
     or has_schema_privilege(login,'plan_v3_live','USAGE WITH GRANT OPTION')
     or has_function_privilege(login,
       'private.plan_v3_live_account(uuid,text,uuid,uuid,uuid)'::regprocedure,'EXECUTE')
     or has_function_privilege(login,
       'plan_v3_live.plan_v3_live_account(uuid,text,uuid,uuid,uuid)'::regprocedure,'EXECUTE WITH GRANT OPTION')
     or exists (
       select from pg_catalog.pg_namespace n
       where n.nspname not in ('pg_catalog','pg_toast','information_schema')
         and n.nspname !~ '^pg_(toast_)?temp_[0-9]+$' and (
         has_schema_privilege(login,n.oid,'CREATE') or
         (
           exists (select from pg_catalog.pg_proc p join pg_catalog.pg_language l on l.oid=p.prolang
             where p.pronamespace=n.oid
             and p.oid<>'plan_v3_live.plan_v3_live_account(uuid,text,uuid,uuid,uuid)'::regprocedure
             and (has_schema_privilege(login,n.oid,'USAGE') or p.proowner=login or
                  exists (select from aclexplode(p.proacl) acl where acl.grantee=login))
             and has_function_privilege(login,p.oid,'EXECUTE')
             and not coalesce((
               n.nspname='public' and p.prokind='f'
               and p.proowner<>login and not exists (
                 select from aclexplode(p.proacl) acl where acl.grantee=login
               ) and (
                 (p.proname='demo_profiles_seeded' and p.prosecdef and l.lanname='sql'
                   and p.pronargs=0 and p.prorettype='boolean'::regtype
                   and not p.proretset and p.provolatile='s' and p.proconfig=array['search_path=""']
                   and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=
                     '056dcad41c7d84c5f8c49cec945468057fe6f29b1ef25520d8f6ef5276c59bd4')
                 or (p.proname='get_invitation_by_token' and p.prosecdef and l.lanname='sql'
                   and p.proargtypes='25'::oidvector
                   and p.prorettype='record'::regtype and p.proretset and p.proconfig=array['search_path=public']
                   and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=
                     'a96971d19a9b21849187a88175e6be544e2ad976df0008e6fb067ca4038861c2')
                 or (p.proname='enforce_site_plan_file_delete_permission' and p.pronargs=0
                   and p.prorettype='trigger'::regtype and not p.proretset and not p.prosecdef
                   and l.lanname='plpgsql' and p.provolatile='v' and p.proconfig=array['search_path=public']
                   and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=
                     '42bca84521fb702577082bd69d8e1c9450880872fd8925b796b15dfbaa9ca9c0')
               )
             ),false))
           -- PUBLIC metadata ACLs survive installation of these extensions.
           -- Pin only the four inaccessible relations. No business table,
           -- sequence, network object or individual privilege qualifies.
           or exists (
             select from pg_catalog.pg_class c
             left join (values
               ('cron','job','pg_cron','1.6.4','supabase_admin',array['SELECT']),
               ('cron','job_run_details','pg_cron','1.6.4','supabase_admin',array['DELETE','SELECT']),
               ('extensions','pg_stat_statements','pg_stat_statements','1.11','postgres',array['SELECT']),
               ('extensions','pg_stat_statements_info','pg_stat_statements','1.11','postgres',array['SELECT'])
             ) m(ns,rel,ext,ver,owner_name,privs)
               on m.ns=n.nspname::text and m.rel=c.relname::text
             where c.relnamespace=n.oid and case
               when m.ns is not null then not coalesce((
                 not has_schema_privilege(login,n.oid,'USAGE,CREATE')
                 and c.relowner<>login and c.relowner=n.nspowner
                 and exists (
                   select from pg_catalog.pg_depend d
                   join pg_catalog.pg_extension e on e.oid=d.refobjid
                   join pg_catalog.pg_roles o on o.oid=e.extowner
                   where d.classid='pg_catalog.pg_class'::regclass and d.objid=c.oid and d.objsubid=0
                     and d.refclassid='pg_catalog.pg_extension'::regclass and d.refobjsubid=0 and d.deptype='e'
                     and e.extname::text=m.ext and e.extversion=m.ver
                     and e.extowner=c.relowner and o.rolname::text=m.owner_name
                 )
                 and not exists (select from pg_catalog.pg_attribute a where a.attrelid=c.oid and a.attacl is not null)
                 and not exists (select from aclexplode(c.relacl) g where g.grantee=login)
                 and (select array_agg(g.privilege_type order by g.privilege_type)
                     from aclexplode(c.relacl) g where g.grantee=0
                     having bool_and(g.grantor=c.relowner and not g.is_grantable))=m.privs
                 and (
                   (m.ns='extensions' and c.relkind='v')
                   or (m.ns='cron' and c.relkind='r' and c.relrowsecurity and (
                     select count(*)=1 and bool_and(p.polpermissive and p.polcmd='*'
                       and p.polroles=array[0::oid] and p.polwithcheck is null
                       and pg_catalog.pg_get_expr(p.polqual,p.polrelid)='(username = CURRENT_USER)')
                     from pg_catalog.pg_policy p where p.polrelid=c.oid
                   ))
                 )
               ),false)
               when c.relkind='S' then has_sequence_privilege(login,c.oid,'SELECT,UPDATE,USAGE')
               when c.relkind in ('r','p','v','m','f') then
                 has_table_privilege(login,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
                 or has_any_column_privilege(login,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
               else false end)
         )
       )
     )
     or not exists (
       select from private.plan_v3_authority a
       join private.plan_v3_fence f on f.singleton and f.org=a.org and f.site=a.site
       where a.singleton and a.org=p_org and a.site=p_site and a.d1_baseline=p_baseline
         and a.policy_stamp=private.plan_v3_policy_stamp()
     )
     or exists (
       select from (values
         ('private.plan_v3_live_pins'::regclass,'bt_v3_live_rows',31),
         ('private.plan_v3_live_pins'::regclass,'bt_v3_live_truncate',34),
         ('private.plan_v3_publication_approvals'::regclass,'bt_v3_pub_rows',31),
         ('private.plan_v3_publication_approvals'::regclass,'bt_v3_pub_truncate',34)
       ) expected(rel,name,kind)
       where not exists (
         select from pg_catalog.pg_trigger t join pg_catalog.pg_class c on c.oid=t.tgrelid
         where c.oid=expected.rel and c.relrowsecurity and t.tgname=expected.name
           and t.tgtype=expected.kind and t.tgenabled='A' and t.tgqual is null
           and t.tgattr=''::int2vector and t.tgfoid='private.plan_v3_publication_guard()'::regprocedure
       )
     )
  then raise exception 'PLAN_V3_LIVE_DENIED' using errcode='42501'; end if;

  -- The effective defaults below are valid only for the reviewed membership
  -- functions. Pin the source, language, security mode and configuration
  -- together, including the reviewed equivalent platform-admin wrapper.
  if exists (
    select from (values
      ('public.auth_user_org()'::regprocedure,'sql','88aa49ccb0ca61e284ea46c22ed77c089d851a5016b423932f932b887b009230'),
      ('public.auth_user_role()'::regprocedure,'plpgsql','cdcbc76f8367b1c2191e5ef33a33148677374cf13471dd2989aa31e7023c5d7b'),
      ('public.auth_user_company_id()'::regprocedure,'sql','98b07b7a43869e49f30bb37850d03c50fe7da5ba2c404cb56de112ba00777218'),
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
  ) then raise exception 'PLAN_V3_LIVE_DENIED' using errcode='42501'; end if;

  return query
    select u.id,s.id,b.org,b.site,b.baseline,p.name::text,m.role,m.company_id,m.role_version,
      m.permissions_override,
      jsonb_build_object(
        'canCreate',m.role<>'sous_traitant','canEdit',m.role<>'sous_traitant',
        'canEditOwn',true,'canMovePins',m.role<>'sous_traitant','canDelete',m.role='admin',
        'canExport',m.role in ('admin','conducteur'),'canEditChantier',m.role in ('admin','conducteur')
      ) || coalesce((
        select jsonb_object_agg(k.key,k.value) from jsonb_each(m.permissions_override) k
        where k.key in ('canCreate','canEdit','canEditOwn','canMovePins','canDelete','canExport','canEditChantier')
      ),'{}'::jsonb),
      floor(extract(epoch from least(s.not_after,b.approved_until,a.approved_until))*1000)::bigint
    from private.plan_v3_live_pins b
    join auth.users u on u.id=b.actor
    join auth.sessions s on s.user_id=u.id and s.id=p_session
    join public.organization_memberships m on m.user_id=u.id and m.organization_id=b.org
    join public.profiles p on p.id=u.id and p.organization_id=b.org
    left join private.plan_v3_publication_approvals a on a.baseline=b.baseline and a.actor=b.actor
    where b.org=p_org and b.site=p_site and b.baseline=p_baseline and b.actor=p_actor and b.reader=login
      and not b.revoked and b.approved_at<=clock_timestamp() and b.approved_until>clock_timestamp()
      and u.role='authenticated' and u.confirmed_at is not null and u.deleted_at is null
      and u.is_anonymous is false and (u.banned_until is null or u.banned_until<=clock_timestamp())
      and (s.not_after is null or (isfinite(s.not_after) and s.not_after>clock_timestamp()))
      and m.status='active' and m.role=b.role and m.role_version=b.role_version
      and m.company_id is not distinct from b.company_id and m.permissions_override=b.permissions_override
      and p.role=m.role and p.company_id is not distinct from m.company_id
      and length(p.name) between 1 and 255 and btrim(p.name)=p.name and p.name !~ '[[:cntrl:]]'
      and coalesce(p.permissions_override,'{}'::jsonb)=m.permissions_override
      and (m.company_id is null or exists (
        select from public.companies c where c.id=m.company_id and c.organization_id=m.organization_id
      ))
      and ((m.role='sous_traitant' and m.company_id is not null and a.actor is null)
        or (m.role in ('admin','conducteur','chef_equipe') and a.reader<>login and not a.revoked
          and a.org=b.org and a.site=b.site and a.role=b.role and a.role_version=b.role_version
          and a.approved_at<=clock_timestamp() and a.approved_until>clock_timestamp()
          and a.company_id is not distinct from b.company_id and a.permissions_override=b.permissions_override))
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
  if found_rows<>1 then raise exception 'PLAN_V3_LIVE_DENIED' using errcode='42501'; end if;
end $$;
revoke all on function private.plan_v3_live_account(uuid,text,uuid,uuid,uuid)
  from public,anon,authenticated,service_role;

-- Only this narrowly scoped entry may later receive a dedicated login's
-- EXECUTE privilege. The inner function still checks session_user.
create function plan_v3_live.plan_v3_live_account(
  p_org uuid,p_site text,p_baseline uuid,p_actor uuid,p_session uuid
) returns table (
  actor uuid,session_id uuid,org uuid,site text,baseline uuid,actor_name text,
  role text,company_id text,role_version bigint,permissions_override jsonb,
  permissions jsonb,not_after_ms bigint
) language sql volatile security definer set search_path='' as $$
  select * from private.plan_v3_live_account(p_org,p_site,p_baseline,p_actor,p_session)
$$;
revoke all on function plan_v3_live.plan_v3_live_account(uuid,text,uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
