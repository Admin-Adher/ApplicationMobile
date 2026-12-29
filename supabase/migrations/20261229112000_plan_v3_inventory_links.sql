-- Install atomically while inactive. Inventory updates rebuild the media
-- index even when only the quantity changed. Keep an existing R2 link in
-- place, without a media receipt or any change to the registry RPCs.
set local lock_timeout='1500ms';
do $$ begin
  perform from private.plan_v3_fence where singleton and org is null and drain_org is null for update;
  if not found then raise exception 'PLAN_V3_INACTIVE_REQUIRED' using errcode='55000'; end if;
  perform from private.plan_v3_authority where singleton and org is null and d1_baseline is null for update;
  if not found then raise exception 'PLAN_V3_INACTIVE_REQUIRED' using errcode='55000'; end if;
  if not exists (
    select from pg_catalog.pg_trigger where tgrelid='public.inventory_products'::regclass
      and tgname='sync_media_resource_links' and tgtype=29 and tgenabled in ('O','A')
      and tgqual is null and tgattr=''::int2vector
      and tgfoid='private.sync_media_resource_links()'::regprocedure
  ) then raise exception 'PLAN_V3_INVENTORY_SYNC' using errcode='55000'; end if;
end $$;

-- An AFTER trigger sees the final product values. Run before the existing
-- sync trigger, which only looks up links under the NEW organization/id.
-- Do not allow a transfer or simultaneous photo removal to orphan the old link.
create function private.plan_v3_inventory_identity() returns trigger
language plpgsql security definer set search_path='' as $$
declare held uuid;
begin
  select org into strict held from private.plan_v3_authority where singleton for share;
  if held=old.organization_id and exists (
    select from public.tenant_media_links l
    where l.organization_id=held and l.resource_type='inventory_products'
      and l.resource_id=old.id and l.slot='auto'
      and ('btmedia://'||l.asset_id::text) in (old.photo_url,new.photo_url)
  ) then raise exception 'PLAN_V3_INVENTORY_IDENTITY' using errcode='55000'; end if;
  return null;
end $$;
revoke all on function private.plan_v3_inventory_identity() from public,anon,authenticated,service_role;
create trigger bt_v3_inventory_identity after update on public.inventory_products
  for each row when (
    (old.id,old.organization_id,old.chantier_id,old.photo_url) is distinct from
    (new.id,new.organization_id,new.chantier_id,new.photo_url)
  ) execute function private.plan_v3_inventory_identity();
alter table public.inventory_products enable always trigger bt_v3_inventory_identity;

-- The original sync function verifies each reference and uses ON CONFLICT
-- DO NOTHING for its redundant insert. Suppress only the nested deletion
-- of the exact existing link. New business tickets keep their own checks.
create function private.plan_v3_keep_inventory_link() returns trigger
language plpgsql security definer set search_path='' as $$
declare held uuid;
begin
  if pg_trigger_depth()<=1 then return old; end if;
  select org into strict held from private.plan_v3_authority where singleton for share;
  if held=old.organization_id and exists (
    select from public.inventory_products p join public.tenant_media_objects m
      on m.organization_id=p.organization_id and m.id=old.asset_id
    where p.organization_id=held and p.id=old.resource_id
      and p.photo_url='btmedia://'||m.id::text
      and m.provider='r2' and m.bucket='photos' and m.status='ready'
      and m.deleted_at is null and nullif(btrim(m.object_key),'') is not null
      and not exists (select from private.plan_v3_business_images i where i.asset=m.id)
      and not exists (select from private.media_refs_in_json(to_jsonb(p)-'photo_url'))
  ) then return null; end if;
  return old;
end $$;
revoke all on function private.plan_v3_keep_inventory_link() from public,anon,authenticated,service_role;
create trigger bt_v3_keep_inventory_link before delete on public.tenant_media_links
  for each row when (old.resource_type='inventory_products' and old.slot='auto')
  execute function private.plan_v3_keep_inventory_link();
alter table public.tenant_media_links enable always trigger bt_v3_keep_inventory_link;
