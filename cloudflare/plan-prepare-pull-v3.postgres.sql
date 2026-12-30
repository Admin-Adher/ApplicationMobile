-- Install atomically after the V3 ingress guards. This script schedules,
-- disables and removes nothing. It never writes to the existing queues on
-- installation. Only the server can poll, with an explicit expected mode.
create table private.plan_wakeup_control (
  singleton boolean primary key default true check(singleton),
  mode text not null default 'shadow' check(mode in ('shadow','active')),
  retired_job_id bigint check(retired_job_id>0),
  last_tick bigint check(last_tick>=0),
  check (mode='shadow' or retired_job_id is not null)
);
alter table private.plan_wakeup_control enable row level security;
revoke all on private.plan_wakeup_control from public,anon,authenticated,service_role;
insert into private.plan_wakeup_control(singleton) values(true);

-- Only an operator may perform a later cutover. Drain the old job, retain
-- its disabled row, retire both dispatchers, then pin the observed job id
-- and activate in the same transaction. No client can do that via the RPC.
-- Fence external DDL and schedule changes for the entire cutover. A
-- reactivated legacy command cannot deliver without the retired functions.
-- Cron metadata is read-only here. Recheck it on both sides of allocation.
create function private.plan_wakeup_retired(p_job bigint) returns void
language plpgsql security invoker set search_path='' as $$
begin
  if p_job is null or p_job<=0 or pg_is_in_recovery()
     or current_setting('transaction_isolation')<>'read committed'
     or current_setting('cron.log_run',true) is distinct from 'on'
     or current_setting('session_replication_role')<>'origin'
     or not pg_try_advisory_xact_lock(340317409)
  then raise exception 'PLAN_WAKEUP_UNPROVEN' using errcode='55000'; end if;

  if (select count(*) from pg_catalog.pg_class c
        join pg_catalog.pg_depend d on d.classid='pg_class'::regclass
          and d.objid=c.oid and d.objsubid=0 and d.deptype='e'
        join pg_catalog.pg_extension e on d.refclassid='pg_extension'::regclass and e.oid=d.refobjid
        where c.oid in ('cron.job'::regclass,'cron.job_run_details'::regclass)
          and c.relkind='r' and not row_security_active(c.oid) and e.extname='pg_cron')<>2
     or not exists (
       select from cron.job j where j.jobid=p_job and j.active is false
         and j.database=current_database() and j.jobname='bt-plan-preparation-v1'
         and j.schedule='30 seconds' and j.command='select private.dispatch_plan_preparation()'
     )
     or exists (
       select from cron.job j where j.active is not false and (
         j.jobname='bt-plan-preparation-v1' or j.command is null
         or j.command ~* '(dispatch_plan_preparation|server_plan_wakeups|api/cron/plan-prepare)'
       )
     )
     or exists (
       select from cron.job_run_details r where
         (r.jobid=p_job or r.command ~* '(dispatch_plan_preparation|server_plan_wakeups|api/cron/plan-prepare)')
         -- A crashed job can have a terminal state but no end_time.
         and (r.status is null or r.status not in ('succeeded','failed'))
     )
     or exists (
       select from pg_catalog.pg_proc p where p.pronamespace='private'::regnamespace
         and p.proname in ('dispatch_plan_preparation','dispatch_plan_preparation_v1')
     )
  then raise exception 'PLAN_WAKEUP_UNPROVEN' using errcode='55000'; end if;

  -- A missing guard or a modified allocator must not silently change the
  -- budget, scope, lock order, leases or retry behaviour of the pull path.
  if exists (
    select from (values
      ('private.refresh_plan_preparation()'::regprocedure,false,'0840c521447489b899efcf72adbbfb8eb3d2d81022ace3a6495bf0a35453f45c'),
      ('private.next_plan_transport_ticket(boolean)'::regprocedure,false,'a3723416d7aecbd0a27a8bd8c28569f77c051f74f09dc18467963f66cf6ff9cb'),
      ('private.plan_v3_ingress_queue()'::regprocedure,true,'d427554486a7a5a320c1c3fd8da3f5ab207cc082f7cd87da1916f44ed930dc93')
    ) expected(fn,definer,body_hash)
    where not exists (
      select from pg_catalog.pg_proc p join pg_catalog.pg_language l on l.oid=p.prolang
      where p.oid=expected.fn and p.prokind='f' and l.lanname='plpgsql' and p.provolatile='v'
        and p.prosecdef=expected.definer and p.proconfig=array['search_path=""']
        and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=expected.body_hash
    )
  ) or exists (
    select from unnest(array['private.plan_preparation'::regclass,'private.plan_transport_groups'::regclass]) q(rel)
    cross join (values('bt_v3_ingress_rows',29),('bt_v3_ingress_truncate',34)) expected(name,kind)
    where not exists (
      select from pg_catalog.pg_trigger t
      where t.tgrelid=q.rel and t.tgname=expected.name and t.tgtype=expected.kind
        and t.tgenabled='A' and t.tgqual is null and t.tgattr=''::int2vector
        and t.tgfoid='private.plan_v3_ingress_queue()'::regprocedure and not t.tgdeferrable
    )
  ) then raise exception 'PLAN_WAKEUP_GUARD' using errcode='55000'; end if;
end $$;
revoke all on function private.plan_wakeup_retired(bigint) from public,anon,authenticated,service_role;

