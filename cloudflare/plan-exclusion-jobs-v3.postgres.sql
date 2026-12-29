-- Install atomically after plan_v3_ingress and plan_v3_notice_drain.
-- Inert until an offline operator pins one approved adapter and baseline.
-- Never create, disable or call a timer, lease, notification or transport.
set local lock_timeout='500ms';
create table private.plan_job_holds_v3 (
  adapter uuid primary key,
  org uuid not null, site text not null check(site<>'*' and btrim(site)=site and length(site) between 1 and 255),
  baseline uuid unique not null,
  installation uuid unique, epoch uuid unique,
  started_at timestamptz, released_at timestamptz,
  check((installation is null and epoch is null and started_at is null)
    or (installation is not null and epoch is not null and epoch<>installation and started_at is not null))
);
create unique index plan_job_single_hold_v3 on private.plan_job_holds_v3((true)) where released_at is null;
alter table private.plan_job_holds_v3 enable row level security;
revoke all on private.plan_job_holds_v3 from public,anon,authenticated,service_role;

-- The existing queue triggers already refuse new tickets and leases on
-- both OLD and NEW scope, even for the old cron job. Keep their drain in
-- place across restarts. Other sites continue to use both queues.
create function private.plan_job_hold_guard_v3() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and (new.drain_org,new.drain_site) is not distinct from
     (old.drain_org,old.drain_site) and new.singleton is true then return null; end if;
  if exists(select from private.plan_job_holds_v3 where released_at is null and installation is not null)
    then raise exception 'PLAN_JOB_HELD' using errcode='55000'; end if;
  return null;
end $$;
revoke all on function private.plan_job_hold_guard_v3() from public,anon,authenticated,service_role;
create trigger bt_job_hold_rows after update or delete on private.plan_v3_fence
  for each row execute function private.plan_job_hold_guard_v3();
create trigger bt_job_hold_truncate before truncate on private.plan_v3_fence
  for each statement execute function private.plan_job_hold_guard_v3();
alter table private.plan_v3_fence enable always trigger bt_job_hold_rows;
alter table private.plan_v3_fence enable always trigger bt_job_hold_truncate;

-- Offline recovery only, after quarantine, reconciliation and disarming D1.
-- Exact identifiers prevent a stale release. Retain every former installation
-- and all job/notice records. A NULL epoch cancels only an unused pin.
create function private.release_plan_job_hold_v3(p_adapter uuid,p_baseline uuid,p_epoch uuid) returns void
language plpgsql security invoker set search_path='' as $$
begin
  if current_setting('transaction_isolation')<>'read committed' or pg_is_in_recovery() then
    raise exception 'PLAN_JOB_RELEASE' using errcode='55000'; end if;
  perform 1 from private.plan_v3_fence where singleton for update nowait;
  if not found then raise exception 'PLAN_JOB_RELEASE' using errcode='55000'; end if;
  perform 1 from private.plan_v3_authority where singleton and d1_baseline is null for share nowait;
  if not found then raise exception 'PLAN_JOB_RELEASE' using errcode='55000'; end if;
  update private.plan_job_holds_v3 set released_at=clock_timestamp()
    where adapter=p_adapter and baseline=p_baseline and epoch is not distinct from p_epoch and released_at is null;
  if not found then raise exception 'PLAN_JOB_RELEASE' using errcode='55000'; end if;
