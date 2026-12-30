-- Optional private R2 or KV derivatives. No cron, requests, conversions or budget
-- are enabled by this migration. Keep the v1 source payload for rollback.
alter table private.plan_preparation
  add column r2_manifest jsonb,
  add column r2_attempts int not null default 0,
  add column r2_retry_at timestamptz not null default now();
create unique index plan_transport_published on private.plan_preparation ((r2_manifest->>'id'))
  where r2_manifest is not null;

create table private.plan_transport_budget (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  manual boolean not null default true,
  scope_org uuid,
  scope_site text,
  check (not enabled or (scope_org is not null and nullif(scope_site,'') is not null)),
  store text not null default 'r2' check (store in ('kv','r2')),
  remaining int not null default 0 check (remaining between 0 and 1000)
);
insert into private.plan_transport_budget(singleton) values(true);
create table private.plan_transport_groups (
  id uuid primary key,
  org uuid not null,
  site text not null,
  store text not null check (store in ('kv','r2')),
  ticket uuid unique,
  lease uuid unique,
  retry_at timestamptz not null,
  deadline timestamptz
);
alter table private.plan_transport_budget enable row level security;
alter table private.plan_transport_groups enable row level security;
revoke all on private.plan_transport_budget,private.plan_transport_groups from public,anon,authenticated,service_role;

-- A replacement or requeue also cancels an outstanding transport lease.
-- A removed manifest makes its old group eligible for cleanup automatically.
create function private.invalidate_plan_transport() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  new.r2_manifest:=null;
  new.r2_attempts:=0;
  new.r2_retry_at:=now();
  if old.payload is not null then
    new.deadline:=null;
    new.lease:=null;
    new.ticket:=null;
  end if;
  return new;
end $$;
revoke all on function private.invalidate_plan_transport() from public,anon,authenticated,service_role;
create trigger invalidate_plan_transport
before update of payload,etag,source,version,asset,org,site,plan on private.plan_preparation
for each row execute function private.invalidate_plan_transport();

-- Both modes use the same bounded queue. With manual=true, only a direct
-- postgres call can obtain a single ticket. No endpoint or credential is
-- accepted or persisted. An active V2 lease blocks a second manual dispatch.
create function private.next_plan_transport_ticket(p_manual boolean)
returns uuid language plpgsql security invoker set search_path='' as $$
declare budget private.plan_transport_budget; t uuid;
begin
  if p_manual and current_user<>'postgres' then raise insufficient_privilege; end if;
  if not pg_try_advisory_xact_lock(340317409) then return null; end if;
  select * into budget from private.plan_transport_budget
    where singleton and enabled and manual=p_manual for update;
  if not found then return null; end if;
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

-- The existing timer is the only dispatcher. New imports and backfill share
-- a path once v1 is complete. Manual mode never produces v2 HTTP requests.
alter function private.dispatch_plan_preparation(int) rename to dispatch_plan_preparation_v1;
create function private.dispatch_plan_preparation(p_capacity int default 2)
returns int language plpgsql security invoker set search_path='' as $$
declare sent int; room int; t uuid;
begin
  if not pg_try_advisory_xact_lock(340317409) then return 0; end if;
  sent:=private.dispatch_plan_preparation_v1(p_capacity);
  if not exists(select 1 from private.plan_transport_budget where singleton and enabled and not manual) then
    return sent;
  end if;
  select least(greatest(coalesce(p_capacity,0),0),3)-
    (select count(*) from private.plan_preparation where deadline>now())-
    (select count(*) from private.plan_transport_groups where deadline>now()) into room;
  while room>0 loop
    t:=private.next_plan_transport_ticket(false);
    exit when t is null;
    perform net.http_post(url:='https://buildtrack-mobile.vercel.app/api/cron/plan-prepare',
      body:=jsonb_build_object('ticket',t),timeout_milliseconds:=110000);
    room:=room-1;
    sent:=sent+1;
  end loop;
  return sent;
end $$;
revoke all on function private.dispatch_plan_preparation(int) from public,anon,authenticated,service_role;

-- The existing v1 claim only consumes tickets for null payloads. A transport
-- ticket cannot read any other row or be used twice. No path is sent in HTTP.
create function public.server_claim_plan_transport(p_ticket uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare job private.plan_preparation; removal private.plan_transport_groups; current_status text; budget private.plan_transport_budget;
begin
  select * into budget from private.plan_transport_budget where singleton and enabled;
  if not found then return null; end if;
  update private.plan_transport_groups g set ticket=null,lease=gen_random_uuid(),
      deadline=clock_timestamp()+interval '140 seconds'
    where (g.org,g.site)=(budget.scope_org,budget.scope_site) and g.ticket=p_ticket and g.deadline>clock_timestamp() and not exists(
      select 1 from private.plan_preparation j where j.r2_manifest is not null and j.r2_manifest->>'id'=g.id::text)
    returning g.* into removal;
  if found then return jsonb_build_object('lease',removal.lease,'remove',removal.id,'store',removal.store); end if;

  update private.plan_preparation j set ticket=null,lease=gen_random_uuid(),
      deadline=clock_timestamp()+interval '140 seconds'
    where (j.org,j.site)=(budget.scope_org,budget.scope_site) and j.ticket=p_ticket and j.deadline>clock_timestamp() and j.payload is not null and j.version=1
      and j.etag is not null and j.r2_manifest is null and exists(
        select 1 from private.plan_preparation_sources s
        where (j.org,j.site,j.plan,j.asset,j.source)=(s.org,s.site,s.plan,s.asset,s.source))
    returning j.* into job;
  if not found then return null; end if;
  select m.status into current_status from public.tenant_media_objects m
    where m.id=job.asset and m.organization_id=job.org and m.deleted_at is null and m.status in ('ready','legacy');
  if not found then return null; end if;
  -- Track even an interrupted PUT. Never roll back by deleting directly on
  -- an HTTP error, since publication may have committed after the timeout.
  insert into private.plan_transport_groups(id,org,site,store,retry_at) values(job.lease,job.org,job.site,budget.store,now()+interval '15 minutes');
  return jsonb_build_object('lease',job.lease,'store',budget.store,'org',job.org,'site',job.site,'plan',job.plan,'asset',job.asset,
    'status',current_status,'etag',job.etag,'source',job.source,'payload',job.payload);
end $$;
revoke all on function public.server_claim_plan_transport(uuid) from public,anon,authenticated;
grant execute on function public.server_claim_plan_transport(uuid) to service_role;

create function public.server_finish_plan_transport(p_lease uuid,p_manifest jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  if p_manifest is null then
    delete from private.plan_transport_groups g where g.lease=p_lease and g.deadline>clock_timestamp()
      and not exists(select 1 from private.plan_preparation j where j.r2_manifest is not null and j.r2_manifest->>'id'=g.id::text);
    return found;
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
  return found;
end $$;
revoke all on function public.server_finish_plan_transport(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.server_finish_plan_transport(uuid,jsonb) to service_role;
