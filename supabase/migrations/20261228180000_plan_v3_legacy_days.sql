-- Install atomically after plan_v3_fence, before deploying the legacy
-- reminder handlers. An attempt is consumed before any provider I/O.
create table private.plan_v3_legacy_days (
  org uuid not null, site text not null, reserve_id text not null, utc_day date not null,
  channel text not null check (channel in ('email','push')),
  destination bytea not null check (octet_length(destination)=32),
  claimed_at timestamptz not null default clock_timestamp(),
  primary key (org,reserve_id,utc_day,channel,destination)
);
alter table private.plan_v3_legacy_days enable row level security;
revoke all on private.plan_v3_legacy_days from public,anon,authenticated,service_role;

-- A private reconciliation input only. Any attempt can suppress the
-- whole reserve on its channel. Never interpret a claim as delivery.
create view private.plan_v3_legacy_day_holds with (security_invoker=true) as
  select distinct org,site,utc_day,reserve_id as reserve,channel,
    'day/'||to_char(utc_day,'YYYY-MM-DD') as slot,
    null::uuid as actor,null::text as target,'uncertain'::text as outcome
  from private.plan_v3_legacy_days;
revoke all on private.plan_v3_legacy_day_holds from public,anon,authenticated,service_role;

create function public.server_claim_legacy_reminder(
  p_org uuid,p_site text,p_reserve text,p_version bigint,p_day date,p_channel text,p_email text
) returns boolean language plpgsql volatile security definer set search_path='' as $$
declare
  fence private.plan_v3_fence%rowtype;
  r public.reserves%rowtype;
  address text:=lower(btrim(p_email));
  due date;
  parts text[];
begin
  if p_org is null or p_site is null or p_site in ('','*') or p_reserve is null
     or p_channel is null or p_channel not in ('email','push')
     or p_day is distinct from (clock_timestamp() at time zone 'UTC')::date
     or (p_channel='push' and p_email is not null)
     or (p_channel='email' and (address is null or address !~ '^[^@[:space:]]+@[^@[:space:]]+$'))
  then return false; end if;
  -- Same ordering as the private writer. A committed cutover wins
  -- against a waiting legacy caller, including a stale snapshot.
  select * into strict fence from private.plan_v3_fence where singleton for share;
  select * into r from public.reserves where organization_id=p_org and chantier_id=p_site
    and id=p_reserve and version=p_version and archived_at is null and deleted_at is null
    and status not in ('closed','verification') and deadline is not null for share;
  if not found or (fence.org=p_org and (fence.site=p_site or exists (
      select from public.site_plans where organization_id=p_org and chantier_id=fence.site and id=r.plan_id
    ))) then return false; end if;
  parts:=regexp_match(btrim(r.deadline),'^([0-9]{1,2})/([0-9]{1,2})/([0-9]{4})$');
  begin
    if parts is not null then due:=make_date(parts[3]::int,parts[2]::int,parts[1]::int);
    elsif btrim(r.deadline) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then due:=btrim(r.deadline)::date;
    else return false; end if;
  exception when datetime_field_overflow or invalid_datetime_format then return false;
  end;
  if due>=p_day then return false; end if;

  if p_channel='email' then
    if r.overdue_last_notified_date::date>=p_day
       or exists(select from public.email_optouts where lower(btrim(email))=address)
       or exists(select from public.email_notification_log where reserve_id=p_reserve
         and notification_type in ('reserve-overdue','reserve-overdue-escalation')
         and event_key=to_char(p_day,'YYYY-MM-DD') and lower(btrim(recipient_email))=address)
    then return false; end if;
  elsif r.overdue_push_last_notified_date::date>=p_day then return false;
  end if;

  -- One push fan-out, one email per normalized address. A later
  -- version, escalation, repeated request or lease expiry cannot replay.
  insert into private.plan_v3_legacy_days(org,site,reserve_id,utc_day,channel,destination)
    values(p_org,p_site,p_reserve,p_day,p_channel,sha256(convert_to(coalesce(address,''),'UTF8')))
    on conflict do nothing;
  if not found then return false; end if;
  if p_day is distinct from (clock_timestamp() at time zone 'UTC')::date then
    raise exception 'NOTICE_DAY_CHANGED' using errcode='55000';
  end if;
  return true;
end $$;
revoke all on function public.server_claim_legacy_reminder(uuid,text,text,bigint,date,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.server_claim_legacy_reminder(uuid,text,text,bigint,date,text,text) to service_role;
notify pgrst,'reload schema';
