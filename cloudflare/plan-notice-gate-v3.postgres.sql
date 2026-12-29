-- Private primary, after plan-notice-authority-v3.postgres.sql. Never clear
-- a ledger to install this migration. Populated grants require a separately
-- audited endpoint backfill and a drained cutover.
begin;
set local lock_timeout='2s';
alter table private.plan_notice_grants
  add column actor_epoch bigint not null check(actor_epoch>0),
  add column contact_keys jsonb not null
    check(jsonb_typeof(contact_keys)='array' and jsonb_array_length(contact_keys) between 1 and 100);

-- Enrol only the private, reviewed recipients before enabling the pilot.
-- Enrolment provides NO authorization: imported policy, live account checks,
-- opt-outs, ownership and the independent producer lock remain mandatory.
create table private.plan_notice_epochs(
  actor uuid primary key,
  epoch bigint not null default 1 check(epoch>0)
);
create table private.plan_notice_contact_slots(
  org uuid not null, site text not null, reserve text not null,
  slot text not null, channel text not null, contact text not null
    check(contact ~ '^[0-9a-f]{64}$'),
  claim uuid not null references private.plan_notice_grants,
  primary key(org,site,reserve,slot,channel,contact)
);
revoke all on private.plan_notice_epochs,private.plan_notice_contact_slots
  from public,anon,authenticated,service_role;

-- A provider log can survive a failed update of the reserve counters.
-- Reconcile all sources independently, conservatively blocking the entire
-- reserve/channel/day when any recipient might have received the reminder.
create function private.plan_notice_daily_holds(p_org uuid,p_site text,p_day date)
returns table(reserve text,channel text,slot text)
language plpgsql security definer set search_path='' as $$
begin
  if p_day is distinct from (clock_timestamp() at time zone 'UTC')::date
     or not exists(select from private.plan_v3_fence f
       where f.singleton and f.org=p_org and f.site=p_site)
  then raise exception 'NOTICE_GATE' using errcode='55000'; end if;
  return query
    with scope as (
      select r.id,r.overdue_last_notified_date,r.overdue_push_last_notified_date
      from public.reserves r where r.organization_id=p_org and r.chantier_id=p_site
    ), attempted as (
      select h.reserve,h.channel from private.plan_v3_legacy_day_holds h
        where h.org=p_org and h.site=p_site and h.utc_day=p_day
      union select r.id,'email' from scope r where r.overdue_last_notified_date::date>=p_day
        or exists(select from public.email_notification_log e where e.reserve_id=r.id
          and e.notification_type in ('reserve-overdue','reserve-overdue-escalation')
          and e.event_key=to_char(p_day,'YYYY-MM-DD'))
      union select r.id,'push' from scope r where r.overdue_push_last_notified_date::date>=p_day
    )
    select a.reserve,a.channel,'day/'||to_char(p_day,'YYYY-MM-DD') from attempted a limit 8193;
end $$;
revoke all on function private.plan_notice_daily_holds(uuid,text,date)
  from public,anon,authenticated,service_role;

-- Mutations and their invalidations commit or roll back together. The
-- restriction is one-way: opting back in cannot restore an older grant.
-- Include both principals on a transfer and every enrolled address on a
-- global opt-out. No token, email, subscription or history is copied.
create function private.plan_notice_invalidate() returns trigger
language plpgsql security definer set search_path='' as $$
declare prev uuid; next_actor uuid;
begin
  if tg_op='TRUNCATE' or tg_table_name='email_optouts' then
    update private.plan_notice_epochs set epoch=epoch+1;
    return null;
  end if;
  if tg_table_name='profiles' then
    if tg_op<>'INSERT' then prev:=old.id; end if;
    if tg_op<>'DELETE' then next_actor:=new.id; end if;
  else
    if tg_op<>'INSERT' then prev:=old.user_id; end if;
    if tg_op<>'DELETE' then next_actor:=new.user_id; end if;
  end if;
  update private.plan_notice_epochs set epoch=epoch+1 where actor=prev or actor=next_actor;
  return null;
end $$;

create function private.plan_notice_sources() returns regclass[]
language sql stable set search_path='' as $$
  select array['public.notification_preferences'::regclass,'public.push_tokens'::regclass,
    'public.web_push_subscriptions'::regclass,'public.profiles'::regclass,
    'public.organization_memberships'::regclass,'public.email_optouts'::regclass]
