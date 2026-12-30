-- Install atomically on an inactive pilot after plan_v3_business_images.
-- No activation, URL issuance, job dispatch or new application privilege.
-- Hold external legacy routes and storage writers separately. In particular
-- a SQL transaction cannot prove the absence of an outstanding signed PUT.
set local lock_timeout='1500ms';
do $$
declare f regprocedure;
begin
  foreach f in array array['public.server_finish_plan_preparation(uuid,text,text,text)'::regprocedure,
    'public.server_finish_plan_transport(uuid,jsonb)'::regprocedure] loop
    if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute')
      or not has_function_privilege('service_role',f,'execute') then
      raise exception 'PLAN_V3_JOB_ACL' using errcode='55000';
    end if;
  end loop;
  perform 1 from private.plan_v3_fence where singleton and org is null for update;
  if not found then raise exception 'PLAN_V3_DRAIN_REQUIRED' using errcode='55000'; end if;
  perform 1 from private.plan_v3_authority
    where singleton and org is null and d1_baseline is null for update;
  if not found then raise exception 'PLAN_V3_DRAIN_REQUIRED' using errcode='55000'; end if;
end $$;

-- Optional two-stage drain. Set only drain_org/drain_site first. The timer
-- keeps serving other sites. Outstanding claims can finish. Under the same
-- singleton lock the operator may withdraw *unclaimed* tickets for this
-- exact scope, then arm the ordinary content fence. Never clear a lease
-- because its deadline elapsed. Rollback must explicitly clear the drain.
alter table private.plan_v3_fence add column drain_org uuid, add column drain_site text,
  add constraint plan_v3_drain_pair check (
    (drain_org is null and drain_site is null) or
    (drain_org is not null and drain_site is not null and drain_site<>'*'
     and length(drain_site) between 1 and 255 and btrim(drain_site)=drain_site
     and (org is null or (org,site)=(drain_org,drain_site))));

-- Never lose evidence of an unresolved worker on a queue retry, source
-- replacement or row deletion. Normal successful finish RPCs clear only
-- their own claim. An interrupted storage mutation requires offline review.
create table private.plan_v3_ingress_jobs (
  lease uuid primary key,
  org uuid not null, site text not null,
  operation text not null check (operation in ('prepare','publish','remove')),
  observed_at timestamptz not null default clock_timestamp()
);
create index plan_v3_ingress_scope on private.plan_v3_ingress_jobs(org,site);
alter table private.plan_v3_ingress_jobs enable row level security;
revoke all on private.plan_v3_ingress_jobs from public,anon,authenticated,service_role;

create function private.plan_v3_ingress_queue() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  f private.plan_v3_fence%rowtype;
  was_target boolean:=false; is_target boolean:=false;
  q_org uuid; q_site text; issuing boolean; job text;
begin
  select * into strict f from private.plan_v3_fence where singleton for share;
  if tg_op='TRUNCATE' then
    if f.org is not null or f.drain_org is not null then
      raise exception 'PLAN_V3_QUEUE_CLOSED' using errcode='55000';
    end if;
    return null;
  end if;
  q_org:=coalesce(f.org,f.drain_org);
  q_site:=coalesce(f.site,f.drain_site);
  if tg_op<>'INSERT' then was_target:=(old.org,old.site)=(q_org,q_site); end if;
  if tg_op<>'DELETE' then is_target:=(new.org,new.site)=(q_org,q_site); end if;
  issuing:=tg_op<>'DELETE' and (
    (new.ticket is not null and (tg_op='INSERT' or new.ticket is distinct from old.ticket))
    or (new.lease is not null and (tg_op='INSERT' or new.lease is distinct from old.lease)));
  if (was_target or is_target) and (f.org is not null or issuing
      or (tg_op='UPDATE' and was_target is distinct from is_target)) then
    raise exception 'PLAN_V3_QUEUE_CLOSED' using errcode='55000';
  end if;
  if tg_op<>'DELETE' and new.lease is not null
     and (tg_op='INSERT' or new.lease is distinct from old.lease) then
    if tg_table_name='plan_transport_groups' then job:='remove';
    elsif new.payload is null then job:='prepare';
    else job:='publish'; end if;
    insert into private.plan_v3_ingress_jobs(lease,org,site,operation)
      values(new.lease,new.org,new.site,job);
  end if;
  return null;
end $$;
revoke all on function private.plan_v3_ingress_queue() from public,anon,authenticated,service_role;

do $$
declare rel regclass;
begin
  foreach rel in array array['private.plan_preparation'::regclass,'private.plan_transport_groups'::regclass] loop
    execute format('create trigger bt_v3_ingress_rows after insert or update or delete on %s for each row execute function private.plan_v3_ingress_queue()',rel);
    execute format('create trigger bt_v3_ingress_truncate before truncate on %s for each statement execute function private.plan_v3_ingress_queue()',rel);
    execute format('alter table %s enable always trigger bt_v3_ingress_rows',rel);
    execute format('alter table %s enable always trigger bt_v3_ingress_truncate',rel);
  end loop;
