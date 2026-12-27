-- Apply atomically after plan_v3_authority. Private operation tombstones
-- deliberately outlive a soft delete, plan revision or cleanup. No payloads.
create table private.plan_v3_creations (
  operation text primary key check (length(operation) between 1 and 255 and btrim(operation)=operation),
  actor uuid not null,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  org uuid not null, site text not null, reserve_id text not null unique, plan text not null,
  nonce text not null unique references private.plan_v3_receipts(nonce)
);
alter table private.plan_v3_creations enable row level security;
revoke all on private.plan_v3_creations from public,anon,authenticated,service_role;

-- A caller that loses the INSERT or skips its savepoint rollback may not
-- accidentally commit a successful operation record. Verify final scope
-- and the exact receipt in the same transaction, after the RLS insert.
create function private.plan_v3_created() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if not exists (
    select from private.plan_v3_receipts r join public.reserves b
      on b.organization_id=r.org and b.chantier_id=r.site
    where r.nonce=new.nonce and r.tx=pg_current_xact_id() and r.intent='reserve'
      and r.org=new.org and r.site=new.site and b.id=new.reserve_id and b.plan_id=new.plan
  ) then
    raise exception 'PLAN_V3_CREATE_INCOMPLETE' using errcode='23514';
  end if;
  return null;
end $$;
revoke all on function private.plan_v3_created() from public,anon,authenticated,service_role;
create constraint trigger bt_v3_creation_commit after insert on private.plan_v3_creations
  deferrable initially deferred for each row execute function private.plan_v3_created();
alter table private.plan_v3_creations enable always trigger bt_v3_creation_commit;

-- Trusted ingress only. The caller verifies the exact live actor/session,
-- a freshly invalidated D1 mutation claim, and the canonical request hash.
-- The actual INSERT still executes as authenticated with RLS and canCreate.
create function private.plan_v3_admit_create(p_org uuid,p_site text,p_id text,p_plan text,
  p_nonce text,p_actor uuid,p_operation text,p_hash text) returns text
language plpgsql security definer set search_path='' as $$
declare prior private.plan_v3_creations%rowtype;
begin
  if private.plan_v3_authority_locked(p_org,p_site) is not true or not exists (
    select from pg_catalog.pg_trigger t
    where t.tgrelid='private.plan_v3_creations'::regclass and t.tgname='bt_v3_creation_commit'
      and t.tgenabled='A' and t.tgtype=5 and t.tgdeferrable and t.tginitdeferred
      and t.tgqual is null and t.tgfoid='private.plan_v3_created()'::regprocedure
  ) then
    raise exception 'PLAN_V3_FENCED' using errcode='55000';
  end if;
  if p_actor is null or p_nonce is null or p_nonce !~ '^[0-9a-f]{32}$'
     or p_hash is null or p_hash !~ '^[0-9a-f]{64}$'
     or exists(select from unnest(array[p_id,p_plan,p_operation]) as k(v)
               where v is null or length(v) not between 1 and 255 or btrim(v)<>v)
  then raise exception 'PLAN_V3_CREATE_INVALID' using errcode='22023'; end if;

  -- Same operation with a changed ID and same ID with different operations
  -- are two independent races. Use one fixed order and distinct hash seeds.
  perform pg_advisory_xact_lock(hashtextextended(p_operation,1));
  perform pg_advisory_xact_lock(hashtextextended(p_id,0));
  select * into prior from private.plan_v3_creations where operation=p_operation;
  if found then
    if (prior.actor,prior.request_hash,prior.org,prior.site,prior.reserve_id,prior.plan)
       is distinct from (p_actor,p_hash,p_org,p_site,p_id,p_plan)
    then return 'duplicate_operation_mismatch'; end if;
    -- A replay is an acknowledgement only. Do not issue a write permit.
    if exists(select from private.plan_v3_receipts r where r.nonce=prior.nonce
              and r.tx=pg_current_xact_id_if_assigned()) then return 'conflict'; end if;
    return 'replay';
  end if;
  if exists(select from public.reserves where id=p_id)
     or exists(select from private.plan_v3_creations where reserve_id=p_id)
  then return 'conflict'; end if;

  perform 1 from public.chantiers c join public.site_plans p
    on p.organization_id=c.organization_id and p.chantier_id=c.id
    where c.organization_id=p_org and c.id=p_site and p.id=p_plan
      and c.deleted_at is null and p.deleted_at is null and p.file_deleted_at is null
    for share of c,p;
  if not found then return 'conflict'; end if;

  insert into private.plan_v3_receipts(nonce,org,site,intent) values(p_nonce,p_org,p_site,'reserve');
  insert into private.plan_v3_creations(operation,actor,request_hash,org,site,reserve_id,plan,nonce)
    values(p_operation,p_actor,p_hash,p_org,p_site,p_id,p_plan,p_nonce);
  return p_nonce;
end $$;
revoke all on function private.plan_v3_admit_create(uuid,text,text,text,text,uuid,text,text)
  from public,anon,authenticated,service_role;
