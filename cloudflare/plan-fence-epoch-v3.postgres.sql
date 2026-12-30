-- Install atomically, before enrollment. This does not confer any
-- authority or open a database login. Each transition advances the revision
-- in the same transaction, including revoke + restore with identical values.
set local lock_timeout='400ms';
do $$ begin
  perform from private.plan_v3_fence where singleton and org is null and drain_org is null for update nowait;
  if not found then raise exception 'PLAN_FENCE_BUSY'; end if;
  perform from private.plan_v3_authority where singleton and org is null and d1_baseline is null for update nowait;
  if not found then raise exception 'PLAN_FENCE_BUSY'; end if;
end $$;

create table private.plan_fence_epoch_v3 (
  singleton boolean primary key default true check(singleton),
  installation uuid not null default gen_random_uuid(),
  revision bigint not null default 1 check(revision>0)
);
alter table private.plan_fence_epoch_v3 enable row level security;
revoke all on private.plan_fence_epoch_v3 from public,anon,authenticated,service_role;
insert into private.plan_fence_epoch_v3 default values;

create function private.plan_fence_transition_v3() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_relid not in ('private.plan_v3_fence'::regclass,'private.plan_v3_authority'::regclass)
    or tg_level<>'STATEMENT' or tg_when<>'AFTER' then raise exception 'PLAN_FENCE_TRIGGER'; end if;
  update private.plan_fence_epoch_v3 set revision=revision+1 where singleton;
  if not found then raise exception 'PLAN_FENCE_MISSING'; end if;
  return null;
end $$;
revoke all on function private.plan_fence_transition_v3() from public,anon,authenticated,service_role;

create trigger bt_v3_fence_transition after insert or update or delete or truncate on private.plan_v3_fence
  for each statement execute function private.plan_fence_transition_v3();
create trigger bt_v3_fence_transition after insert or update or delete or truncate on private.plan_v3_authority
  for each statement execute function private.plan_fence_transition_v3();
alter table private.plan_v3_fence enable always trigger bt_v3_fence_transition;
alter table private.plan_v3_authority enable always trigger bt_v3_fence_transition;

-- A version witness only. An isolated read cannot authorize a command.
-- Both calls acquire the actual shared locks before reading the revision.
-- The two D1 checks and both independent inspections must be read-only and
-- bracketed by matching fresh witnesses. DDL exclusion remains mandatory.
create function public.server_plan_fence_probe_v3(p_org uuid,p_site text,p_baseline uuid,p_challenge text)
returns jsonb language plpgsql volatile security definer set search_path=''
  set lock_timeout='300ms' as $$
declare witness text;
begin
  if pg_is_in_recovery() or current_setting('transaction_isolation')<>'read committed'
     or current_setting('transaction_read_only')<>'off' or current_setting('session_replication_role')<>'origin'
     or p_org is null or p_baseline is null or p_site is null or p_site='*' or length(p_site) not between 1 and 255
     or p_challenge is null or p_challenge !~ '^[0-9a-f]{32}$'
  then raise exception 'PLAN_FENCE_DENIED' using errcode='42501'; end if;
  -- Match the operator lock order. Re-read all predicates under both locks.
  perform from private.plan_v3_fence where singleton and org=p_org and site=p_site for share;
  if not found then raise exception 'PLAN_FENCE_DENIED' using errcode='42501'; end if;
  perform from private.plan_v3_authority where singleton and org=p_org and site=p_site and d1_baseline=p_baseline for share;
  if not found or private.plan_v3_d1_locked(p_org,p_site,p_baseline) is not true
     or (select count(*) from pg_catalog.pg_trigger t
       where t.tgrelid in ('private.plan_v3_fence'::regclass,'private.plan_v3_authority'::regclass)
         and t.tgname='bt_v3_fence_transition' and t.tgtype=60 and t.tgenabled='A'
         and t.tgqual is null and t.tgattr=''::int2vector and t.tgnargs=0 and not t.tgdeferrable
         and t.tgfoid='private.plan_fence_transition_v3()'::regprocedure)<>2
  then raise exception 'PLAN_FENCE_DENIED' using errcode='42501'; end if;
  select installation::text||'/'||revision::text into strict witness
    from private.plan_fence_epoch_v3 where singleton for share;
  return jsonb_build_object('challenge',p_challenge,'epoch',witness,
    'observed',floor(extract(epoch from clock_timestamp())*1000)::bigint);
end $$;
revoke all on function public.server_plan_fence_probe_v3(uuid,text,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.server_plan_fence_probe_v3(uuid,text,uuid,text) to service_role;
