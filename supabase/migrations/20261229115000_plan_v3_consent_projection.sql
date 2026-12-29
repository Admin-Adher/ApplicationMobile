-- Private, additive eligibility check only. No account, enrollment, read
-- privilege, sender, permit, lease or transport is created here. Install the
-- notice gate, reconciliation, consent lock and drain before first use.
begin;
set local lock_timeout='500ms';
create schema plan_v3_consent;
revoke all on schema plan_v3_consent from public,anon,authenticated,service_role;

create table private.plan_v3_consent_readers (
  org uuid not null,
  site text not null check(length(site) between 1 and 255 and btrim(site)=site and site<>'*'),
  baseline uuid not null,
  reader regrole not null,
  actor uuid not null,
  mode text not null check(mode in ('preview','active')),
  role text not null check(role in ('admin','conducteur','chef_equipe','sous_traitant')),
  role_version bigint not null check(role_version between 1 and 9007199254740991),
  company_id text,
  approved_until timestamptz not null check(isfinite(approved_until)),
  primary key (reader,baseline,actor),
  check (company_id is not null or role='admin'),
  check (company_id is null or (length(company_id) between 1 and 255
    and btrim(company_id)=company_id and company_id<>'*'))
);
alter table private.plan_v3_consent_readers enable row level security;
revoke all on private.plan_v3_consent_readers from public,anon,authenticated,service_role;

-- The caller chooses one already registered actor. The full pinned roster
-- must agree with the latest exclusive import and its locked epochs. This is
-- not evidence of endpoint identity, reserve assignment or authority to send.
create function private.plan_v3_consent_projection(
  p_org uuid,p_site text,p_baseline uuid,p_actors uuid[],p_actor uuid,p_role text,
  p_version bigint,p_company text,p_channel text,p_mode text,p_revision bigint,p_day date,p_challenge text
) returns table(challenge text,eligible boolean,valid_until_ms bigint)
language plpgsql volatile security definer set search_path='' set row_security=off as $$
declare
  login oid;
  roster uuid[];
  stamps bigint[];
  deadline bigint;
  imported bigint;
  company_ids jsonb;
  consent boolean;
  mailbox text;
  confirmed boolean;
  available boolean;
