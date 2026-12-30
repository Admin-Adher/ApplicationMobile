-- Private primary only, AFTER the authority, notice gate and legacy drain.
-- Never activate or change access here. Reuse the gate's actor epochs,
-- contact slots, grants, checkouts, submissions and daily reconciliation.
begin;
set local lock_timeout='500ms';
create table private.plan_consent_imports(
  org uuid not null, site text not null, baseline uuid not null,
  revision bigint not null check(revision>0), nonce text not null unique,
  mode text not null check(mode in ('preview','active')),
  actors uuid[] not null check(cardinality(actors) between 1 and 64),
  epochs bigint[] not null check(cardinality(actors)=cardinality(epochs)),
  expires bigint not null,
  primary key(org,site,baseline,revision)
);
-- Interlock acquisition precedes the authority's transaction commit.
-- Reserve a digest here. The gate remains the sole contact/day ledger.
create table private.plan_consent_permits(
  claim uuid primary key, binding text unique not null check(binding ~ '^[0-9a-f]{64}$'),
  expires bigint not null
);
-- A submission by the authority is still not a delivery. Burn the right to
-- invoke the vault transport before any side effect, even on an unknown reply.
create table private.plan_consent_consumed(
  claim uuid primary key references private.plan_notice_submissions
);
revoke all on private.plan_consent_imports,private.plan_consent_permits,
  private.plan_consent_consumed from public,anon,authenticated,service_role;

-- Three authorization sources are not covered by the original gate.
-- Mutating an account, project or company invalidates the same gate epoch.
create function private.plan_consent_changed() returns trigger
language plpgsql security definer set search_path='' as $$
declare prev uuid; next_id uuid;
begin
  if tg_op='TRUNCATE' then
    update private.plan_notice_epochs set epoch=epoch+1;
  elsif tg_table_name='users' then
    if tg_op<>'INSERT' then prev:=old.id; end if;
    if tg_op<>'DELETE' then next_id:=new.id; end if;
    if not exists(select from private.plan_notice_epochs where actor=prev or actor=next_id) then return null; end if;
    -- Last sign-in and other Auth metadata may change during delivery.
    -- They have no bearing on the identity or authorization of the account.
    if tg_op='UPDATE' and
       (old.id,old.role,old.confirmed_at,old.deleted_at,old.is_anonymous,old.banned_until,
         old.email_confirmed_at,old.email) is not distinct from
       (new.id,new.role,new.confirmed_at,new.deleted_at,new.is_anonymous,new.banned_until,
         new.email_confirmed_at,new.email)
    then return null; end if;
    update private.plan_notice_epochs set epoch=epoch+1 where actor=prev or actor=next_id;
  else
    if tg_op<>'INSERT' then prev:=old.organization_id; end if;
    if tg_op<>'DELETE' then next_id:=new.organization_id; end if;
    update private.plan_notice_epochs e set epoch=epoch+1
      where exists(select from public.organization_memberships m
        where m.user_id=e.actor and m.organization_id in (prev,next_id));
  end if;
  return null;
end $$;
revoke all on function private.plan_consent_changed() from public,anon,authenticated,service_role;

create function private.plan_consent_sources() returns regclass[]
language sql stable set search_path='' as $$
  select array['public.chantiers','public.companies','auth.users']::regclass[]
$$;
revoke all on function private.plan_consent_sources() from public,anon,authenticated,service_role;

do $$
declare t regclass;
begin
  foreach t in array private.plan_consent_sources() loop
    execute format('create trigger bt_consent_change after insert or update or delete on %s
      for each row execute function private.plan_consent_changed()',t);
    execute format('create trigger bt_consent_clear after truncate on %s
      for each statement execute function private.plan_consent_changed()',t);
    -- Managed Auth permits TRIGGER but retains ownership. Never alter it.
    if t<>'auth.users'::regclass then
      execute format('alter table %s enable always trigger bt_consent_change',t);
      execute format('alter table %s enable always trigger bt_consent_clear',t);
    end if;
  end loop;
end $$;

-- The shared locks serialize the private handoff against all the gate's
-- AFTER triggers. Only explicitly enrolled recipients can be included.
create function private.plan_consent_lock(p_org uuid,p_site text,p_baseline uuid,p_actors uuid[],p_import boolean)
returns bigint[] language plpgsql volatile security definer set search_path='' as $$
declare stamps bigint[];
begin
  if pg_is_in_recovery() or current_setting('session_replication_role')<>'origin'
     or exists(select from pg_catalog.pg_subscription_rel where srrelid='auth.users'::regclass)
     or current_setting('transaction_isolation')<>'read committed'
     or current_setting('transaction_read_only')<>'off'
     or cardinality(p_actors) not between 1 and 64
     or private.plan_v3_d1_locked(p_org,p_site,p_baseline) is not true
     or private.plan_v3_notice_drained(p_org,p_site) is not true
     or exists(
       select from unnest(private.plan_consent_sources()) as t(rel)
       cross join (values('bt_consent_change',29),('bt_consent_clear',32)) as k(name,kind)
       where not exists(
         select from pg_catalog.pg_trigger g
         where g.tgrelid=t.rel and g.tgname=k.name and g.tgtype=k.kind
           and g.tgenabled=case when t.rel='auth.users'::regclass then 'O'::"char" else 'A'::"char" end
           and g.tgqual is null and g.tgattr=''::int2vector
           and g.tgfoid='private.plan_consent_changed()'::regprocedure
           and not g.tgdeferrable and not g.tgisinternal and g.tgnargs=0
       )
     ) then return null; end if;
  -- Serialize the import check and insertion. Once committed, that
  -- import remains exclusive until expiry or a committed invalidation.
  if p_import then
    perform from private.plan_notice_epochs
      where actor=any(p_actors) order by actor for update;
  end if;
  select array_agg(v.epoch order by v.actor) into stamps
    from (select actor,epoch from private.plan_notice_epochs
      where actor=any(p_actors) order by actor for share) v;
  if cardinality(stamps) is distinct from cardinality(p_actors)
     or private.plan_notice_actor_epoch(p_actors[1]) is distinct from stamps[1]
  then return null; end if;
  return stamps;
end $$;
revoke all on function private.plan_consent_lock(uuid,text,uuid,uuid[],boolean)
  from public,anon,authenticated,service_role;
commit;
