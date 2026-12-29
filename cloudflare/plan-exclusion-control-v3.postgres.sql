-- Install atomically on the inactive primary after ingress, business image
-- and notification guards. This installs no login, pin, switch or timer.
-- Install LAST. Requires event trigger support. Retain external custody of
-- administrators, event trigger management, shared roles and provider-side
-- maintenance. PostgreSQL does not emit DDL events for all such actions.
set local lock_timeout='400ms';
do $$ begin
  perform from private.plan_v3_fence where singleton and org is null and drain_org is null for update nowait;
  if not found then raise exception 'PLAN_CONTROL_BUSY'; end if;
  perform from private.plan_v3_authority where singleton and org is null and d1_baseline is null for update nowait;
  if not found then raise exception 'PLAN_CONTROL_BUSY'; end if;
end $$;

-- Stable serialization point even when the pin table is empty. Advancing
-- the row invalidates a concurrent old REPEATABLE READ transaction.
-- An isolated schema keeps the event trigger independent of DROP SCHEMA
-- private CASCADE. Only the offline owner may manage this infrastructure.
create schema plan_control_v3;
revoke all on schema plan_control_v3 from public,anon,authenticated,service_role;
create table plan_control_v3.installation (
  ddl_hash bytea check(octet_length(ddl_hash)=32),
  singleton boolean primary key default true check(singleton),
  revision bigint not null default 1 check(revision>0)
);
insert into plan_control_v3.installation default values;
create table private.plan_control_holds_v3 (
  adapter uuid primary key,
  resource text not null check(resource in ('cutover','membership-writers','review-writers','postgres-ddl')),
  org uuid not null, site text not null check(site<>'*' and btrim(site)=site and length(site) between 1 and 255),
  baseline uuid not null check(baseline<>'00000000-0000-0000-0000-000000000000'),
  unique(baseline,resource),
  switch_hash bytea unique,
  schema_hash bytea,
  check((resource='postgres-ddl' and schema_hash is not null and octet_length(schema_hash)=32)
    or (resource<>'postgres-ddl' and schema_hash is null)),
  check((resource='cutover' and switch_hash is not null and octet_length(switch_hash)=32)
    or (resource<>'cutover' and switch_hash is null)),
  installation uuid unique, epoch uuid unique,
  started_at timestamptz, released_at timestamptz,
  check((installation is null and epoch is null and started_at is null)
    or (installation is not null and epoch is not null and epoch<>installation and started_at is not null))
);
create unique index plan_control_active_v3 on private.plan_control_holds_v3(resource) where released_at is null;
alter table plan_control_v3.installation enable row level security;
alter table private.plan_control_holds_v3 enable row level security;
revoke all on plan_control_v3.installation,private.plan_control_holds_v3 from public,anon,authenticated,service_role;

create function plan_control_v3.targets() returns setof oid
language sql volatile security definer set search_path='' as $$
with spaces as materialized (
  select * from pg_namespace where nspname in ('public','private','auth','storage','plan_control_v3')
), sources as materialized (
  select c.oid from pg_class c join spaces s on c.relnamespace=s.oid
  where s.nspname='plan_control_v3'
    or (s.nspname='private' and (c.relname ~ '^plan_' or c.relname in ('platform_admins','runtime_security_flags')))
    or (s.nspname='public' and c.relname in ('organization_memberships','profiles','companies',
      'tenant_media_objects','tenant_media_links','reserves','site_plans','chantiers','site_plan_progress',
      'inspection_projects','inventory_products','messages','reserve_outbox_operations','email_notification_log',
      'notification_preferences','push_tokens','web_push_subscriptions','email_optouts'))
    or (s.nspname='auth' and c.relname in ('users','sessions'))
    or (s.nspname='storage' and c.relname in ('objects','buckets'))
)
  select oid from sources union select indexrelid from pg_index where indrelid in (select oid from sources);
$$;
revoke all on function plan_control_v3.targets() from public,anon,authenticated,service_role;

