-- Apply atomically after plan_v3_sheet, with deployments and writers drained.
-- No activation, application privileges or network changes. A NULL baseline
-- keeps the existing PostgreSQL path. The authority singleton is the common
-- serialization point for service receipts, operator imports and cutovers.
alter table private.plan_v3_authority
  add column d1_baseline uuid,
  add constraint plan_v3_d1_scope check (d1_baseline is null or
    (org is not null and site is not null and d1_baseline <> '00000000-0000-0000-0000-000000000000'));

-- Even the original admission procedure (which predates the authority
-- table) must hold the shared lock until the entire SQL transaction ends.
-- A stale REPEATABLE READ transaction cannot admit itself after a switch.
create function private.plan_v3_d1_receipt() returns trigger
language plpgsql security definer set search_path='' as $$
declare baseline uuid;
begin
  if new.intent in ('reserve','sheet') then
    select d1_baseline into strict baseline from private.plan_v3_authority where singleton for share;
    if baseline is not null then
      raise exception 'PLAN_V3_D1_READ_ONLY' using errcode='55000';
    end if;
  end if;
  return new;
end $$;
revoke all on function private.plan_v3_d1_receipt() from public,anon,authenticated,service_role;
create trigger bt_v3_d1_receipt before insert or update on private.plan_v3_receipts
  for each row execute function private.plan_v3_d1_receipt();
alter table private.plan_v3_receipts enable always trigger bt_v3_d1_receipt;

-- Preserve both OLD and NEW scope checks and the legacy path. Check intent
-- independently on the final business row. A switch, account operation or
-- membership-triggered cascade can never authorize a content mutation.
create or replace function private.plan_v3_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  target private.plan_v3_fence%rowtype;
  baseline uuid;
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
    select d1_baseline into strict baseline from private.plan_v3_authority where singleton for share;
    if baseline is not null or not exists (
      select 1 from private.plan_v3_receipts
      where tx=pg_current_xact_id() and org=target.org and site=target.site
        and intent=case when tg_table_name in ('site_plans','site_plan_progress') then 'sheet' else 'reserve' end
    ) then
      raise exception 'PLAN_V3_FENCED' using errcode='55000';
    end if;
  end if;
  return null;
end $$;
revoke all on function private.plan_v3_guard() from public,anon,authenticated,service_role;

-- While D1 owns the site, only account and profile changes retain their
-- existing administrative path. Keep media, companies and policy frozen.
create or replace function private.plan_v3_authority_guard() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  target private.plan_v3_authority%rowtype;
  before_org uuid; after_org uuid; before_user uuid; after_user uuid;
  scope_hit boolean := false;
  media boolean := false;
begin
  -- Always take the shared lock, even while disabled. Enabling waits for
  -- previous changes. A stale REPEATABLE READ transaction cannot skip it.
  select * into strict target from private.plan_v3_authority where singleton for share;
  if target.org is null then return null; end if;
  if tg_op='TRUNCATE' or tg_table_name='plan_v3_fence' then
    raise exception 'PLAN_V3_AUTHORITY_FENCED' using errcode='55000';
  end if;

  if tg_table_name='runtime_security_flags' then
    scope_hit := (tg_op<>'INSERT' and old.flag='private_media_storage')
              or (tg_op<>'DELETE' and new.flag='private_media_storage');
  elsif tg_table_name='platform_admins' then
    if tg_op<>'INSERT' then before_user:=old.user_id; end if;
    if tg_op<>'DELETE' then after_user:=new.user_id; end if;
  else
    if tg_op<>'INSERT' then before_org:=old.organization_id; end if;
    if tg_op<>'DELETE' then after_org:=new.organization_id; end if;
    if tg_table_name='organization_memberships' then
      -- A higher-priority active membership in ANOTHER organization can
      -- replace the principal chosen by auth_user_org and server_get_media_candidates.
      if tg_op<>'INSERT' then before_user:=old.user_id; end if;
      if tg_op<>'DELETE' then after_user:=new.user_id; end if;
    elsif tg_table_name='profiles' then
      if tg_op='UPDATE' and
        (old.id,old.organization_id,old.role,old.role_label,old.company_id,old.permissions_override,old.email)
        is not distinct from
        (new.id,new.organization_id,new.role,new.role_label,new.company_id,new.permissions_override,new.email)
      then return null; end if;
      if tg_op<>'INSERT' then before_user:=old.id; end if;
      if tg_op<>'DELETE' then after_user:=new.id; end if;
    elsif tg_table_name='companies' then
      if tg_op='UPDATE' and (old.id,old.organization_id,old.name)
        is not distinct from (new.id,new.organization_id,new.name) then return null; end if;
    elsif tg_table_name in ('tenant_media_links','tenant_media_objects') then
      -- The actual candidate RPC matches both legacy URLs and object keys
      -- before filtering links, including pending media. A new matching
      -- object may not have a link yet. Protect both sides of tenant moves.
      media:=true;
    end if;
    scope_hit:=before_org=target.org or after_org=target.org;
  end if;

  if scope_hit is not true and (before_user is not null or after_user is not null) then
    select exists(select from public.organization_memberships m
      where m.organization_id=target.org and m.user_id in (before_user,after_user)) into scope_hit;
  end if;
  if scope_hit is true and not exists (
    select from private.plan_v3_receipts r where r.tx=pg_current_xact_id()
      and r.org=target.org and r.site=target.site
      and ((target.d1_baseline is null and (r.intent='authority' or (media and r.intent='reserve')))
        or (r.intent='authority' and tg_table_name in ('organization_memberships','profiles')))
  ) then
    raise exception 'PLAN_V3_AUTHORITY_FENCED' using errcode='55000';
  end if;
  return null;
