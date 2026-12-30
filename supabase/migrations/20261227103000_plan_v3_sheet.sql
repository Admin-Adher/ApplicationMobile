-- Apply atomically after the pilot guards. No activation or new grants.
-- A sheet permit only covers the same plan's annotations and progress.
alter table private.plan_v3_receipts
  drop constraint plan_v3_receipts_intent_check,
  add column sheet_plan text,
  add constraint plan_v3_receipts_intent_check check (
    (intent in ('reserve','authority','switch') and sheet_plan is null)
    or (intent='sheet' and sheet_plan is not null and length(sheet_plan) between 1 and 255
      and btrim(sheet_plan)=sheet_plan));

create function private.plan_v3_sheet_relations() returns regclass[]
language sql stable set search_path='' as $$
  select private.plan_v3_authority_relations() || array[
    'public.reserves'::regclass,'public.site_plans'::regclass,'public.chantiers'::regclass,
    'public.site_plan_progress'::regclass,'public.inspection_projects'::regclass,
    'private.plan_reviews'::regclass,'private.plan_room_references'::regclass,
    'private.plan_preparation'::regclass];
$$;
revoke all on function private.plan_v3_sheet_relations() from public,anon,authenticated,service_role;

create function private.plan_v3_sheet_scope() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  permit private.plan_v3_receipts%rowtype;
  annotations jsonb;
begin
  select * into permit from private.plan_v3_receipts where tx=pg_current_xact_id_if_assigned();
  if not found then return null; end if; -- Existing guards decide uncoordinated access.
  if permit.intent<>'sheet' then
    if tg_table_name in ('site_plans','site_plan_progress') then
      raise exception 'PLAN_V3_SHEET_REQUIRED' using errcode='55000';
    end if;
    return null;
  end if;
  if tg_table_name='site_plans' and tg_op='UPDATE' then
    if old.organization_id=permit.org and old.chantier_id=permit.site and old.id=permit.sheet_plan
       and (to_jsonb(old)-'annotations')=(to_jsonb(new)-'annotations') then
      -- Do not let an annotation become an alternative path for introducing
      -- or removing assets. Apply the same classifiers as the media registry.
      annotations:=jsonb_build_array(old.annotations,new.annotations);
      if not exists(select from private.media_refs_in_json(annotations))
         and not exists(select from private.media_text_values_in_json(annotations) as v(ref)
             cross join lateral private.media_url_parts(v.ref) as info where info.provider is not null)
      then return null; end if;
    end if;
  elsif tg_table_name='site_plan_progress' and tg_op in ('INSERT','UPDATE') then
    if new.organization_id=permit.org and new.plan_id=permit.sheet_plan
      and (tg_op='INSERT' or (old.organization_id=permit.org and old.plan_id=permit.sheet_plan))
    then return null; end if;
  end if;
  -- Includes deletions, tenant or plan transfers, changes to other plans,
  -- media or membership changes, and writes to unrelated protected data.
  raise exception 'PLAN_V3_SHEET_SCOPE' using errcode='55000';
end $$;
revoke all on function private.plan_v3_sheet_scope() from public,anon,authenticated,service_role;

-- The existing AFTER trigger rebuilds media links even for annotation-only
-- updates. Preserve each original link in place, including audit metadata.
-- Its redundant insert must then hit the original unique key. Any actual
-- INSERT, UPDATE or DELETE is rejected by the independent authority guard.
create function private.plan_v3_keep_sheet_link() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if pg_trigger_depth()>1 and old.resource_type='site_plans' and exists(
    select from private.plan_v3_receipts r where r.tx=pg_current_xact_id_if_assigned()
      and r.intent='sheet' and r.org=old.organization_id and r.sheet_plan=old.resource_id
  ) then return null; end if;
  return old;
end $$;
revoke all on function private.plan_v3_keep_sheet_link() from public,anon,authenticated,service_role;
create trigger bt_v3_keep_sheet_link before delete on public.tenant_media_links
  for each row execute function private.plan_v3_keep_sheet_link();
alter table public.tenant_media_links enable always trigger bt_v3_keep_sheet_link;

do $$
declare rel regclass;
begin
  foreach rel in array private.plan_v3_sheet_relations() loop
    execute format('create trigger bt_v3_sheet_scope after insert or update or delete on %s for each row execute function private.plan_v3_sheet_scope()',rel);
    execute format('alter table %s enable always trigger bt_v3_sheet_scope',rel);
  end loop;
end $$;

-- The trusted writer has invalidated D1 and verified the requesting actor.
-- The normal authenticated RPC remains responsible for authorization.
create function private.plan_v3_admit_sheet(p_org uuid,p_site text,p_plan text,p_nonce text)
returns text language plpgsql security definer set search_path='' as $$
begin
  if private.plan_v3_authority_locked(p_org,p_site) is not true or exists (
    select from unnest(private.plan_v3_sheet_relations()) as required(rel)
    where not exists (
      select from pg_catalog.pg_trigger t where t.tgrelid=required.rel
        and t.tgname='bt_v3_sheet_scope' and t.tgtype=29 and t.tgenabled='A'
        and t.tgqual is null and t.tgattr=''::int2vector
        and t.tgfoid='private.plan_v3_sheet_scope()'::regprocedure
    )
  ) or not exists (
    select from pg_catalog.pg_trigger t where t.tgrelid='public.tenant_media_links'::regclass
      and t.tgname='bt_v3_keep_sheet_link' and t.tgtype=11 and t.tgenabled='A'
      and t.tgqual is null and t.tgfoid='private.plan_v3_keep_sheet_link()'::regprocedure
  ) then raise exception 'PLAN_V3_FENCED' using errcode='55000'; end if;

  perform 1 from public.chantiers c join public.site_plans p
    on p.organization_id=c.organization_id and p.chantier_id=c.id
    join public.tenant_media_links l on l.organization_id=p.organization_id
      and l.resource_type='site_plans' and l.resource_id=p.id
    join public.tenant_media_objects m on m.organization_id=l.organization_id and m.id=l.asset_id
    where c.organization_id=p_org and c.id=p_site and p.id=p_plan
      and c.deleted_at is null and p.deleted_at is null and p.file_deleted_at is null
      and p.replaced_by_plan_id is null and p.is_latest_revision is not false
      and p.file_type in ('pdf','image') and nullif(btrim(p.uri),'') is not null
      and p.uri !~ '[?#]' and m.provider='r2' and m.status in ('ready','legacy')
      and m.deleted_at is null and nullif(btrim(m.object_key),'') is not null
      and case when p.uri like 'btmedia://%' then p.uri='btmedia://'||m.id::text
          else p.uri=m.legacy_url or regexp_replace(p.uri,'^/?(photos|documents)/','','i')=m.object_key end
    for share of c,l,m for update of p;
  if not found then return null; end if;
  insert into private.plan_v3_receipts(nonce,org,site,intent,sheet_plan)
    values(p_nonce,p_org,p_site,'sheet',p_plan);
  return p_nonce;
end $$;
revoke all on function private.plan_v3_admit_sheet(uuid,text,text,text) from public,anon,authenticated,service_role;