create function private.plan_wakeup_switch() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if tg_op<>'UPDATE' or
     (old.last_tick is not null and (new.last_tick is null or new.last_tick<old.last_tick)) or
     (old.retired_job_id is not null and new.retired_job_id is distinct from old.retired_job_id)
  then raise exception 'PLAN_WAKEUP_CONTROL' using errcode='55000'; end if;
  if new.mode='active' and old.mode<>'active' then
    perform private.plan_wakeup_retired(new.retired_job_id);
  end if;
  return new;
end $$;
revoke all on function private.plan_wakeup_switch() from public,anon,authenticated,service_role;
create trigger bt_wakeup_switch before update or delete on private.plan_wakeup_control
  for each row execute function private.plan_wakeup_switch();
create trigger bt_wakeup_keep before truncate on private.plan_wakeup_control
  for each statement execute function private.plan_wakeup_switch();
alter table private.plan_wakeup_control enable always trigger bt_wakeup_switch;
alter table private.plan_wakeup_control enable always trigger bt_wakeup_keep;

create function public.server_plan_wakeups(p_tick bigint,p_mode text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  ctl private.plan_wakeup_control%rowtype;
  f private.plan_v3_fence%rowtype;
  tickets uuid[]:='{}';
  room integer;
  t uuid;
begin
  if p_mode is null or p_mode not in ('shadow','active') or
     p_tick is distinct from floor(extract(epoch from clock_timestamp())/30)::bigint
  then raise exception 'PLAN_WAKEUP_REQUEST' using errcode='22023'; end if;
  select * into strict ctl from private.plan_wakeup_control where singleton;
  if ctl.mode<>p_mode then raise exception 'PLAN_WAKEUP_MODE' using errcode='55000'; end if;
  if p_mode='shadow' then
    return jsonb_build_object('mode','shadow','tick',p_tick,'tickets',tickets);
  end if;

  -- Serialize against legacy dispatch, maintenance and all other callers.
  -- Recheck the mode under the row lock before touching any existing queue.
  if not pg_try_advisory_xact_lock(340317409)
  then raise exception 'PLAN_WAKEUP_BUSY' using errcode='55P03'; end if;
  select * into strict ctl from private.plan_wakeup_control where singleton for update nowait;
  if ctl.mode<>p_mode or ctl.last_tick>=p_tick or
     p_tick<>floor(extract(epoch from transaction_timestamp())/30)::bigint
  then raise exception 'PLAN_WAKEUP_STALE' using errcode='55000'; end if;
  perform private.plan_wakeup_retired(ctl.retired_job_id);
  select * into strict f from private.plan_v3_fence where singleton for share nowait;
  if (f.org is null)<>(f.site is null) or (f.drain_org is null)<>(f.drain_site is null)
     or (f.org is not null and f.drain_org is not null and (f.org,f.site)<>(f.drain_org,f.drain_site))
  then raise exception 'PLAN_WAKEUP_GUARD' using errcode='55000'; end if;

  -- Reserve both queues' live slots before refreshing the source rows.
  -- A V2 cleanup is in the transport table, not in plan_preparation.
  select 2-(select count(*) from private.plan_preparation where deadline>now())-
    (select count(*) from private.plan_transport_groups where deadline>now()) into room;
  perform private.refresh_plan_preparation();
  if room>0 then
    for t in
      with candidates as (
        select org,site,plan from private.plan_preparation where payload is null
          and (org,site) is distinct from (coalesce(f.org,f.drain_org),coalesce(f.site,f.drain_site))
          and (deadline is null or deadline<=now()) and retry_at<=now()
        order by attempts, retry_at desc, plan limit room for update skip locked
      )
      update private.plan_preparation j set ticket=gen_random_uuid(),lease=null,
        deadline=now()+interval '100 seconds'
        from candidates c where (j.org,j.site,j.plan)=(c.org,c.site,c.plan)
        returning j.ticket
    loop
      tickets:=array_append(tickets,t);
      room:=room-1;
    end loop;
  end if;

  -- Keep cleanup, conversion scope and charging in the existing allocator.
  if room>0 and exists(select from private.plan_transport_budget where singleton and enabled and not manual) then
    while room>0 loop
      t:=private.next_plan_transport_ticket(false);
      exit when t is null;
      tickets:=array_append(tickets,t);
      room:=room-1;
    end loop;
  end if;
  -- A committed tick is consumed even if the caller loses its response.
  -- Keep the high-water mark only. Never persist a replayable result here.
  if cardinality(tickets)>2 or p_tick<>floor(extract(epoch from clock_timestamp())/30)::bigint
  then raise exception 'PLAN_WAKEUP_STALE' using errcode='55000'; end if;
  update private.plan_wakeup_control set last_tick=p_tick
    where singleton and mode=p_mode and retired_job_id=ctl.retired_job_id
      and last_tick is not distinct from ctl.last_tick and (last_tick is null or last_tick<p_tick);
  if not found then raise exception 'PLAN_WAKEUP_STALE' using errcode='55000'; end if;
  perform private.plan_wakeup_retired(ctl.retired_job_id);
  if not exists(select from private.plan_wakeup_control where singleton
       and mode=p_mode and retired_job_id=ctl.retired_job_id and last_tick=p_tick)
     or p_tick<>floor(extract(epoch from clock_timestamp())/30)::bigint
  then raise exception 'PLAN_WAKEUP_STALE' using errcode='55000'; end if;
  return jsonb_build_object('mode','active','tick',p_tick,'tickets',tickets);
end $$;
revoke all on function public.server_plan_wakeups(bigint,text) from public,anon,authenticated,service_role;
grant execute on function public.server_plan_wakeups(bigint,text) to service_role;