end $$;
revoke all on function private.release_plan_job_hold_v3(uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- The caller cannot select a destination, start a drain or clear a hold.
-- An absent epoch requests an idempotent enrollment. A non-null epoch
-- can only recheck that same ownership. No read replica or stale snapshot.
create function public.server_plan_job_hold_v3(p_org uuid,p_site text,p_adapter uuid,p_baseline uuid,
    p_installation uuid,p_epoch uuid,p_challenge text,p_time bigint)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare h private.plan_job_holds_v3%rowtype;
begin
  if pg_is_in_recovery() or current_setting('transaction_isolation')<>'read committed'
      or current_setting('transaction_read_only')<>'off' or current_setting('session_replication_role')<>'origin'
      or p_installation is null or p_installation='00000000-0000-0000-0000-000000000000'
      or p_time is null or abs(extract(epoch from clock_timestamp())*1000-p_time)>10000
      or p_challenge is null or p_challenge !~ '^[a-f0-9]{32}$'
  then raise exception 'PLAN_JOB_CLOSED' using errcode='55000'; end if;

  if p_epoch is null then
    perform 1 from private.plan_v3_fence where singleton and drain_org=p_org and drain_site=p_site for update nowait;
  else
    perform 1 from private.plan_v3_fence where singleton and drain_org=p_org and drain_site=p_site for share nowait;
  end if;
  if not found then raise exception 'PLAN_JOB_CLOSED' using errcode='55000'; end if;
  perform 1 from private.plan_v3_authority where singleton and
    (org is null or (org,site)=(p_org,p_site)) and
    (d1_baseline is null or (d1_baseline=p_baseline and p_epoch is not null)) for share nowait;
  if not found then raise exception 'PLAN_JOB_CLOSED' using errcode='55000'; end if;
  select * into strict h from private.plan_job_holds_v3
    where adapter=p_adapter and baseline=p_baseline and org=p_org and site=p_site and released_at is null;

  if not exists(select from pg_trigger where tgrelid='private.plan_v3_fence'::regclass
      and tgname='bt_v3_ingress_arm' and tgtype=21 and tgenabled='A' and tgqual is null and tgattr=''::int2vector
      and not tgdeferrable and tgfoid='private.plan_v3_ingress_arm()'::regprocedure)
    or (select count(*) from pg_trigger where tgrelid='private.plan_v3_fence'::regclass
      and ((tgname='bt_job_hold_rows' and tgtype=25) or (tgname='bt_job_hold_truncate' and tgtype=34))
      and tgenabled='A' and tgqual is null and tgattr=''::int2vector
      and not tgdeferrable and tgfoid='private.plan_job_hold_guard_v3()'::regprocedure)<>2
    or exists (
      select from (values
        ('private.plan_v3_ingress_queue()'::regprocedure,'d427554486a7a5a320c1c3fd8da3f5ab207cc082f7cd87da1916f44ed930dc93'),
        ('private.plan_v3_ingress_clear(uuid,text)'::regprocedure,'fb88481bbf0ec6569b5b14a607a8d03484167ae5b572a0f6feb575c5e202cfd3'),
        ('private.plan_v3_notice_pending(uuid,text)'::regprocedure,'7acfde854dd2b1e36089ebc1a4fe2405218a56ddb4eced6d0de7ebb50a4e3b27'),
        ('private.plan_v3_notice_drained(uuid,text)'::regprocedure,'feff7bb57a055db683a2449a5958d97be388fb995b486c11315584956dc53c81')
      ) expected(fn,digest) where not exists(
        select from pg_proc p where p.oid=expected.fn and p.prosecdef and p.provolatile='v'
          and p.proconfig=array['search_path=""'] and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=expected.digest))
    or private.plan_v3_ingress_clear(p_org,p_site) is not true
    or private.plan_v3_notice_drained(p_org,p_site) is not true
  then raise exception 'PLAN_JOB_CLOSED' using errcode='55000'; end if;

  if p_epoch is null and h.installation is null then
    -- Change the row version as well as taking the lock. A stale
    -- REPEATABLE READ transaction cannot subsequently lift the drain.
    update private.plan_v3_fence set drain_site=p_site where singleton and org is null
      and drain_org=p_org and drain_site=p_site;
    if not found then raise exception 'PLAN_JOB_CLOSED' using errcode='55000'; end if;
    update private.plan_job_holds_v3 set installation=p_installation,epoch=gen_random_uuid(),started_at=clock_timestamp()
      where adapter=p_adapter and installation is null and released_at is null returning * into strict h;
  end if;
  if h.installation is distinct from p_installation or h.epoch is null
     or (p_epoch is not null and h.epoch<>p_epoch)
     or abs(extract(epoch from clock_timestamp())*1000-p_time)>10000
  then raise exception 'PLAN_JOB_CLOSED' using errcode='55000'; end if;
  return jsonb_build_object('challenge',p_challenge,'installation',p_installation,'epoch',h.epoch);
end $$;
revoke all on function public.server_plan_job_hold_v3(uuid,text,uuid,uuid,uuid,uuid,text,bigint)
  from public,anon,authenticated,service_role;
grant execute on function public.server_plan_job_hold_v3(uuid,text,uuid,uuid,uuid,uuid,text,bigint) to service_role;