begin
  -- The dedicated login gets only USAGE on plan_v3_consent and EXECUTE on its
  -- entry. Reject role inheritance, role switching and direct data access,
  -- including column-only grants. Never rely on invisibility through RLS.
  select r.oid into strict login from pg_catalog.pg_roles r
    where r.rolname=session_user and r.rolcanlogin and not r.rolinherit
      and not r.rolsuper and not r.rolbypassrls and not r.rolcreaterole
      and not r.rolcreatedb and not r.rolreplication
      and r.rolname not in ('anon','authenticated','service_role','authenticator','postgres')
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
  -- Same PUBLIC exceptions and ACL checks as the live account reader.
  -- No new exception, revocation or privilege on a shared schema.
  if has_database_privilege(login,current_database(),'CREATE')
     or has_schema_privilege(login,'private','USAGE')
     or has_schema_privilege(login,'plan_v3_consent','USAGE WITH GRANT OPTION')
     or has_function_privilege(login,
       'private.plan_v3_consent_projection(uuid,text,uuid,uuid[],uuid,text,bigint,text,text,text,bigint,date,text)'::regprocedure,'EXECUTE')
     or has_function_privilege(login,
       'plan_v3_consent.plan_v3_consent_projection(uuid,text,uuid,uuid[],uuid,text,bigint,text,text,text,bigint,date,text)'::regprocedure,'EXECUTE WITH GRANT OPTION')
     or exists (
       select from pg_catalog.pg_namespace n
       where n.nspname !~ '^pg_' and n.nspname<>'information_schema' and (
         has_schema_privilege(login,n.oid,'CREATE') or
         (
           exists (select from pg_catalog.pg_proc p join pg_catalog.pg_language l on l.oid=p.prolang
             where p.pronamespace=n.oid
             and p.oid<>'plan_v3_consent.plan_v3_consent_projection(uuid,text,uuid,uuid[],uuid,text,bigint,text,text,text,bigint,date,text)'::regprocedure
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
  then raise exception 'CONSENT_CLOSED'; end if;
  if current_setting('role')<>'none' or pg_is_in_recovery() or current_setting('transaction_isolation')<>'read committed'
     or current_setting('transaction_read_only')<>'off' or current_setting('session_replication_role')<>'origin'
     or p_day is distinct from (clock_timestamp() at time zone 'UTC')::date
     or p_challenge is null or p_challenge !~ '^[a-f0-9]{32}$'
     or p_channel is null or p_channel not in ('email','push')
     or p_actors is null or cardinality(p_actors) not between 1 and 64
     or (p_actor=any(p_actors)) is not true
     or not exists(select from private.plan_v3_consent_readers b where b.reader=login
       and b.org=p_org and b.site=p_site and b.baseline=p_baseline and b.mode=p_mode
       and b.actor=p_actor and b.role=p_role and b.role_version=p_version
       and b.company_id is not distinct from p_company and b.approved_until>clock_timestamp())
  then raise exception 'CONSENT_CLOSED'; end if;

  select array_agg(v.actor order by v.actor),floor(extract(epoch from min(v.approved_until))*1000)::bigint
    into roster,deadline
    from (select b.actor,b.approved_until from private.plan_v3_consent_readers b
      where b.reader=login and b.org=p_org and b.site=p_site and b.baseline=p_baseline and b.mode=p_mode
      order by b.actor for share) v;
  if roster is distinct from p_actors or deadline<=floor(extract(epoch from clock_timestamp())*1000)
  then raise exception 'CONSENT_CLOSED'; end if;

  -- Revalidate the selected pin after obtaining the locks, since its owner
  -- could have changed the registration between snapshots.
  if not exists(select from private.plan_v3_consent_readers b where b.reader=login
      and b.org=p_org and b.site=p_site and b.baseline=p_baseline and b.mode=p_mode
      and b.actor=p_actor and b.role=p_role and b.role_version=p_version
      and b.company_id is not distinct from p_company)
  then raise exception 'CONSENT_CLOSED'; end if;
  stamps:=private.plan_consent_lock(p_org,p_site,p_baseline,roster,false);
  if cardinality(stamps) is distinct from cardinality(roster) then raise exception 'CONSENT_CLOSED'; end if;
  select i.expires into strict imported from private.plan_consent_imports i
    where i.org=p_org and i.site=p_site and i.baseline=p_baseline and i.mode=p_mode
      and i.revision=p_revision and i.actors=roster and i.epochs=stamps
      and not exists(select from private.plan_consent_imports j where j.org=i.org
        and j.site=i.site and j.baseline=i.baseline and j.revision>i.revision);
  deadline:=least(deadline,imported,floor(extract(epoch from ((p_day+1)::timestamp at time zone 'UTC'))*1000)::bigint);
  if deadline<=floor(extract(epoch from clock_timestamp())*1000) then raise exception 'CONSENT_CLOSED'; end if;

  select to_jsonb(c.company_ids) into strict company_ids from public.chantiers c
    where c.organization_id=p_org and c.id=p_site and c.deleted_at is null;
  if company_ids is not null and (jsonb_typeof(company_ids)<>'array'
      or exists(select from jsonb_array_elements(company_ids) f where jsonb_typeof(f)<>'string'))
    or (p_role not in ('admin','conducteur') and company_ids is not null
      and company_ids<>'[]'::jsonb and not (company_ids ? p_company))
    or (p_company is not null and not exists(select from public.companies c
      where c.organization_id=p_org and c.id=p_company and to_jsonb(c)->>'deleted_at' is null))
  then raise exception 'CONSENT_CLOSED'; end if;

  select case when p_channel='email' then n.email_enabled else n.push_enabled end,
      lower(btrim(p.email)),u.email_confirmed_at is not null and lower(btrim(u.email))=lower(btrim(p.email))
    into strict consent,mailbox,confirmed
    from public.organization_memberships m
    join public.profiles p on p.id=m.user_id and p.organization_id=m.organization_id
      and p.company_id is not distinct from m.company_id and p.role=m.role
    join auth.users u on u.id=m.user_id and u.role='authenticated' and u.confirmed_at is not null
      and u.deleted_at is null and u.is_anonymous is false and (u.banned_until is null or u.banned_until<=clock_timestamp())
    left join public.notification_preferences n on n.user_id=m.user_id and n.organization_id=m.organization_id
    where m.user_id=p_actor and m.organization_id=p_org and m.status='active'
      and m.role=p_role and m.role_version=p_version and m.company_id is not distinct from p_company
      and not exists(select from private.platform_admins a where a.user_id=p_actor and a.status='active')
      and not exists(select from public.organization_memberships x where x.user_id=p_actor
        and x.status='active' and x.organization_id<>p_org and
        (x.is_primary is null or m.is_primary is null or x.updated_at is null or m.updated_at is null
          or (x.is_primary,x.updated_at)>=(m.is_primary,m.updated_at)));

  -- Only a boolean leaves PostgreSQL. HMAC binding, device validation,
  -- the D1 claim, deduplication and final revocation checks remain mandatory.
  if consent is not true then
    available:=false;
  elsif p_channel='email' then
    available:=confirmed is true and mailbox ~ '^[^@[:space:]]+@[^@[:space:]]+$'
      and not exists(select from public.email_optouts o where lower(btrim(o.email))=mailbox)
      and not exists(select from public.profiles x where x.id<>p_actor and lower(btrim(x.email))=mailbox);
  else
    select count(*) between 1 and 100 and bool_and(d.sole is true) into available from (
      select t.token ~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{1,240}\]$' and
        not exists(select from public.push_tokens x where x.enabled and x.id<>t.id
          and split_part(x.token,'[',2)=split_part(t.token,'[',2)) as sole
      from public.push_tokens t where t.user_id=p_actor and t.organization_id=p_org and t.enabled
      union all
      select jsonb_typeof(w.subscription->'endpoint')='string'
        and w.subscription->>'endpoint' ~ '^https://[^[:space:]]+$'
        and not exists(select from public.web_push_subscriptions x where x.endpoint_hash=w.endpoint_hash
          and (x.user_id,x.organization_id) is distinct from (w.user_id,w.organization_id))
      from public.web_push_subscriptions w where w.user_id=p_actor and w.organization_id=p_org
      limit 101
    ) d;
  end if;
  if deadline<=floor(extract(epoch from clock_timestamp())*1000) then raise exception 'CONSENT_CLOSED'; end if;
  return query select p_challenge,available is true,deadline;
exception when others then
  raise exception 'CONSENT_CLOSED' using errcode='42501';
end $$;

revoke all on function private.plan_v3_consent_projection(uuid,text,uuid,uuid[],uuid,text,bigint,text,text,text,bigint,date,text)
  from public,anon,authenticated,service_role;
-- The connection never sees the private schema or the lock entry.
create function plan_v3_consent.plan_v3_consent_projection(
  p_org uuid,p_site text,p_baseline uuid,p_actors uuid[],p_actor uuid,p_role text,
  p_version bigint,p_company text,p_channel text,p_mode text,p_revision bigint,p_day date,p_challenge text
) returns table(challenge text,eligible boolean,valid_until_ms bigint)
language sql volatile security definer set search_path='' as $$
  select * from private.plan_v3_consent_projection(
    p_org,p_site,p_baseline,p_actors,p_actor,p_role,p_version,p_company,p_channel,p_mode,p_revision,p_day,p_challenge)
$$;
revoke all on function plan_v3_consent.plan_v3_consent_projection(uuid,text,uuid,uuid[],uuid,text,bigint,text,text,text,bigint,date,text)
  from public,anon,authenticated,service_role;
commit;
