-- Install atomically after plan_v3_ingress on an idle primary. There are no
-- default pins. This RPC cannot activate a pilot, dispatch work or lift a hold.
set local lock_timeout='400ms';
do $$ begin
  perform from private.plan_v3_fence where singleton and org is null and drain_org is null for update nowait;
  if not found then raise exception 'PLAN_ROUTE_BUSY'; end if;
  perform from private.plan_v3_authority where singleton and org is null and d1_baseline is null for update nowait;
  if not found then raise exception 'PLAN_ROUTE_BUSY'; end if;
end $$;

create table private.plan_route_holds_v3 (
  adapter uuid primary key,
  resource text not null check(resource in ('legacy-routes','live-readers-only')),
  org uuid not null, site text not null check(length(site) between 1 and 255 and btrim(site)=site
    and site<>'*' and site !~ '[[:cntrl:]]'),
  baseline uuid not null,
  installation uuid unique, epoch uuid unique, started_at timestamptz, released_at timestamptz,
  unique(baseline,resource),
  check((installation is null and epoch is null and started_at is null) or
    (installation is not null and epoch is not null and epoch<>installation and started_at is not null))
);
create unique index plan_route_single_v3 on private.plan_route_holds_v3(resource) where released_at is null;
alter table private.plan_route_holds_v3 enable row level security;
revoke all on private.plan_route_holds_v3 from public,anon,authenticated,service_role;

-- Once armed, the content guard rejects every legacy SQL route at the
-- mutation itself, including writes from old apps and cached deployments.
-- Serialize even the operator's rollback with enrollment and live probes.
create function private.plan_route_guard_v3() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and (new.singleton,new.org,new.site,new.d1_baseline)
    is not distinct from (old.singleton,old.org,old.site,old.d1_baseline) then return null; end if;
  if (tg_op='TRUNCATE' or old.d1_baseline is not null)
    and (current_setting('transaction_isolation')<>'read committed' or exists(
      select from private.plan_route_holds_v3 where released_at is null and epoch is not null))
  then raise exception 'PLAN_ROUTE_HELD' using errcode='55000'; end if;
  return null;
end $$;
revoke all on function private.plan_route_guard_v3() from public,anon,authenticated,service_role;
create trigger bt_route_rows after update or delete on private.plan_v3_authority
  for each row execute function private.plan_route_guard_v3();
create trigger bt_route_truncate before truncate on private.plan_v3_authority
  for each statement execute function private.plan_route_guard_v3();
alter table private.plan_v3_authority enable always trigger bt_route_rows;
alter table private.plan_v3_authority enable always trigger bt_route_truncate;

-- On recovery all installed resources must be retired AND the D1 owner
-- disarmed in this same transaction. An unused pin can be cancelled offline.
create function private.plan_route_recovered_v3() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.released_at is not null and new.epoch is not null and not exists(
      select from private.plan_v3_authority where singleton and d1_baseline is null)
    then raise exception 'PLAN_ROUTE_STILL_ACTIVE' using errcode='55000'; end if;
  return null;
end $$;
revoke all on function private.plan_route_recovered_v3() from public,anon,authenticated,service_role;
create constraint trigger bt_route_recovery after update on private.plan_route_holds_v3
  deferrable initially deferred for each row execute function private.plan_route_recovered_v3();
alter table private.plan_route_holds_v3 enable always trigger bt_route_recovery;

create function private.release_plan_route_hold_v3(p_adapter uuid,p_baseline uuid,p_epoch uuid) returns void
language plpgsql security invoker set search_path='' as $$
begin
  if pg_is_in_recovery() or current_setting('transaction_isolation')<>'read committed'
    then raise exception 'PLAN_ROUTE_RELEASE' using errcode='55000'; end if;
  perform from private.plan_v3_fence where singleton for share nowait;
  if not found then raise exception 'PLAN_ROUTE_RELEASE' using errcode='55000'; end if;
  perform from private.plan_v3_authority where singleton and
    (d1_baseline=p_baseline or (p_epoch is null and d1_baseline is null)) for update nowait;
  if not found then raise exception 'PLAN_ROUTE_RELEASE' using errcode='55000'; end if;
  update private.plan_route_holds_v3 set released_at=clock_timestamp()
    where adapter=p_adapter and baseline=p_baseline and epoch is not distinct from p_epoch and released_at is null;
  if not found then raise exception 'PLAN_ROUTE_RELEASE' using errcode='55000'; end if;