end $$;
insert into private.plan_v3_ingress_jobs(lease,org,site,operation)
  select lease,org,site,case when payload is null then 'prepare' else 'publish' end
  from private.plan_preparation where lease is not null
  union all select lease,org,site,'remove' from private.plan_transport_groups where lease is not null;

create function private.plan_v3_ingress_clear(p_org uuid,p_site text) returns boolean
language sql volatile security definer set search_path='' as $$
  select p_org is not null and p_site is not null and p_site<>'*'
    and not exists(select from private.plan_v3_ingress_jobs where org=p_org and site=p_site)
    and not exists(select from private.plan_preparation
      where org=p_org and site=p_site and (ticket is not null or lease is not null))
    and not exists(select from private.plan_transport_groups
      where org=p_org and site=p_site and (ticket is not null or lease is not null))
    and not exists (
      select from (values
        ('private.plan_preparation'::regclass,'bt_v3_ingress_rows',29),
        ('private.plan_preparation'::regclass,'bt_v3_ingress_truncate',34),
        ('private.plan_transport_groups'::regclass,'bt_v3_ingress_rows',29),
        ('private.plan_transport_groups'::regclass,'bt_v3_ingress_truncate',34)
      ) as expected(rel,name,kind)
      where not exists(
        select from pg_catalog.pg_trigger t
        where t.tgrelid=expected.rel and t.tgname=expected.name and t.tgtype=expected.kind
          and t.tgenabled='A' and t.tgqual is null and t.tgattr=''::int2vector
          and not t.tgdeferrable and t.tgfoid='private.plan_v3_ingress_queue()'::regprocedure
      )
    )
$$;
revoke all on function private.plan_v3_ingress_clear(uuid,text) from public,anon,authenticated,service_role;

-- AFTER the exclusive singleton lock was acquired. Never authorize a switch
-- from a snapshot predating a concurrent claim that just committed.
create function private.plan_v3_ingress_arm() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.org is not null and (current_setting('transaction_isolation')<>'read committed'
      or private.plan_v3_ingress_clear(new.org,new.site) is not true) then
    raise exception 'PLAN_V3_QUEUE_NOT_DRAINED' using errcode='55000';
  end if;
  return null;
end $$;
revoke all on function private.plan_v3_ingress_arm() from public,anon,authenticated,service_role;
create trigger bt_v3_ingress_arm after insert or update on private.plan_v3_fence
  for each row execute function private.plan_v3_ingress_arm();
alter table private.plan_v3_fence enable always trigger bt_v3_ingress_arm;

-- Avoid failing a mixed timer transaction before unrelated jobs can run.
-- The primary guard remains active for direct writes and obsolete clients.
create or replace function private.refresh_plan_preparation() returns void
language plpgsql security invoker set search_path='' as $$
declare f private.plan_v3_fence%rowtype;
begin
  select * into strict f from private.plan_v3_fence where singleton for share;
  delete from private.plan_preparation j where
    (j.org,j.site) is distinct from (coalesce(f.org,f.drain_org),coalesce(f.site,f.drain_site))
    and not exists(select from private.plan_preparation_sources s
      where (j.org,j.site,j.plan,j.asset,j.source)=(s.org,s.site,s.plan,s.asset,s.source) and j.version=1);
  insert into private.plan_preparation(org,site,plan,asset,source)
    select org,site,plan,asset,source from private.plan_preparation_sources
    where (org,site) is distinct from (coalesce(f.org,f.drain_org),coalesce(f.site,f.drain_site))
    on conflict do nothing;
end $$;
revoke all on function private.refresh_plan_preparation() from public,anon,authenticated,service_role;

-- Timer and manual paths acquire the same shared lock before allocating capacity.
create or replace function private.dispatch_plan_preparation_v1(p_capacity int default 2)
returns int language plpgsql security invoker set search_path='' as $$
declare sent integer:=0; room integer; t uuid; f private.plan_v3_fence%rowtype;
begin
  if not pg_try_advisory_xact_lock(340317409) then return 0; end if;
  select * into strict f from private.plan_v3_fence where singleton for share;
  perform private.refresh_plan_preparation();
  select least(greatest(coalesce(p_capacity,0),0),3)-count(*)::int into room
    from private.plan_preparation where deadline>now();
  if room<=0 then return 0; end if;
  -- New imports come first. An expired ticket/lease is safe to retry.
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
    perform net.http_post(
      url:='https://buildtrack-mobile.vercel.app/api/cron/plan-prepare',
      body:=jsonb_build_object('ticket',t),timeout_milliseconds:=110000);
    sent:=sent+1;
  end loop;
  return sent;
