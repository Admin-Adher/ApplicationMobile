-- Install in one transaction on the inactive primary, after plan_v3_ingress.
-- No routing or provider change. Deploy the guarded legacy producers and
-- retire old binaries and direct provider credentials before starting drain.
set local lock_timeout='1500ms';
do $$ begin
  perform from private.plan_v3_fence where singleton and org is null and drain_org is null for update;
  if not found or exists(select from private.plan_v3_authority where org is not null or d1_baseline is not null)
    then raise exception 'PLAN_V3_INACTIVE_REQUIRED' using errcode='55000'; end if;
end $$;

-- The ticket never leaves the server. Missing replies keep the slot and
-- prevent cutover. Settlement records provider acknowledgement, not delivery.
create table private.plan_v3_notice_attempts (
  ticket uuid primary key default gen_random_uuid(),
  org uuid not null, site text not null, reserve_id text not null, plan_id text,
  slot text not null, channel text not null check(channel in ('email','push')),
  destination bytea not null check(octet_length(destination)=32),
  started_at timestamptz not null default clock_timestamp(), acknowledged_at timestamptz,
  unique(org,reserve_id,slot,channel,destination)
);
create index plan_v3_notice_pending on private.plan_v3_notice_attempts(org,site)
  where acknowledged_at is null;
alter table private.plan_v3_notice_attempts enable row level security;
revoke all on private.plan_v3_notice_attempts from public,anon,authenticated,service_role;

create function private.plan_v3_notice_pending(p_org uuid,p_site text)
returns boolean language sql volatile security definer set search_path='' as $$
  select exists (
    select from private.plan_v3_notice_attempts a
    where a.org=p_org and a.acknowledged_at is null and
      (a.site=p_site or exists (select from public.reserves r where r.organization_id=a.org
        and r.chantier_id=p_site and r.id=a.reserve_id)
       or exists (select from public.site_plans p where p.organization_id=a.org
        and p.chantier_id=p_site and p.id=a.plan_id))
  )
$$;

-- AFTER sees a fresh snapshot after conflicting admission locks have
-- drained. Refuse an older snapshot, even for an administrative switch.
create function private.plan_v3_notice_arm() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.org is not null and (current_setting('transaction_isolation')<>'read committed'
      or private.plan_v3_notice_pending(new.org,new.site)) then
    raise exception 'PLAN_V3_NOTICE_PENDING' using errcode='55000';
  end if;
  return null;
end $$;
create trigger bt_v3_notice_arm after insert or update on private.plan_v3_fence
  for each row execute function private.plan_v3_notice_arm();
alter table private.plan_v3_fence enable always trigger bt_v3_notice_arm;

-- Stop even the preceding daily RPC at the first phase of the drain.
-- Pre-migration callers still need independent retirement and reconciliation.
create function private.plan_v3_notice_day() returns trigger
language plpgsql security definer set search_path='' as $$
declare f private.plan_v3_fence%rowtype;
begin
  select * into strict f from private.plan_v3_fence where singleton for share;
  if (new.org,new.site)=(f.drain_org,f.drain_site) or (new.org,new.site)=(f.org,f.site)
    then return null; end if;
  if new.channel='email' and exists (
    select from public.email_notification_log e where e.reserve_id=new.reserve_id
      and e.notification_type in ('reserve-overdue','reserve-overdue-escalation')
      and case when e.event_key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and pg_input_is_valid(e.event_key,'date')
          then e.event_key::date>new.utc_day else true end)
  then return null; end if;
  return new;
end $$;
create trigger bt_v3_notice_day before insert on private.plan_v3_legacy_days
  for each row execute function private.plan_v3_notice_day();
alter table private.plan_v3_legacy_days enable always trigger bt_v3_notice_day;