end $$;
revoke all on function private.plan_v3_authority_guard() from public,anon,authenticated,service_role;

-- For an isolated operator connection, in a READ WRITE transaction. The
-- linked authority check already locks both singleton rows, verifies the
-- original content and authority triggers and rechecks the policy stamp.
-- Retain both locks through import. This cannot attest to external systems.
create function private.plan_v3_d1_locked(p_org uuid,p_site text,p_baseline uuid) returns boolean
language plpgsql volatile security definer set search_path='' as $$
begin
  if p_baseline is null or private.plan_v3_authority_locked(p_org,p_site) is not true then
    return false;
  end if;
  return exists (
    select from private.plan_v3_authority where singleton and org=p_org and site=p_site
      and d1_baseline=p_baseline
  ) and not exists (
    select from (
      select rel,'bt_v3_sheet_scope' as name,29 as kind,
        'private.plan_v3_sheet_scope()'::regprocedure as proc,false as deferred
        from unnest(private.plan_v3_sheet_relations()) as required(rel)
      union all values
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
revoke all on function private.plan_v3_d1_locked(uuid,text,uuid) from public,anon,authenticated,service_role;

-- Operator only. Freeze all external writers, keep D1 reads closed and
-- reconcile both stores before each switch. Never release a damaged
-- fence by a timeout. Recovery can explicitly disarm the exact baseline
-- even when a policy drift has already stopped new imports.
create function private.plan_v3_d1_switch(p_org uuid,p_site text,p_baseline uuid,p_enabled boolean,p_nonce text)
returns text language plpgsql security definer set search_path='' as $$
declare a private.plan_v3_authority%rowtype;
begin
  if p_enabled is null or p_org is null or p_site is null or p_baseline is null
     or p_baseline='00000000-0000-0000-0000-000000000000' then
    raise exception 'PLAN_V3_D1_SCOPE' using errcode='22023';
  end if;
  perform 1 from private.plan_v3_fence where singleton and org=p_org and site=p_site for share;
  if not found then raise exception 'PLAN_V3_D1_SCOPE' using errcode='55000'; end if;
  select * into strict a from private.plan_v3_authority where singleton for update;
  if a.org is distinct from p_org or a.site is distinct from p_site
      or (p_enabled and a.d1_baseline is not null)
      or (not p_enabled and a.d1_baseline is distinct from p_baseline) then
    raise exception 'PLAN_V3_D1_SCOPE' using errcode='55000';
  end if;
  insert into private.plan_v3_receipts(nonce,org,site,intent) values(p_nonce,p_org,p_site,'switch');
  update private.plan_v3_authority set d1_baseline=case when p_enabled then p_baseline end where singleton;
  if p_enabled and private.plan_v3_d1_locked(p_org,p_site,p_baseline) is not true then
    raise exception 'PLAN_V3_D1_FENCE' using errcode='55000';
  end if;
  return p_nonce;
end $$;
revoke all on function private.plan_v3_d1_switch(uuid,text,uuid,boolean,text) from public,anon,authenticated,service_role;