end $$;
revoke all on function private.dispatch_plan_preparation_v1(int) from public,anon,authenticated,service_role;

create or replace function private.next_plan_transport_ticket(p_manual boolean)
returns uuid language plpgsql security invoker set search_path='' as $$
declare budget private.plan_transport_budget; t uuid; f private.plan_v3_fence%rowtype;
begin
  if p_manual and current_user<>'postgres' then raise insufficient_privilege; end if;
  if not pg_try_advisory_xact_lock(340317409) then return null; end if;
  select * into strict f from private.plan_v3_fence where singleton for share;
  select * into budget from private.plan_transport_budget
    where singleton and enabled and manual=p_manual for update;
  if not found or (budget.scope_org,budget.scope_site)=(coalesce(f.org,f.drain_org),coalesce(f.site,f.drain_site))
    then return null; end if;
  if p_manual and (
    exists(select 1 from private.plan_preparation j where (j.org,j.site)=(budget.scope_org,budget.scope_site)
      and j.payload is not null and j.deadline>now()) or
    exists(select 1 from private.plan_transport_groups g where (g.org,g.site)=(budget.scope_org,budget.scope_site)
      and g.deadline>now())) then return null; end if;

  -- Never remove an active manifest. The grace period exceeds the lease
  -- and cron HTTP timeout. Cleanup does not consume conversion credits.
  with candidate as (
    select g.id from private.plan_transport_groups g
    where (g.org,g.site)=(budget.scope_org,budget.scope_site) and g.retry_at<=now() and not exists(
      select 1 from private.plan_preparation j where j.r2_manifest is not null and j.r2_manifest->>'id'=g.id::text)
    order by g.retry_at limit 1 for update skip locked
  )
  update private.plan_transport_groups g set ticket=gen_random_uuid(),lease=null,
    deadline=now()+interval '100 seconds',retry_at=now()+interval '1 hour'
    from candidate c where c.id=g.id returning g.ticket into t;
  if found then return t; end if;
  if budget.remaining<=0 then return null; end if;

  with candidate as (
    select org,site,plan from private.plan_preparation
    where (org,site)=(budget.scope_org,budget.scope_site) and version=1
      and payload is not null and etag is not null and r2_manifest is null
      and r2_attempts<3 and r2_retry_at<=now() and (deadline is null or deadline<=now())
    order by r2_attempts,finished desc,plan limit 1 for update skip locked
  )
  update private.plan_preparation j set ticket=gen_random_uuid(),lease=null,
    deadline=now()+interval '100 seconds',r2_attempts=j.r2_attempts+1,r2_retry_at=now()+interval '5 minutes'
    from candidate c where (j.org,j.site,j.plan)=(c.org,c.site,c.plan)
    returning j.ticket into t;
  if found then
    -- Charge at dispatch, even if the worker fails to start.
    update private.plan_transport_budget set remaining=remaining-1 where singleton;
  end if;
  return t;
end $$;
revoke all on function private.next_plan_transport_ticket(boolean) from public,anon,authenticated,service_role;