create function private.plan_v3_notice_drained(p_org uuid,p_site text) returns boolean
language plpgsql volatile security definer set search_path='' as $$
declare f private.plan_v3_fence%rowtype;
begin
  if pg_is_in_recovery() or current_setting('transaction_isolation')<>'read committed'
    or p_org is null or p_site is null then return false; end if;
  select * into strict f from private.plan_v3_fence where singleton for share;
  return ((p_org,p_site)=(f.org,f.site) or (p_org,p_site)=(f.drain_org,f.drain_site)) is true
    and not private.plan_v3_notice_pending(p_org,p_site) and not exists (
      select from (values
        ('private.plan_v3_fence'::regclass,'bt_v3_notice_arm',21,'private.plan_v3_notice_arm()'::regprocedure),
        ('private.plan_v3_legacy_days'::regclass,'bt_v3_notice_day',7,'private.plan_v3_notice_day()'::regprocedure)
      ) x(rel,n,kind,fn) where not exists(
        select from pg_trigger t where t.tgrelid=x.rel and t.tgname=x.n and t.tgtype=x.kind
          and t.tgfoid=x.fn and t.tgenabled='A' and t.tgqual is null and t.tgattr=''::int2vector
          and not t.tgdeferrable and not t.tgisinternal));
end $$;
revoke all on function private.plan_v3_notice_pending(uuid,text),private.plan_v3_notice_drained(uuid,text),
  private.plan_v3_notice_arm(),private.plan_v3_notice_day() from public,anon,authenticated,service_role;

create function public.server_begin_legacy_notice(
  p_org uuid,p_site text,p_reserve text,p_version bigint,p_day date,p_channel text,p_email text,p_kind text
) returns uuid language plpgsql volatile security definer set search_path='' as $$
declare
  f private.plan_v3_fence%rowtype; r public.reserves%rowtype;
  address text:=lower(btrim(p_email)); k text; result uuid;
begin
  if pg_is_in_recovery() or current_setting('transaction_isolation')<>'read committed'
     or p_org is null or p_site is null or p_site in ('','*') or p_reserve is null
     or p_day is distinct from (clock_timestamp() at time zone 'UTC')::date
     or p_version is null or p_version<1 or p_channel is null or p_channel not in ('email','push')
     or p_kind is null or p_kind not in ('reserve-created','reserve-status-changed','reserve-overdue')
     or (p_channel='push' and p_email is not null)
     or (p_channel='email' and (address is null or address !~ '^[^@[:space:]]+@[^@[:space:]]+$'))
  then return null; end if;
  select * into strict f from private.plan_v3_fence where singleton for share;
  select * into r from public.reserves where organization_id=p_org and chantier_id=p_site
    and id=p_reserve and version=p_version and archived_at is null and deleted_at is null for share;
  if not found or (p_org=coalesce(f.org,f.drain_org) and (
    p_site=coalesce(f.site,f.drain_site) or exists(select from public.site_plans
    where organization_id=p_org and chantier_id=coalesce(f.site,f.drain_site) and id=r.plan_id)))
    or (p_channel='email' and exists(select from public.email_optouts where lower(btrim(email))=address))
  then return null; end if;
  if p_kind='reserve-overdue' then
    if public.server_claim_legacy_reminder(p_org,p_site,p_reserve,p_version,p_day,p_channel,p_email)
       is not true then return null; end if;
    k:='day/'||to_char(p_day,'YYYY-MM-DD');
  elsif p_kind='reserve-created' then k:='create';
  else k:='status/'||p_version::text; end if;
  insert into private.plan_v3_notice_attempts(org,site,reserve_id,plan_id,slot,channel,destination)
    values(p_org,p_site,p_reserve,r.plan_id,k,p_channel,sha256(convert_to(coalesce(address,''),'UTF8')))
    on conflict do nothing returning ticket into result;
  if p_day is distinct from (clock_timestamp() at time zone 'UTC')::date then
    raise exception 'NOTICE_DAY_CHANGED' using errcode='55000';
  end if;
  return result;
end $$;
create function public.server_ack_legacy_notice(p_ticket uuid)
returns boolean language plpgsql volatile security definer set search_path='' as $$
begin
  update private.plan_v3_notice_attempts set acknowledged_at=clock_timestamp()
    where ticket=p_ticket and acknowledged_at is null;
  return found;
end $$;
revoke all on function public.server_begin_legacy_notice(uuid,text,text,bigint,date,text,text,text),
  public.server_ack_legacy_notice(uuid) from public,anon,authenticated,service_role;
grant execute on function public.server_begin_legacy_notice(uuid,text,text,bigint,date,text,text,text),
  public.server_ack_legacy_notice(uuid) to service_role;
notify pgrst,'reload schema';