-- The offline operator reviews the installed schema and records catalog()
-- on the postgres-ddl pin. Include object identity, all column grants, RLS,
-- checks, indexes, policies and trigger functions. Omit row data, physical
-- file names and planner or vacuum statistics. No public catalog endpoint.
create function plan_control_v3.catalog() returns bytea
language sql volatile security definer set search_path='' set bytea_output='hex' set extra_float_digits=3 as $$
with spaces as materialized (
  select * from pg_namespace where nspname in ('public','private','auth','storage','plan_control_v3')
), targets(oid) as materialized (
  select * from plan_control_v3.targets()
), hooks as materialized (
  select t.* from pg_trigger t where t.tgrelid in (select oid from targets)
), routines as materialized (
  select p.* from pg_proc p left join spaces s on p.pronamespace=s.oid
  where p.oid in (select tgfoid from hooks)
    or s.nspname='plan_control_v3'
    or (s.nspname in ('public','private') and
      (p.proname ~ '(^|_)(plan|media|legacy|auth|reserve)_' or p.proname in ('get_authorization_context_for_user',
       'reserve_matches_current_user_company','server_get_media_candidates')))
    or (s.nspname='auth' and p.proname in ('uid','role','jwt'))
)
select sha256(convert_to(jsonb_build_array(
  (select jsonb_agg(to_jsonb(s) order by s.oid) from spaces s),
  (select jsonb_agg(jsonb_build_array(c.oid,c.relname,c.relnamespace,c.reltype,c.relowner,
    c.relam,c.relkind,c.relpersistence,c.relrowsecurity,c.relforcerowsecurity,c.relreplident,c.relacl,
    c.reloptions,c.relispartition,c.relpartbound) order by c.oid) from pg_class c where c.oid in (select oid from targets)),
  (select jsonb_agg(to_jsonb(a) order by a.attrelid,a.attnum) from pg_attribute a where a.attrelid in (select oid from targets)),
  (select jsonb_agg(to_jsonb(d) order by d.oid) from pg_attrdef d where d.adrelid in (select oid from targets)),
  (select jsonb_agg(to_jsonb(c) order by c.oid) from pg_constraint c
     where c.conrelid in (select oid from targets) or c.confrelid in (select oid from targets)),
  (select jsonb_agg(to_jsonb(p) order by p.oid) from pg_policy p where p.polrelid in (select oid from targets)),
  (select jsonb_agg(to_jsonb(r) order by r.oid) from pg_rewrite r where r.ev_class in (select oid from targets)),
  (select jsonb_agg(to_jsonb(t) order by t.oid) from hooks t),
  (select jsonb_agg(to_jsonb(i) order by i.indexrelid) from pg_index i where i.indrelid in (select oid from targets)),
  (select jsonb_agg(to_jsonb(p) order by p.oid) from routines p),
  (select jsonb_agg(to_jsonb(e) order by e.oid) from pg_event_trigger e where e.evtname in ('bt_plan_ddl_v3','bt_plan_ddl_root_v3','bt_plan_ddl_start_v3'))
)::text,'UTF8'));
$$;
revoke all on function plan_control_v3.catalog() from public,anon,authenticated,service_role;