$$;
do $$
declare rel regclass;
begin
  foreach rel in array private.plan_notice_sources() loop
    execute format('create trigger bt_notice_invalidate after insert or update or delete on %s for each row execute function private.plan_notice_invalidate()',rel);
    execute format('create trigger bt_notice_truncate after truncate on %s for each statement execute function private.plan_notice_invalidate()',rel);
    execute format('alter table %s enable always trigger bt_notice_invalidate',rel);
    execute format('alter table %s enable always trigger bt_notice_truncate',rel);
  end loop;
end $$;

-- Reject disabled triggers and stale snapshots before consulting the live
-- authority. Acquire the row lock only at insertion, after the RPC checks.
-- The independent provider lock is still needed across network calls.
create function private.plan_notice_actor_epoch(p_actor uuid) returns bigint
language plpgsql security definer set search_path='' as $$
declare current_epoch bigint;
begin
  if pg_catalog.pg_is_in_recovery() or current_setting('transaction_isolation')<>'read committed' or exists(
    with required(rel,name,mask,fn) as (
      select rel,n,m,'private.plan_notice_invalidate()'::regprocedure
        from unnest(private.plan_notice_sources()) rel
        cross join (values('bt_notice_invalidate',29),('bt_notice_truncate',32)) k(n,m)
      union all
      select rel,'bt_notice_guard',5,'private.plan_notice_guard()'::regprocedure
        from unnest(array['private.plan_notice_grants'::regclass,
          'private.plan_notice_checkouts'::regclass,'private.plan_notice_submissions'::regclass]) rel
    )
    select from required r where not exists(
      select from pg_catalog.pg_trigger t where t.tgrelid=r.rel and t.tgname=r.name
        and t.tgtype=r.mask and t.tgenabled='A' and t.tgfoid=r.fn and t.tgqual is null
        and t.tgattr=''::int2vector and t.tgnargs=0 and not t.tgdeferrable
    )
  ) then raise exception 'NOTICE_GATE' using errcode='55000'; end if;
  select epoch into current_epoch from private.plan_notice_epochs where actor=p_actor;
  if current_epoch is null then raise exception 'NOTICE_GATE' using errcode='55000'; end if;
  return current_epoch;
end $$;

-- A single conflicting device rejects the whole batch. A claim survives
-- refusal, provider timeouts, user changes, and generation replacements.
create function private.plan_notice_guard() returns trigger
language plpgsql security definer set search_path='' as $$
declare g private.plan_notice_grants%rowtype;
begin
  if tg_table_name='plan_notice_grants' then
    g:=new;
  else
    select * into strict g from private.plan_notice_grants where claim=new.claim;
  end if;
  perform from private.plan_notice_epochs where actor=g.actor and epoch=g.actor_epoch for share;
  if not found or private.plan_notice_actor_epoch(g.actor)<>g.actor_epoch
     or jsonb_array_length(g.contact_keys) is distinct from jsonb_array_length(g.versions)
     or jsonb_array_length(g.contact_keys) is distinct from (g.proof->>'destinations')::int
     or (g.channel='email' and jsonb_array_length(g.contact_keys)<>1)
  then raise exception 'NOTICE_GATE' using errcode='55000'; end if;
  if tg_table_name='plan_notice_grants' then
    insert into private.plan_notice_contact_slots(org,site,reserve,slot,channel,contact,claim)
      select g.org,g.site,g.reserve,g.slot,g.channel,k,g.claim
      from jsonb_array_elements_text(g.contact_keys) k order by k;
  end if;
  return null;
end $$;
do $$
declare rel regclass;
begin
  foreach rel in array array['private.plan_notice_grants'::regclass,
    'private.plan_notice_checkouts'::regclass,'private.plan_notice_submissions'::regclass] loop
    execute format('create trigger bt_notice_guard after insert on %s for each row execute function private.plan_notice_guard()',rel);
    execute format('alter table %s enable always trigger bt_notice_guard',rel);
  end loop;
end $$;
revoke all on function private.plan_notice_sources(),private.plan_notice_actor_epoch(uuid),
  private.plan_notice_invalidate(),private.plan_notice_guard() from public,anon,authenticated,service_role;
commit;