-- Preserve the existing finish RPC signatures, ACLs and content checks.
-- Only a positive finish for the right operation can discharge a worker.
create or replace function public.server_finish_plan_preparation(p_lease uuid,p_payload text,p_etag text,p_error text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_error is null then
    if coalesce(octet_length(p_payload),0) not between 100 and 2600000
      or coalesce(length(p_etag),0) not between 1 and 200 then return false; end if;
    update private.plan_preparation j set payload=p_payload,etag=p_etag,finished=clock_timestamp(),
        last_error=null,lease=null,deadline=null
      where j.lease=p_lease and j.deadline>clock_timestamp() and j.payload is null and j.version=1
        and exists(select 1 from private.plan_preparation_sources s where
          (j.org,j.site,j.plan,j.asset,j.source)=(s.org,s.site,s.plan,s.asset,s.source));
  else
    update private.plan_preparation set lease=null,deadline=null,last_error=left(p_error,48),
      retry_at=clock_timestamp()+case when attempts>=3 then interval '12 hours'
        else interval '90 seconds' * greatest(attempts,1) end
      where lease=p_lease and payload is null;
  end if;
  if not found then return false; end if;
  delete from private.plan_v3_ingress_jobs where lease=p_lease and operation='prepare';
  if not found then raise exception 'PLAN_V3_UNKNOWN_JOB' using errcode='55000'; end if;
  return true;
end $$;

create or replace function public.server_finish_plan_transport(p_lease uuid,p_manifest jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  if p_manifest is null then
    delete from private.plan_transport_groups g where g.lease=p_lease and g.deadline>clock_timestamp()
      and not exists(select 1 from private.plan_preparation j where j.r2_manifest is not null and j.r2_manifest->>'id'=g.id::text);
    if not found then return false; end if;
    delete from private.plan_v3_ingress_jobs where lease=p_lease and operation='remove';
    if not found then raise exception 'PLAN_V3_UNKNOWN_JOB' using errcode='55000'; end if;
    return true;
  end if;
  if octet_length(p_manifest::text)>1024 or p_manifest->>'id' is distinct from p_lease::text
      or p_manifest->'version' is distinct from '2'::jsonb or not coalesce(p_manifest->>'binding' ~ '^[0-9a-f]{64}$',false)
      or exists(select 1 from unnest(array['image','geometry','detail']) as k where
        not coalesce(p_manifest->k->>'sha256' ~ '^[0-9a-f]{64}$',false) or
        not coalesce(p_manifest->k->>'bytes' ~ '^[1-9][0-9]{0,6}$',false))
    then return false; end if;
  update private.plan_preparation j set r2_manifest=p_manifest,lease=null,deadline=null
    where j.lease=p_lease and j.deadline>clock_timestamp() and j.payload is not null and j.version=1
      and j.r2_manifest is null and j.etag is not null
      and exists(select 1 from private.plan_transport_groups g where g.id=p_lease and g.store=p_manifest->>'store' and g.ticket is null and g.lease is null)
      and exists(select 1 from private.plan_transport_budget where singleton and enabled and (scope_org,scope_site)=(j.org,j.site))
      and exists(select 1 from private.plan_preparation_sources s
        where (j.org,j.site,j.plan,j.asset,j.source)=(s.org,s.site,s.plan,s.asset,s.source));
  if not found then return false; end if;
  delete from private.plan_v3_ingress_jobs where lease=p_lease and operation='publish';
  if not found then raise exception 'PLAN_V3_UNKNOWN_JOB' using errcode='55000'; end if;
  return true;
end $$;

-- Keep the retention and authority checks in the live predicate. A
-- positive local check is necessary but never substitutes for the external
-- controller, independent URL drain, worker bindings or credential checks.
create or replace function private.plan_v3_d1_locked(p_org uuid,p_site text,p_baseline uuid) returns boolean
language plpgsql volatile security definer set search_path='' as $$
begin
  if p_baseline is null or private.plan_v3_authority_locked(p_org,p_site) is not true then
    return false;
  end if;
  return exists (
    select from private.plan_v3_authority where singleton and org=p_org and site=p_site
      and d1_baseline=p_baseline
  ) and private.plan_v3_ingress_clear(p_org,p_site) is true and exists (
    select from pg_catalog.pg_trigger t
    where t.tgrelid='private.plan_v3_fence'::regclass and t.tgname='bt_v3_ingress_arm'
      and t.tgtype=21 and t.tgenabled='A' and t.tgqual is null and t.tgattr=''::int2vector
      and not t.tgdeferrable and t.tgfoid='private.plan_v3_ingress_arm()'::regprocedure
  ) and not exists (
    select from (
      select rel,'bt_v3_sheet_scope' as name,29 as kind,
        'private.plan_v3_sheet_scope()'::regprocedure as proc,false as deferred
        from unnest(private.plan_v3_sheet_relations()) as required(rel)
      union all values
        ('public.reserve_outbox_operations'::regclass,'bt_v3_retain_changes',21,
          'private.plan_v3_retention_guard()'::regprocedure,false),
        ('public.reserve_outbox_operations'::regclass,'bt_v3_retain_delete',11,
          'private.plan_v3_retention_guard()'::regprocedure,false),
        ('public.reserve_outbox_operations'::regclass,'bt_v3_retain_truncate',34,
          'private.plan_v3_retention_guard()'::regprocedure,false),
        ('private.plan_transport_groups'::regclass,'bt_v3_retain_changes',29,
          'private.plan_v3_retention_guard()'::regprocedure,false),
        ('private.plan_transport_groups'::regclass,'bt_v3_retain_truncate',34,
          'private.plan_v3_retention_guard()'::regprocedure,false),
        ('public.tenant_media_links'::regclass,'bt_v3_keep_sheet_link',11,
          'private.plan_v3_keep_sheet_link()'::regprocedure,false),
        ('private.plan_v3_creations'::regclass,'bt_v3_creation_commit',5,
          'private.plan_v3_created()'::regprocedure,true),
        ('private.plan_v3_receipts'::regclass,'bt_v3_d1_receipt',23,
          'private.plan_v3_d1_receipt()'::regprocedure,false)
    ) expected where not exists (
      select from pg_catalog.pg_trigger t
      where t.tgrelid=expected.rel and t.tgname=expected.name and t.tgtype=expected.kind
        and t.tgenabled='A' and t.tgqual is null and t.tgattr=''::int2vector
        and t.tgfoid=expected.proc and t.tgdeferrable=expected.deferred and t.tginitdeferred=expected.deferred
    )
  );
end $$;