-- Serialize from the beginning of each DDL command. Concurrent maintenance
-- may commit internal transactions before command-end can veto it. Deny
-- it early, except for simple, unambiguous, fully qualified index targets
-- outside the protected set. Keep owner and provider maintenance offline.
create function plan_control_v3.before_ddl() returns event_trigger
language plpgsql security definer set search_path='' as $$
declare armed bytea; cmd text; parts text[]; target regclass;
begin
  if current_setting('transaction_read_only')='on' then return; end if;
  -- A row lock here would allocate a transaction ID and break concurrent
  -- maintenance even while idle. Use the same database-local advisory key
  -- as enrollment. The command-end row lock still rejects stale snapshots.
  perform pg_advisory_xact_lock_shared('plan_control_v3.installation'::regclass::oid::bigint);
  select ddl_hash into strict armed from plan_control_v3.installation where singleton;
  if armed is null or tg_tag not in ('CREATE INDEX','DROP INDEX','REINDEX','ALTER TABLE') then return; end if;
  cmd:=lower(current_query() collate "C");
  if cmd is not null and cmd !~ '\mconcurrently\M' then return; end if;
  if tg_tag='CREATE INDEX' then
    parts:=regexp_match(cmd,
      '^\s*create\s+(?:unique\s+)?index\s+concurrently\s+(?:if\s+not\s+exists\s+)?(?:[a-z_][a-z0-9_]*\s+)?on\s+(?:only\s+)?([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\s*(?:\(|using\s)');
  elsif tg_tag='DROP INDEX' then
    parts:=regexp_match(cmd,
      '^\s*drop\s+index\s+concurrently\s+(?:if\s+exists\s+)?([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\s*;?\s*$');
  elsif tg_tag='REINDEX' then
    parts:=regexp_match(cmd,
      '^\s*reindex\s+(?:index|table)\s+concurrently\s+([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\s*;?\s*$');
  end if;
  if parts is not null then
    target:=to_regclass(format('%I.%I',parts[1],parts[2]));
    if target is not null and not exists(select from plan_control_v3.targets() t where t=target) then return; end if;
  end if;
  raise exception 'PLAN_DDL_HELD' using errcode='55000';
end $$;
revoke all on function plan_control_v3.before_ddl() from public,anon,authenticated,service_role;
create event trigger bt_plan_ddl_start_v3 on ddl_command_start execute function plan_control_v3.before_ddl();
alter event trigger bt_plan_ddl_start_v3 enable always;

-- A command-end event runs within the DDL transaction, including cascades,
-- renames and privilege changes. Serialize with enrollment even while idle.
-- The event independently refuses substitution of its own verifier.
create function plan_control_v3.protect() returns event_trigger
language plpgsql security definer set search_path='' as $$
declare armed bytea;
begin
  if current_setting('transaction_read_only')='on' then return; end if;
  select ddl_hash into strict armed from plan_control_v3.installation where singleton for share;
  if armed is null then return; end if;
  if exists(select from pg_event_trigger_ddl_commands() d where d.classid='pg_proc'::regclass
        and d.objid in ('plan_control_v3.catalog()'::regprocedure,'plan_control_v3.protect()'::regprocedure,
          'plan_control_v3.targets()'::regprocedure,'plan_control_v3.before_ddl()'::regprocedure))
    then raise exception 'PLAN_DDL_HELD' using errcode='55000'; end if;
  if plan_control_v3.catalog() is distinct from armed
    then raise exception 'PLAN_DDL_HELD' using errcode='55000'; end if;
end $$;
revoke all on function plan_control_v3.protect() from public,anon,authenticated,service_role;
create event trigger bt_plan_ddl_v3 on ddl_command_end execute function plan_control_v3.protect();
alter event trigger bt_plan_ddl_v3 enable always;

-- PostgreSQL can run the replacement event function on the command that
-- replaces it. An independent trigger covers exactly that operation, and
-- the catalog guard above protects this second function in turn.
create function plan_control_v3.protect_root() returns event_trigger
language plpgsql security definer set search_path='' as $$
declare armed bytea;
begin
  if current_setting('transaction_read_only')='on' then return; end if;
  select ddl_hash into strict armed from plan_control_v3.installation where singleton for share;
  if armed is null then return; end if;
  if exists(select from pg_event_trigger_ddl_commands() d where d.classid='pg_proc'::regclass
        and d.objid='plan_control_v3.protect()'::regprocedure)
      or not exists(select from pg_event_trigger where evtname='bt_plan_ddl_v3' and evtenabled='A'
        and evtevent='ddl_command_end' and evttags is null and evtfoid='plan_control_v3.protect()'::regprocedure)
    then raise exception 'PLAN_DDL_HELD' using errcode='55000'; end if;
