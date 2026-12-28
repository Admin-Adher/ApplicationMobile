-- Only the isolated PostgreSQL 17 fixture after the D1 and retention tests.
\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'bt_v3_test' or current_user<>'postgres'
    or current_setting('server_version_num')::integer / 10000 <> 17
    or to_regprocedure('private.fixture_refresh_index()') is null
    or exists(select from private.plan_v3_fence where org is not null)
    or exists(select from private.plan_v3_authority where org is not null)
  then raise exception 'Disposable inactive fixture required'; end if;
end $$;

begin;
-- The multi-session fixture has already installed these three columns.
alter table public.reserves add column if not exists version bigint not null default 1,
  add column if not exists deadline text, add column if not exists status text,
  add column archived_at timestamptz, add column deleted_at timestamptz,
  add column overdue_last_notified_date date, add column overdue_push_last_notified_date date;
update public.reserves set deadline='2000-01-02',status='open',version=1 where id='pin';
create table public.email_optouts(email text primary key);
create table public.email_notification_log(
  notification_type text,recipient_email text,event_key text,reserve_id text);
\ir ../migrations/20261228180000_plan_v3_legacy_days.sql
commit;

begin;
do $$
declare
  o uuid:='00000000-0000-0000-0000-000000000001';
  d date:=(clock_timestamp() at time zone 'UTC')::date;
  f regprocedure:='public.server_claim_legacy_reminder(uuid,text,text,bigint,date,text,text)';
  r text;
begin
  foreach r in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(r,'private.plan_v3_legacy_days','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      or has_table_privilege(r,'private.plan_v3_legacy_day_holds','SELECT')
      or has_function_privilege(r,f,'EXECUTE') is distinct from (r='service_role')
    then raise exception 'Unexpected legacy reminder access'; end if;
  end loop;
  if public.server_claim_legacy_reminder(o,'other','pin',1,d,'push',null)
    or public.server_claim_legacy_reminder(o,'site','pin',2,d,'push',null)
    or public.server_claim_legacy_reminder(o,'site','pin',1,d+1,'push',null)
    or public.server_claim_legacy_reminder(o,'site','pin',1,d,'email',null)
    or public.server_claim_legacy_reminder(o,'site','pin',1,d,'push','a@example.invalid')
  then raise exception 'Invalid scope admitted'; end if;
  update public.reserves set archived_at=now() where id='pin';
  if public.server_claim_legacy_reminder(o,'site','pin',1,d,'push',null)
  then raise exception 'Archived reminder'; end if;
  update public.reserves set archived_at=null,deadline='31/02/2000' where id='pin';
  if public.server_claim_legacy_reminder(o,'site','pin',1,d,'push',null)
  then raise exception 'Invalid calendar day'; end if;
  update public.reserves set deadline='1/2/2000',overdue_push_last_notified_date=d where id='pin';
  if public.server_claim_legacy_reminder(o,'site','pin',1,d,'push',null)
  then raise exception 'Reminder already marked'; end if;
  insert into public.email_optouts values (' OptOut@Example.invalid ');
  insert into public.email_notification_log values ('reserve-overdue-escalation','History@example.invalid',d::text,'pin');
  if public.server_claim_legacy_reminder(o,'site','pin',1,d,'email','optout@example.invalid')
    or public.server_claim_legacy_reminder(o,'site','pin',1,d,'email','history@example.invalid')
  then raise exception 'Suppression lost'; end if;
  update public.reserves set overdue_push_last_notified_date=null where id='pin';
  update private.plan_v3_fence set org=o,site='site' where singleton;
  if public.server_claim_legacy_reminder(o,'site','pin',1,d,'push',null)
  then raise exception 'Cutover lost'; end if;
  update private.plan_v3_fence set org=null,site=null where singleton;
  if not public.server_claim_legacy_reminder(o,'site','pin',1,d,'push',null)
    or public.server_claim_legacy_reminder(o,'site','pin',1,d,'push',null)
    or not public.server_claim_legacy_reminder(o,'site','pin',1,d,'email',' First@example.invalid ')
    or public.server_claim_legacy_reminder(o,'site','pin',1,d,'email','first@example.invalid')
    or not public.server_claim_legacy_reminder(o,'site','pin',1,d,'email','second@example.invalid')
  then raise exception 'Wrong daily claim'; end if;
  if (select count(*) from private.plan_v3_legacy_days)<>3
    or (select count(*) from private.plan_v3_legacy_day_holds
        where org=o and site='site' and utc_day=d and slot='day/'||d::text
          and reserve='pin' and actor is null and target is null and outcome='uncertain')<>2
  then raise exception 'Wrong cutover history'; end if;
  update public.reserves set version=2 where id='pin';
  if public.server_claim_legacy_reminder(o,'site','pin',2,d,'push',null)
  then raise exception 'Claim reopened across a version change'; end if;
end $$;
rollback;
