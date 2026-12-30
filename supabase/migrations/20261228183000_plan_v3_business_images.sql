-- Apply atomically after plan_v3_retention, with all writers drained.
-- No activation. Only a new R2 attachment in messages or inventory may
-- enroll. A destination supplied by a client is never proof of a link.
do $$ begin
  perform 1 from private.plan_v3_fence where singleton and org is null for update;
  if not found then raise exception 'PLAN_V3_DRAIN_REQUIRED' using errcode='55000'; end if;
  perform 1 from private.plan_v3_authority
    where singleton and org is null and d1_baseline is null for update;
  if not found then raise exception 'PLAN_V3_DRAIN_REQUIRED' using errcode='55000'; end if;
end $$;

-- Empty by default. Only a separate operator may opt in after verifying
-- create-only R2 requests, CORS and the external write fences. Copy xmin
-- from the exact active authority row. Any switch invalidates that opt-in.
create table private.plan_v3_business_scope (
  singleton boolean primary key default true check(singleton),
  org uuid not null, site text not null, baseline uuid not null, activation xid not null
);
alter table private.plan_v3_business_scope enable row level security;
revoke all on private.plan_v3_business_scope from public,anon,authenticated,service_role;

create table private.plan_v3_business_images (
  ticket uuid primary key default gen_random_uuid(),
  tx xid8 not null unique default pg_current_xact_id(),
  org uuid not null, site text not null, baseline uuid not null, activation xid not null,
  actor uuid not null, session_id uuid not null,
  destination text not null check(destination in ('messages','inventory_products')),
  asset uuid unique, completed_tx xid8, linked_id text
);
alter table private.plan_v3_business_images enable row level security;
revoke all on private.plan_v3_business_images from public,anon,authenticated,service_role;