end $$;
revoke all on function plan_control_v3.protect_root() from public,anon,authenticated,service_role;
create event trigger bt_plan_ddl_root_v3 on ddl_command_end
  when tag in ('CREATE FUNCTION','ALTER FUNCTION','DROP FUNCTION','DROP SCHEMA')
  execute function plan_control_v3.protect_root();
alter event trigger bt_plan_ddl_root_v3 enable always;

-- The existing always-on guards cover both row images and TRUNCATE.
-- Close their remaining coordinated legacy admissions BEFORE the first
-- publication. Session invalidation and live-pin revocation remain available.
create function private.plan_control_guard_v3() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform from plan_control_v3.installation where singleton for share;
  if not found then raise exception 'PLAN_CONTROL_MISSING' using errcode='55000'; end if;
  if tg_relid='private.plan_v3_receipts'::regclass then
    if exists(select from private.plan_control_holds_v3 h where h.installation is not null
      and h.released_at is null and (h.org,h.site)=(new.org,new.site)
      and ((h.resource='membership-writers' and new.intent='authority')
        or (h.resource='review-writers' and new.intent='reserve'))) then
      raise exception 'PLAN_CONTROL_HELD' using errcode='55000';
    end if;
    return null;
  end if;
  if not exists(select from private.plan_control_holds_v3 where installation is not null and released_at is null)
    then return null; end if;
  if tg_relid='private.plan_v3_authority'::regclass and tg_op='UPDATE' then
    -- A single precommitted nonce allows only the reviewed transition.
    -- No online caller can arm, choose or release the baseline.
    if old.d1_baseline is null and new.d1_baseline is not null
       and (to_jsonb(old)-'d1_baseline')=(to_jsonb(new)-'d1_baseline')
       and (select count(*) from private.plan_control_holds_v3 h
         where (h.org,h.site,h.baseline)=(new.org,new.site,new.d1_baseline)
           and h.installation is not null and h.released_at is null)=4
       and exists(select from private.plan_v3_receipts r join private.plan_control_holds_v3 h
          on h.org=r.org and h.site=r.site and h.resource='cutover' and h.released_at is null
          and h.switch_hash=sha256(convert_to(r.nonce,'UTF8'))
         where r.tx=pg_current_xact_id() and r.intent='switch' and (r.org,r.site)=(new.org,new.site))
       and private.plan_v3_d1_locked(new.org,new.site,new.d1_baseline) is true
    then return null; end if;
  end if;
  raise exception 'PLAN_CONTROL_HELD' using errcode='55000';
end $$;
revoke all on function private.plan_control_guard_v3() from public,anon,authenticated,service_role;
create trigger bt_control_receipt after insert or update on private.plan_v3_receipts
  for each row execute function private.plan_control_guard_v3();
alter table private.plan_v3_receipts enable always trigger bt_control_receipt;
do $$
declare rel regclass;
begin
  foreach rel in array array['private.plan_v3_fence'::regclass,'private.plan_v3_authority'::regclass] loop
    execute format('create trigger bt_control_rows after insert or update or delete on %s for each row execute function private.plan_control_guard_v3()',rel);
    execute format('create trigger bt_control_truncate before truncate on %s for each statement execute function private.plan_control_guard_v3()',rel);
    execute format('alter table %s enable always trigger bt_control_rows',rel);
    execute format('alter table %s enable always trigger bt_control_truncate',rel);
  end loop;
end $$;

-- After offline quarantine and reconciliation, release all four pins
-- together. The same transaction must disarm an active D1 baseline through
-- the existing operator path or all changes roll back. Never reset history.
create function private.plan_control_release_check_v3() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if old.released_at is null and new.released_at is not null
     and not exists(select from private.plan_v3_authority where singleton and d1_baseline is null)
  then raise exception 'PLAN_CONTROL_ACTIVE' using errcode='55000'; end if;
  return null;
end $$;
revoke all on function private.plan_control_release_check_v3() from public,anon,authenticated,service_role;
create constraint trigger bt_control_release after update on private.plan_control_holds_v3
  deferrable initially deferred for each row execute function private.plan_control_release_check_v3();
