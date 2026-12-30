-- Only the isolated PostgreSQL 17 fixture. All simulated attempts roll back.
\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'bt_v3_test' or current_user<>'postgres'
     or current_setting('server_version_num')::integer / 10000 <> 17
     or to_regprocedure('private.fixture_refresh_index()') is null
     or exists(select from private.plan_v3_fence where org is not null or drain_org is not null)
     or exists(select from private.plan_v3_authority where org is not null)
  then raise exception 'Disposable inactive fixture required'; end if;
end $$;
begin;
\ir ../migrations/20261229110000_plan_v3_notice_drain.sql
commit;
begin;
do $$
declare
  o uuid:='00000000-0000-0000-0000-000000000001'; t uuid; m uuid;
  d date:=(clock_timestamp() at time zone 'UTC')::date;
  f regprocedure:='public.server_begin_legacy_notice(uuid,text,text,bigint,date,text,text,text)';
  r text;
begin
  foreach r in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(r,'private.plan_v3_notice_attempts','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      or has_function_privilege(r,'private.plan_v3_notice_drained(uuid,text)','EXECUTE')
      or has_function_privilege(r,'private.plan_v3_notice_pending(uuid,text)','EXECUTE')
      or has_function_privilege(r,f,'EXECUTE') is distinct from (r='service_role')
      or has_function_privilege(r,'public.server_ack_legacy_notice(uuid)','EXECUTE') is distinct from (r='service_role')
    then raise exception 'Unexpected legacy notice privileges'; end if;
  end loop;
  insert into public.email_optouts values ('optout@example.invalid');
  insert into public.email_notification_log values('reserve-overdue','test@example.invalid','broken','pin');
  if private.plan_v3_notice_drained(o,'site')
    or public.server_begin_legacy_notice(o,'site','pin',1,d,'email','test@example.invalid','reserve-overdue') is not null
    or public.server_begin_legacy_notice(o,'site','pin',1,d,'email','OPTOUT@example.invalid','reserve-created') is not null
    or public.server_begin_legacy_notice(o,'site','pin',1,d+1,'push',null,'reserve-overdue') is not null
    or public.server_begin_legacy_notice(o,'site','pin',2,d,'push',null,'reserve-created') is not null
    or public.server_begin_legacy_notice(o,'other','pin',1,d,'push',null,'reserve-created') is not null
    or public.server_begin_legacy_notice(o,'site','pin',1,d,'push',null,'bogus') is not null
    or exists(select from private.plan_v3_notice_attempts)
  then raise exception 'Stale or unauthorized attempt admitted'; end if;
  delete from public.email_notification_log where event_key='broken';
  t:=public.server_begin_legacy_notice(o,'site','pin',1,d,'push',null,'reserve-status-changed');
  m:=public.server_begin_legacy_notice(o,'site','pin',1,d,'email','Test@example.invalid','reserve-overdue');
  if t is null or m is null or public.server_ack_legacy_notice(gen_random_uuid())
     or public.server_begin_legacy_notice(o,'site','pin',1,d,'push',null,'reserve-status-changed') is not null
     or public.server_begin_legacy_notice(o,'site','pin',1,d,'email',' test@example.invalid ','reserve-overdue') is not null
     or not public.server_ack_legacy_notice(m) or public.server_ack_legacy_notice(m)
     or public.server_claim_legacy_reminder(o,'site','pin',1,d,'email','test@example.invalid')
  then raise exception 'Ticket or daily identity reused'; end if;
  update private.plan_v3_notice_attempts set started_at=now()-interval '2 days' where ticket=t;
  update private.plan_v3_fence set drain_org=o,drain_site='other';
  if not private.plan_v3_notice_drained(o,'other') then raise exception 'Unrelated site blocked'; end if;
  update private.plan_v3_fence set drain_site='site';
  if private.plan_v3_notice_drained(o,'site')
     or public.server_begin_legacy_notice(o,'site','pin',1,d,'push',null,'reserve-created') is not null
     or public.server_claim_legacy_reminder(o,'site','pin',1,d,'push',null)
  then raise exception 'Drain failed'; end if;
  begin
    update private.plan_v3_fence set org=o,site='site';
    raise exception 'Unknown attempt ignored';
  exception when sqlstate '55000' then
    if sqlerrm<>'PLAN_V3_NOTICE_PENDING' then raise; end if;
  end;
  if not public.server_ack_legacy_notice(t) or not private.plan_v3_notice_drained(o,'site')
    then raise exception 'Confirmed work not drained'; end if;
  update private.plan_v3_fence set org=o,site='site';
  alter table private.plan_v3_legacy_days disable trigger bt_v3_notice_day;
  if private.plan_v3_notice_drained(o,'site') then raise exception 'Disabled day guard accepted'; end if;
end $$;
rollback;