-- Only the server after authentication. Both phases reuse the original
-- quotas, membership checks and registry procedures. Neither the object ID
-- nor any component of the object key can be selected by the caller.
create function public.server_business_image_v3(p_org uuid,p_site text,p_user_id uuid,p_session uuid,
  p_size bigint,p_destination text default null,p_content_type text default null,
  p_asset uuid default null,p_etag text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  b uuid; epoch xid; token uuid; reservation record;
begin
  perform 1 from private.plan_v3_fence where singleton and org=p_org and site=p_site for share;
  select d1_baseline,xmin into b,epoch from private.plan_v3_authority
    where singleton and org=p_org and site=p_site for share;
  perform 1 from private.plan_v3_business_scope
    where singleton and org=p_org and site=p_site and baseline=b and activation=epoch for share;
  if not found or b is null or private.plan_v3_d1_locked(p_org,p_site,b) is not true
     or private.plan_v3_actor_live(p_org,p_site,p_user_id,p_session) is not true
     or not exists(select from private.runtime_security_flags where flag='private_media_storage' and enabled)
     or exists(select from private.plan_v3_receipts where tx=pg_current_xact_id_if_assigned())
  then raise exception 'BUSINESS_IMAGE_SCOPE' using errcode='55000'; end if;
  if p_asset is null then
    insert into private.plan_v3_business_images(org,site,baseline,activation,actor,session_id,destination)
      values(p_org,p_site,b,epoch,p_user_id,p_session,p_destination) returning ticket into token;
    select * into strict reservation from public.server_begin_media_upload(
      p_user_id,'photo','business-v3-'||token::text,p_content_type,p_size,'r2');
    if not exists(select from private.plan_v3_business_images
      where ticket=token and asset=reservation.asset_id and org=reservation.organization_id)
    then raise exception 'BUSINESS_IMAGE_RESERVATION' using errcode='55000'; end if;
    return to_jsonb(reservation);
  end if;
  if nullif(p_etag,'') is null then raise exception 'BUSINESS_IMAGE_HEAD' using errcode='55000'; end if;
  update private.plan_v3_business_images set completed_tx=pg_current_xact_id()
    where asset=p_asset and org=p_org and site=p_site and baseline=b and activation=epoch
      and actor=p_user_id and session_id=p_session and completed_tx is null;
  if not found then
    -- Idempotent only for a prior completion by this exact live session.
    if exists(select from private.plan_v3_business_images i
      join public.tenant_media_objects a on a.id=i.asset and a.organization_id=i.org
      where i.asset=p_asset and i.org=p_org and i.site=p_site and i.baseline=b and i.activation=epoch
        and i.actor=p_user_id and i.session_id=p_session and i.completed_tx is not null
        and a.status='ready' and a.etag=p_etag and a.actual_size=p_size)
    then return 'true'::jsonb; end if;
    raise exception 'BUSINESS_IMAGE_COMPLETION' using errcode='55000';
  end if;
  if public.server_complete_media_upload(p_user_id,p_asset,p_size,p_etag) is not true
  then raise exception 'BUSINESS_IMAGE_COMPLETION' using errcode='55000'; end if;
  return 'true'::jsonb;
end $$;
revoke all on function public.server_business_image_v3(uuid,text,uuid,uuid,bigint,text,text,uuid,text)
  from public,anon,authenticated;
grant execute on function public.server_business_image_v3(uuid,text,uuid,uuid,bigint,text,text,uuid,text)
  to service_role;

-- The existing AFTER domain trigger rebuilds all links. Preserve a matching
-- row in place for a stock movement or message edit, including its audit data.
-- A real unlink, move or change of resource still reaches the authority guard.
create function private.plan_v3_business_reference(i private.plan_v3_business_images,rid text)
returns boolean language sql stable security definer set search_path='' as $$
  select case i.destination
    when 'messages' then exists(select from public.messages m where m.id=rid
      and m.organization_id=i.org and m.sender_id=i.actor and m.attachment_uri='btmedia://'||i.asset::text)
    when 'inventory_products' then exists(select from public.inventory_products p where p.id=rid
      and p.organization_id=i.org and p.photo_url='btmedia://'||i.asset::text)
    else false end
$$;
revoke all on function private.plan_v3_business_reference(private.plan_v3_business_images,text)
  from public,anon,authenticated,service_role;

create function private.plan_v3_keep_business_link() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if pg_trigger_depth()>1 and old.slot='auto' and old.resource_type in ('messages','inventory_products')
     and exists(select from private.plan_v3_business_images i join private.plan_v3_authority a
       on a.singleton and a.org=i.org and a.site=i.site and a.d1_baseline=i.baseline and a.xmin=i.activation
       join private.plan_v3_business_scope g
         on g.singleton and g.org=i.org and g.site=i.site and g.baseline=i.baseline and g.activation=i.activation
       where i.asset=old.asset_id and i.org=old.organization_id and i.destination=old.resource_type
         and i.linked_id=old.resource_id and private.plan_v3_business_reference(i,old.resource_id))
  then return null; end if;
  return old;
end $$;
revoke all on function private.plan_v3_keep_business_link() from public,anon,authenticated,service_role;
create trigger bt_v3_keep_business_link before delete on public.tenant_media_links
  for each row execute function private.plan_v3_keep_business_link();
alter table public.tenant_media_links enable always trigger bt_v3_keep_business_link;

-- Called only inside the authority guard, under its shared lock. An ordinary
-- service RPC, a plan receipt and a guessed prefix cannot mint a ticket.
create function private.plan_v3_business_allowed(rel text,op text,prev jsonb,nxt jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  i private.plan_v3_business_images%rowtype;
  id_new uuid; key_new text;
begin
  if op='DELETE' or exists(select from private.plan_v3_receipts where tx=pg_current_xact_id_if_assigned())
  then return false; end if;
  id_new:=coalesce(nxt->>'asset_id',nxt->>'id')::uuid;
  select t.* into i from private.plan_v3_business_images t join private.plan_v3_authority a
    on a.singleton and a.org=t.org and a.site=t.site and a.d1_baseline=t.baseline and a.xmin=t.activation
    join private.plan_v3_business_scope g
      on g.singleton and g.org=t.org and g.site=t.site and g.baseline=t.baseline and g.activation=t.activation
    where t.org=(nxt->>'organization_id')::uuid and
      (case when rel='tenant_media_objects' and op='INSERT'
         then t.tx=pg_current_xact_id_if_assigned() and t.asset is null else t.asset=id_new end)
    for update of t for share of g;
  if not found or i.linked_id is not null then return false; end if;
  if rel='tenant_media_objects' then
    key_new:=i.org::text||'/photo/'||id_new::text||'/business-v3-'||i.ticket::text;
    if (nxt->>'owner_user_id'=i.actor::text and nxt->>'provider'='r2' and nxt->>'bucket'='photos'
      and nxt->>'object_key'=key_new and nxt->>'legacy_url' is null and nxt->>'deleted_at' is null) is not true
      or exists(select from public.tenant_media_links l where l.asset_id=id_new)
      or exists(select from public.tenant_media_objects a where a.id<>id_new and
        (a.object_key in (key_new,'btmedia://'||id_new::text) or
         a.legacy_url in ('btmedia://'||id_new::text,key_new,'photos/'||key_new,'/photos/'||key_new,
                          'documents/'||key_new,'/documents/'||key_new)))
    then return false; end if;
    if op='INSERT' and nxt->>'status'='pending' and nxt->>'actual_size' is null
       and nxt->>'completed_at' is null and nxt->>'etag' is null then
      update private.plan_v3_business_images set asset=id_new where ticket=i.ticket and asset is null;
      return found;
    end if;
    return op='UPDATE' and i.completed_tx=pg_current_xact_id_if_assigned()
      and prev->>'status'='pending' and nxt->>'status'='ready' and nxt->>'actual_size'=prev->>'expected_size'
      and nullif(nxt->>'etag','') is not null and nxt->>'completed_at' is not null
      and (prev-array['status','actual_size','etag','completed_at','updated_at'])=
          (nxt-array['status','actual_size','etag','completed_at','updated_at']);
  end if;
  if rel='tenant_media_links' and op='INSERT' and pg_trigger_depth()>1 and i.completed_tx is not null
     and nxt->>'resource_type'=i.destination and nxt->>'slot'='auto'
     and nxt->>'created_by'=i.actor::text and auth.uid()=i.actor
     and current_setting('request.jwt.claims',true)::jsonb->>'session_id'=i.session_id::text
     and private.plan_v3_business_reference(i,nxt->>'resource_id')
     and private.plan_v3_d1_locked(i.org,i.site,i.baseline)
     and private.plan_v3_actor_live(i.org,i.site,i.actor,i.session_id)
     and exists(select from public.tenant_media_objects a where a.id=i.asset and a.organization_id=i.org
       and a.status='ready' and a.owner_user_id=i.actor and a.provider='r2' and a.deleted_at is null)
  then
    update private.plan_v3_business_images set linked_id=nxt->>'resource_id'
      where ticket=i.ticket and linked_id is null;
    return found;
  end if;
  return false;
end $$;
revoke all on function private.plan_v3_business_allowed(text,text,jsonb,jsonb)
  from public,anon,authenticated,service_role;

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
      if target.d1_baseline is not null and after_org=target.org
         and private.plan_v3_business_allowed(tg_table_name,tg_op,to_jsonb(old),to_jsonb(new))
      then return null; end if;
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