alter table private.plan_control_holds_v3 enable always trigger bt_control_release;

create function private.release_plan_control_v3(p_baseline uuid,p_epochs jsonb) returns void
language plpgsql security invoker set search_path='' as $$
declare pins jsonb;
begin
  if current_setting('transaction_isolation')<>'read committed' or pg_is_in_recovery()
     or current_setting('session_replication_role')<>'origin' or p_epochs is null
    then raise exception 'PLAN_CONTROL_RELEASE' using errcode='55000'; end if;
  perform from private.plan_v3_fence where singleton for share nowait;
  if not found then raise exception 'PLAN_CONTROL_RELEASE' using errcode='55000'; end if;
  perform from private.plan_v3_authority where singleton and (d1_baseline is null or d1_baseline=p_baseline) for update nowait;
  if not found then raise exception 'PLAN_CONTROL_RELEASE' using errcode='55000'; end if;
  if not pg_try_advisory_xact_lock('plan_control_v3.installation'::regclass::oid::bigint)
    then raise exception 'PLAN_CONTROL_BUSY' using errcode='55P03'; end if;
  update plan_control_v3.installation set revision=revision+1,ddl_hash=null where singleton;
  if not found then raise exception 'PLAN_CONTROL_RELEASE' using errcode='55000'; end if;
  select jsonb_object_agg(resource,epoch) into pins from private.plan_control_holds_v3
    where baseline=p_baseline and released_at is null;
  if pins is distinct from p_epochs or not (pins ?& array['cutover','membership-writers','review-writers','postgres-ddl'])
    then raise exception 'PLAN_CONTROL_RELEASE' using errcode='55000'; end if;
  update private.plan_control_holds_v3 set released_at=clock_timestamp()
    where baseline=p_baseline and released_at is null;
end $$;
revoke all on function private.release_plan_control_v3(uuid,jsonb) from public,anon,authenticated,service_role;

-- The only online operation binds an adapter once or observes its original
-- epoch. Require the exact guards that deny an independent SQL writer.
create function public.server_plan_control_hold_v3(p_org uuid,p_site text,p_baseline uuid,
    p_resource text,p_adapter uuid,p_installation uuid,p_epoch uuid,p_challenge text,p_time bigint)
