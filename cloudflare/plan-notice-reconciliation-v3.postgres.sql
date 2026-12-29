-- Apply once after the notice gate on an inactive pilot. Do not recreate
-- the gate or replace the immutable history of any existing deployment.
begin;
set local lock_timeout='500ms';
do $$ begin
  if to_regprocedure('private.plan_notice_daily_holds(uuid,text,date)') is null
     or exists(select from private.plan_v3_fence where org is not null)
     or exists(select from private.plan_notice_grants)
  then raise exception 'NOTICE_INACTIVE_REQUIRED' using errcode='55000'; end if;
end $$;

-- A provider log can survive a failed update of the reserve counters.
-- Reconcile all sources independently, conservatively blocking the entire
-- reserve/channel/day when any recipient might have received the reminder.
create or replace function private.plan_notice_daily_holds(p_org uuid,p_site text,p_day date)
returns table(reserve text,channel text,slot text)
language plpgsql security definer set search_path='' set datestyle='ISO, YMD' as $$
begin
  if p_day is distinct from (clock_timestamp() at time zone 'UTC')::date
     or not exists(select from private.plan_v3_fence f
       where f.singleton and f.org=p_org and f.site=p_site)
  then raise exception 'NOTICE_GATE' using errcode='55000'; end if;
  return query
    with scope as (
      select r.id,r.overdue_last_notified_date,r.overdue_push_last_notified_date
      from public.reserves r where r.organization_id=p_org and r.chantier_id=p_site
    ), markers(reserve,channel,stamp) as (
      -- Missing counters are normal. A log without a usable day is not.
      select r.id,'email',r.overdue_last_notified_date::text from scope r
        where r.overdue_last_notified_date is not null
      union all select r.id,'push',r.overdue_push_last_notified_date::text from scope r
        where r.overdue_push_last_notified_date is not null
      union all select r.id,'email',e.event_key from scope r
        join public.email_notification_log e on e.reserve_id=r.id
        where e.notification_type in ('reserve-overdue','reserve-overdue-escalation')
    ), attempted as (
      select h.reserve,h.channel from private.plan_v3_legacy_day_holds h
        -- The claim's uniqueness key follows the reserve across sites.
        where h.org=p_org and h.utc_day=p_day
          and (h.site=p_site or exists(select from scope r where r.id=h.reserve))
      union select m.reserve,m.channel from markers m
        -- Older installations use text. Only a strictly earlier ISO day
        -- clears a marker. Quarantine ambiguous dates on this channel only.
        where case when m.stamp ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                    and pg_input_is_valid(m.stamp,'date')
          then m.stamp::date>=p_day else true end
    )
    select a.reserve,a.channel,'day/'||to_char(p_day,'YYYY-MM-DD') from attempted a limit 8193;
end $$;
revoke all on function private.plan_notice_daily_holds(uuid,text,date)
  from public,anon,authenticated,service_role;

commit;