end $$;
revoke all on function private.release_plan_route_hold_v3(uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- This is only the SQL writer veto and an epoch for each route. It is
-- never evidence of deployed readers, API signing or sealed DDL by itself.
create function public.server_plan_route_hold_v3(p_org uuid,p_site text,p_resource text,p_adapter uuid,
    p_baseline uuid,p_installation uuid,p_epoch uuid,p_challenge text,p_time bigint)
returns jsonb language plpgsql volatile security definer set search_path='' set lock_timeout='250ms' as $$
declare h private.plan_route_holds_v3%rowtype;
begin
  if pg_is_in_recovery() or current_setting('transaction_isolation')<>'read committed'
     or current_setting('transaction_read_only')<>'off' or current_setting('session_replication_role')<>'origin'
     or p_installation is null or p_installation='00000000-0000-0000-0000-000000000000'
     or p_time is null or abs(extract(epoch from clock_timestamp())*1000-p_time)>10000
     or p_challenge is null or p_challenge !~ '^[a-f0-9]{32}$'
  then raise exception 'PLAN_ROUTE_CLOSED' using errcode='55000'; end if;
  perform from private.plan_v3_fence where singleton and (org,site)=(p_org,p_site)
    and (drain_org,drain_site)=(p_org,p_site) for share nowait;
  if not found then raise exception 'PLAN_ROUTE_CLOSED' using errcode='55000'; end if;
  if p_epoch is null then
    perform from private.plan_v3_authority where singleton and (org,site,d1_baseline)=(p_org,p_site,p_baseline)
      for update nowait;
  else
    perform from private.plan_v3_authority where singleton and (org,site,d1_baseline)=(p_org,p_site,p_baseline)
      for share nowait;
  end if;
  if not found then raise exception 'PLAN_ROUTE_CLOSED' using errcode='55000'; end if;
  select * into h from private.plan_route_holds_v3 where adapter=p_adapter and resource=p_resource
    and (org,site,baseline)=(p_org,p_site,p_baseline) and released_at is null;
  if not found or exists(
      select from (values
        ('private.plan_v3_authority'::regclass,'bt_route_rows',25,'private.plan_route_guard_v3()'::regprocedure,false),
        ('private.plan_v3_authority'::regclass,'bt_route_truncate',34,'private.plan_route_guard_v3()'::regprocedure,false),
        ('private.plan_route_holds_v3'::regclass,'bt_route_recovery',17,'private.plan_route_recovered_v3()'::regprocedure,true)
      ) x(rel,name,kind,fn,deferred) where not exists(
        select from pg_trigger t where t.tgrelid=x.rel and t.tgname=x.name and t.tgtype=x.kind
          and t.tgenabled='A' and t.tgqual is null and t.tgattr=''::int2vector and t.tgnargs=0
          and t.tgfoid=x.fn and t.tgdeferrable=x.deferred and t.tginitdeferred=x.deferred))
    or exists(
      select from (values
        ('private.plan_v3_d1_locked(uuid,text,uuid)'::regprocedure,'527cb1bb4de21b08452adfd1c8dfc46145977cf84774107dc4ec03a72a773dad'),
        ('private.plan_v3_guard()'::regprocedure,'4d87b8023e8b53391f7480d31d989a97889ab04dcefe5b43ecd5755e2c86bab7'),
        ('private.plan_v3_locked(uuid,text)'::regprocedure,'8e5f4999c330e30377cf1ab1bc12058eedd8116b2e1f028e5f97031bfc87a294'),
        ('private.plan_v3_authority_guard()'::regprocedure,'b633a133cc3f940a37b76942c42070eaaad56c5e9653379c0729cdc52c1ce010'),
        ('private.plan_v3_authority_locked(uuid,text)'::regprocedure,'02d47e8835322461124bef9ce609544cbfb9418279503146e6743162b4022478'),
        ('private.plan_v3_d1_receipt()'::regprocedure,'db55882f43002efb73bb3630d615d96988fc912f5ef9dfb85a87933c2c90ae7f'),
        ('private.plan_v3_sheet_scope()'::regprocedure,'f11cd77cdc1b932d783e9c5d2b53438852e89eee2832be62414adbf5aa514736'),
        ('private.plan_v3_ingress_clear(uuid,text)'::regprocedure,'fb88481bbf0ec6569b5b14a607a8d03484167ae5b572a0f6feb575c5e202cfd3')
      ) x(fn,digest) where not exists (
        select from pg_proc p where p.oid=x.fn and p.prosecdef and p.provolatile='v'
          and p.proconfig=array['search_path=""'] and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=x.digest))
    or private.plan_v3_d1_locked(p_org,p_site,p_baseline) is not true
  then raise exception 'PLAN_ROUTE_CLOSED' using errcode='55000'; end if;
  if p_epoch is null and h.installation is null then
    update private.plan_route_holds_v3 set installation=p_installation,epoch=gen_random_uuid(),started_at=clock_timestamp()
      where adapter=p_adapter and installation is null and released_at is null returning * into strict h;
  end if;
  if h.installation is distinct from p_installation or h.epoch is null
     or (p_epoch is not null and h.epoch<>p_epoch)
     or abs(extract(epoch from clock_timestamp())*1000-p_time)>10000
  then raise exception 'PLAN_ROUTE_CLOSED' using errcode='55000'; end if;
  return jsonb_build_object('challenge',p_challenge,'installation',p_installation,'epoch',h.epoch,'resource',p_resource);
end $$;
revoke all on function public.server_plan_route_hold_v3(uuid,text,text,uuid,uuid,uuid,uuid,text,bigint)
  from public,anon,authenticated,service_role;
grant execute on function public.server_plan_route_hold_v3(uuid,text,text,uuid,uuid,uuid,uuid,text,bigint)
  to service_role;