returns jsonb language plpgsql volatile security definer set search_path='' set lock_timeout='250ms' as $$
declare h private.plan_control_holds_v3%rowtype; b uuid; approved bytea; armed bytea;
begin
  if coalesce(current_setting('event_triggers',true),'on')<>'on'
      or pg_trigger_depth()<>0 or exists(
        select from private.plan_v3_receipts where tx=pg_current_xact_id_if_assigned())
      or pg_is_in_recovery() or current_setting('transaction_isolation')<>'read committed'
      or current_setting('transaction_read_only')<>'off' or current_setting('session_replication_role')<>'origin'
      or p_installation is null or p_installation='00000000-0000-0000-0000-000000000000'
      or p_time is null or abs(extract(epoch from clock_timestamp())*1000-p_time)>10000
      or p_challenge is null or p_challenge !~ '^[a-f0-9]{32}$'
  then raise exception 'PLAN_CONTROL_CLOSED' using errcode='55000'; end if;
  perform from private.plan_v3_fence where singleton and (org,site)=(p_org,p_site)
    and (drain_org,drain_site)=(p_org,p_site) for share nowait;
  if not found then raise exception 'PLAN_CONTROL_CLOSED' using errcode='55000'; end if;
  if p_epoch is null then
    select d1_baseline into b from private.plan_v3_authority where singleton and org=p_org and site=p_site for update nowait;
  else
    select d1_baseline into b from private.plan_v3_authority where singleton and org=p_org and site=p_site for share nowait;
  end if;
  if not found or (b is not null and b is distinct from p_baseline)
    then raise exception 'PLAN_CONTROL_CLOSED' using errcode='55000'; end if;
  if p_epoch is null then
    if not pg_try_advisory_xact_lock('plan_control_v3.installation'::regclass::oid::bigint)
      then raise exception 'PLAN_CONTROL_BUSY' using errcode='55P03'; end if;
    select ddl_hash into armed from plan_control_v3.installation where singleton for update nowait;
  else
    select ddl_hash into armed from plan_control_v3.installation where singleton for share nowait;
  end if;
  if not found then raise exception 'PLAN_CONTROL_CLOSED' using errcode='55000'; end if;
  select * into strict h from private.plan_control_holds_v3
    where adapter=p_adapter and resource=p_resource and baseline=p_baseline and org=p_org and site=p_site and released_at is null;
  select schema_hash into strict approved from private.plan_control_holds_v3
    where resource='postgres-ddl' and baseline=p_baseline and org=p_org and site=p_site and released_at is null;
  if approved is null or (armed is distinct from approved and not
       (armed is null and h.resource='postgres-ddl' and h.installation is null and p_epoch is null))
     or not exists(select from pg_event_trigger where evtname='bt_plan_ddl_v3' and evtenabled='A'
       and evtevent='ddl_command_end' and evttags is null and evtfoid='plan_control_v3.protect()'::regprocedure)
     or not exists(select from pg_event_trigger where evtname='bt_plan_ddl_start_v3' and evtenabled='A'
       and evtevent='ddl_command_start' and evttags is null and evtfoid='plan_control_v3.before_ddl()'::regprocedure)
     or not exists(select from pg_event_trigger where evtname='bt_plan_ddl_root_v3' and evtenabled='A'
       and evtevent='ddl_command_end' and evttags @> array['CREATE FUNCTION','ALTER FUNCTION','DROP FUNCTION','DROP SCHEMA']
       and evtfoid='plan_control_v3.protect_root()'::regprocedure)
     or exists(select from pg_roles a where a.rolname in ('anon','authenticated','service_role','authenticator')
          and (a.rolsuper or a.rolcreaterole or exists(
            select from pg_roles m where m.rolname='pg_maintain' and pg_has_role(a.oid,m.oid,'MEMBER'))
          or exists(
            select from unnest(array['plan_control_v3.installation'::regclass,'private.plan_control_holds_v3'::regclass,
              'private.plan_v3_fence'::regclass,'private.plan_v3_authority'::regclass,
              'private.plan_v3_receipts'::regclass]) as protected(rel)
            where has_table_privilege(a.oid,protected.rel,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
              or has_any_column_privilege(a.oid,protected.rel,'INSERT,UPDATE'))
          or exists(
            select from pg_class c where c.oid in (select * from plan_control_v3.targets())
              and (pg_has_role(a.oid,c.relowner,'MEMBER') or exists(
                select from aclexplode(c.relacl) g where g.privilege_type='MAINTAIN'
                  and case when g.grantee=0 then true else pg_has_role(a.oid,g.grantee,'MEMBER') end)))))
     or (select count(*) from private.plan_control_holds_v3
       where org=p_org and site=p_site and baseline=p_baseline and released_at is null)<>4
     or private.plan_v3_authority_locked(p_org,p_site) is not true
     or private.plan_v3_ingress_clear(p_org,p_site) is not true
     or private.plan_v3_notice_drained(p_org,p_site) is not true
     or (b is not null and private.plan_v3_d1_locked(p_org,p_site,b) is not true)
     or exists (
      select from (values
        ('private.plan_v3_fence'::regclass,'bt_control_rows',29),
        ('private.plan_v3_fence'::regclass,'bt_control_truncate',34),
        ('private.plan_v3_authority'::regclass,'bt_control_rows',29),
        ('private.plan_v3_authority'::regclass,'bt_control_truncate',34),
        ('private.plan_v3_receipts'::regclass,'bt_control_receipt',21)
      ) x(rel,n,kind) where not exists(
        select from pg_trigger t where t.tgrelid=x.rel and t.tgname=x.n and t.tgtype=x.kind
          and t.tgenabled='A' and t.tgqual is null and t.tgattr=''::int2vector and t.tgnargs=0
          and not t.tgdeferrable and t.tgfoid='private.plan_control_guard_v3()'::regprocedure))
     or exists (
      select from (values
        ('private.plan_control_guard_v3()'::regprocedure,'6563ef19e2f275f5e239486519cd28711c274d127153b275064ab8a1b1b60379'),
        ('plan_control_v3.catalog()'::regprocedure,'564836394b710680a84e99c22ddad3528d518bf0bc43d6ae6f1de72eec97002d'),
        ('plan_control_v3.protect_root()'::regprocedure,'7049bddf5de3433d7210839d7b7b951c944b605900b64180897439f9d88a66f7'),
        ('plan_control_v3.targets()'::regprocedure,'04a569828236b722572fefa6fd6b2b9fdcaa2ecd56f46987e09a3cd37ca52bcb'),
        ('plan_control_v3.before_ddl()'::regprocedure,'8f15dd52295ad8867a374e9eeb07454ae027f329d650e8e42e9e2da9e3c65ab3'),
        ('plan_control_v3.protect()'::regprocedure,'7400a1e8841bb3e11d6a028fbad31592cffc026d0ec2677e0812d08e11345f16'),
        ('private.plan_v3_guard()'::regprocedure,'4d87b8023e8b53391f7480d31d989a97889ab04dcefe5b43ecd5755e2c86bab7'),
        ('private.plan_v3_authority_guard()'::regprocedure,'b633a133cc3f940a37b76942c42070eaaad56c5e9653379c0729cdc52c1ce010'),
        ('private.plan_v3_locked(uuid,text)'::regprocedure,'8e5f4999c330e30377cf1ab1bc12058eedd8116b2e1f028e5f97031bfc87a294'),
        ('private.plan_v3_authority_locked(uuid,text)'::regprocedure,'02d47e8835322461124bef9ce609544cbfb9418279503146e6743162b4022478'),
        ('private.plan_v3_d1_locked(uuid,text,uuid)'::regprocedure,'527cb1bb4de21b08452adfd1c8dfc46145977cf84774107dc4ec03a72a773dad')
      ) x(fn,digest) where not exists(
        select from pg_proc p where p.oid=x.fn and p.prosecdef and p.provolatile='v'
          and p.proconfig=case when p.oid='plan_control_v3.catalog()'::regprocedure
            then array['search_path=""','bytea_output=hex','extra_float_digits=3'] else array['search_path=""'] end
          and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=x.digest))
  then raise exception 'PLAN_CONTROL_CLOSED' using errcode='55000'; end if;

  if approved is distinct from plan_control_v3.catalog() then
    raise exception 'PLAN_CONTROL_CLOSED' using errcode='55000';
  end if;
  if p_epoch is null and h.installation is null then
    if b is not null then raise exception 'PLAN_CONTROL_CLOSED' using errcode='55000'; end if;
    update plan_control_v3.installation set revision=revision+1,ddl_hash=approved where singleton;
    update private.plan_control_holds_v3 set installation=p_installation,epoch=gen_random_uuid(),started_at=clock_timestamp()
      where adapter=p_adapter and installation is null and released_at is null returning * into strict h;
  end if;
  if h.installation is distinct from p_installation or h.epoch is null
     or (p_epoch is not null and h.epoch<>p_epoch)
     or abs(extract(epoch from clock_timestamp())*1000-p_time)>10000
  then raise exception 'PLAN_CONTROL_CLOSED' using errcode='55000'; end if;
  return jsonb_build_object('challenge',p_challenge,'installation',p_installation,'epoch',h.epoch,'resource',h.resource);
end $$;
revoke all on function public.server_plan_control_hold_v3(uuid,text,uuid,text,uuid,uuid,uuid,text,bigint)
  from public,anon,authenticated,service_role;
grant execute on function public.server_plan_control_hold_v3(uuid,text,uuid,text,uuid,uuid,uuid,text,bigint) to service_role;
