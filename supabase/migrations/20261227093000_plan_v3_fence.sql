-- A single opt-in site. The row exists even in legacy mode. Its lock
-- drains in-flight writes at cutover and makes stale RR snapshots fail.
-- Apply atomically. No implicit activation, expiration or role bypass.
create table private.plan_v3_fence (
  singleton boolean primary key default true check (singleton),
  org uuid, site text,
  check ((org is null and site is null) or
    (org is not null and site is not null and length(site) between 1 and 255 and btrim(site)=site))
);
insert into private.plan_v3_fence default values;
create table private.plan_v3_receipts (
  nonce text primary key check (nonce ~ '^[0-9a-f]{32}$'),
  org uuid not null, site text not null,
  tx xid8 not null unique default pg_current_xact_id()
);
alter table private.plan_v3_fence enable row level security;
alter table private.plan_v3_receipts enable row level security;
revoke all on private.plan_v3_fence, private.plan_v3_receipts from public, anon, authenticated, service_role;

-- Only the isolated writer's database connection can enroll the current
-- transaction. Never accept a session flag, client nonce or user role as
-- proof. Store the nonce in the same commit as the authorized change.
create function private.plan_v3_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  target private.plan_v3_fence%rowtype;
  prev_org uuid; next_org uuid;
  prev_site text; next_site text;
  prev_plan text; next_plan text;
begin
  select * into strict target from private.plan_v3_fence where singleton for share;
  if target.org is null then return null; end if;
  if tg_op='TRUNCATE' then
    raise exception 'PLAN_V3_FENCED' using errcode='55000';
  end if;
  -- AFTER sees the final values, including changes by BEFORE triggers.
  -- Resolve both sides even for inconsistent historical rows.
  if tg_table_name='chantiers' then
    if tg_op<>'INSERT' then prev_org:=old.organization_id; prev_site:=old.id; end if;
    if tg_op<>'DELETE' then next_org:=new.organization_id; next_site:=new.id; end if;
  elsif tg_table_name='plan_preparation' then
    if tg_op<>'INSERT' then prev_org:=old.org; prev_site:=old.site; prev_plan:=old.plan; end if;
    if tg_op<>'DELETE' then next_org:=new.org; next_site:=new.site; next_plan:=new.plan; end if;
  elsif tg_table_name='site_plan_progress' then
    if tg_op<>'INSERT' then prev_org:=old.organization_id; prev_plan:=old.plan_id; end if;
    if tg_op<>'DELETE' then next_org:=new.organization_id; next_plan:=new.plan_id; end if;
  else
    if tg_op<>'INSERT' then
      prev_org:=old.organization_id; prev_site:=old.chantier_id;
      if tg_table_name in ('reserves','plan_reviews','plan_room_references') then prev_plan:=old.plan_id; end if;
    end if;
    if tg_op<>'DELETE' then
      next_org:=new.organization_id; next_site:=new.chantier_id;
      if tg_table_name in ('reserves','plan_reviews','plan_room_references') then next_plan:=new.plan_id; end if;
    end if;
  end if;
  if ((prev_org=target.org or prev_org is null) and prev_site=target.site)
    or ((next_org=target.org or next_org is null) and next_site=target.site)
    or exists (
      select 1 from public.site_plans p
      where p.organization_id=target.org and p.chantier_id=target.site
        and ((p.id=prev_plan and (prev_org=target.org or prev_org is null)) or (p.id=next_plan and (next_org=target.org or next_org is null)))
    ) then
    if not exists (
      select 1 from private.plan_v3_receipts
      where tx=pg_current_xact_id() and org=target.org and site=target.site
    ) then
      raise exception 'PLAN_V3_FENCED' using errcode='55000';
    end if;
  end if;
  return null;
end $$;
revoke all on function private.plan_v3_guard() from public,anon,authenticated,service_role;

do $$
declare rel regclass;
begin
  foreach rel in array array['public.reserves'::regclass,'public.site_plans'::regclass,
    'public.chantiers'::regclass,'public.site_plan_progress'::regclass,
    'public.inspection_projects'::regclass,'private.plan_reviews'::regclass,
    'private.plan_room_references'::regclass,'private.plan_preparation'::regclass]
  loop
    execute format('create trigger bt_v3_rows after insert or update or delete on %s for each row execute function private.plan_v3_guard()',rel);
    execute format('create trigger bt_v3_truncate before truncate on %s for each statement execute function private.plan_v3_guard()',rel);
    execute format('alter table %s enable always trigger bt_v3_rows',rel);
    execute format('alter table %s enable always trigger bt_v3_truncate',rel);
  end loop;
end $$;

-- These two fixed private functions are the writer's only extra capabilities.
-- No online role is authorized by this migration. Check the actual trigger
-- masks as well as the site. Hold the registry lock until the edit commits.
create function private.plan_v3_locked(p_org uuid, p_site text) returns boolean
language sql volatile security definer set search_path='' as $$
with required(rel) as (values
  ('public.reserves'::regclass),('public.site_plans'::regclass),
  ('public.chantiers'::regclass),('public.site_plan_progress'::regclass),
  ('public.inspection_projects'::regclass),('private.plan_reviews'::regclass),
  ('private.plan_room_references'::regclass),('private.plan_preparation'::regclass)
)
select true from private.plan_v3_fence f
where f.singleton and f.org=$1 and f.site=$2
  and not exists (
    select from required r cross join
      (values ('bt_v3_rows',29),('bt_v3_truncate',34)) as expected(name,kind)
    where not exists (
      select from pg_catalog.pg_trigger t
      where t.tgrelid=r.rel and t.tgname=expected.name and t.tgtype=expected.kind
        and t.tgenabled='A' and t.tgqual is null and t.tgattr=''::int2vector
        and t.tgfoid='private.plan_v3_guard()'::regprocedure
    )
  )
for share of f;
$$;
revoke all on function private.plan_v3_locked(uuid,text) from public,anon,authenticated,service_role;

create function private.plan_v3_admit(p_org uuid, p_site text, p_id text, p_nonce text) returns text
language plpgsql security definer set search_path='' as $$
begin
  if private.plan_v3_locked(p_org,p_site) is not true then
    raise exception 'PLAN_V3_FENCED' using errcode='55000';
  end if;
  perform 1 from public.reserves where organization_id=p_org and chantier_id=p_site and id=p_id for update;
  if not found then return null; end if;
  insert into private.plan_v3_receipts(nonce,org,site) values(p_nonce,p_org,p_site);
  return p_nonce;
end $$;
revoke all on function private.plan_v3_admit(uuid,text,text,text) from public,anon,authenticated,service_role;
