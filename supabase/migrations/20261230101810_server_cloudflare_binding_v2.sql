-- Technical metadata for the private split preview lives on R2.
-- The two paths remain independent: session & caller RLS on the API side,
-- current membership, policy, authorized media and preparation here.
-- Only this narrowly scoped function can read the private preparation.
create function public.server_cloudflare_binding_v2(p_actor uuid,p_site text,p_plan text)
returns jsonb
language plpgsql stable security definer
set search_path = ''
set timezone = 'UTC'
set plan_cache_mode = 'force_generic_plan'
as $function$
declare
  a record;
  sheet record;
  item jsonb;
  linked integer;
  prepared record;
  review jsonb;
  result jsonb;
  resolved_asset text;
begin
  if p_actor is null or nullif(p_site,'') is null or nullif(p_plan,'') is null
    or length(p_site)>255 or length(p_plan)>255 then return null; end if;
  select * into a from public.get_authorization_context_for_user(p_actor);
  if not found or a.user_id is distinct from p_actor or a.organization_id is null
    or a.membership_status is distinct from 'active'
    or a.role is null or a.role not in ('admin','super_admin','conducteur','chef_equipe')
    then return null; end if;
  select p.uri,p.uploaded_at,p.revision_number,ip.ai_enabled into sheet
    from public.site_plans p
    join public.inspection_projects ip on ip.organization_id=p.organization_id and ip.chantier_id=p.chantier_id
    join public.chantiers c on c.organization_id=p.organization_id and c.id=p.chantier_id
    where p.organization_id=a.organization_id and p.chantier_id=p_site and p.id=p_plan
      and ip.enabled is true and c.deleted_at is null and p.file_type='pdf'
      and p.deleted_at is null and p.file_deleted_at is null
      and p.replaced_by_plan_id is null and p.is_latest_revision is not false;
  if not found or nullif(sheet.uri,'') is null or sheet.uploaded_at is null then return null; end if;

  -- Resolve once, BEFORE filtering by resource. A second link, even to a
  -- different category, is a denial. No client-supplied media key.
  select count(*), (jsonb_agg(to_jsonb(x)))->0 into linked,item from (
    select m.asset_id,m.organization_id,m.provider,m.bucket,m.object_key,
      m.status,m.legacy_url,m.resource_type,m.resource_id
    from public.server_get_media_candidates(p_actor,array[sheet.uri]) m limit 2
  ) x;
  if linked<>1 or item->>'organization_id' is distinct from a.organization_id::text
    or item->>'resource_id' is distinct from p_plan or item->>'resource_type' is distinct from 'site_plans'
    or item->>'provider' is distinct from 'r2' or item->>'bucket' is distinct from 'documents'
    or nullif(item->>'object_key','') is null or coalesce(item->>'status','') not in ('ready','legacy')
    then return null; end if;
  resolved_asset:=item->>'asset_id';

  -- The live path is derived from the exact current revision. Independently
  -- derive a content address from the stored source and manifest. R2 must
  -- match BOTH, with no row keys, grants or plan content in the descriptor.
  select j.etag,
    encode(sha256(convert_to(jsonb_build_object(
      'ref',sheet.uri,'uploaded',sheet.uploaded_at,'revision',sheet.revision_number,
      'key',m.object_key,'bucket',m.bucket,'provider',m.provider,
      'etag',m.etag,'modified',m.updated_at,'bytes',m.actual_size)::text,'UTF8')),'hex') as live,
    encode(sha256(convert_to(jsonb_build_array(2,
      encode(sha256(convert_to(j.source::text,'UTF8')),'hex'),j.r2_manifest)::text,'UTF8')),'hex') as digest
    into prepared
    from private.plan_preparation j
    join public.tenant_media_objects m on m.id=j.asset and m.organization_id=j.org
    join public.tenant_media_links l on l.asset_id=m.id and l.organization_id=j.org
      and l.resource_type='site_plans' and l.resource_id=j.plan
    where j.org=a.organization_id and j.site=p_site and j.plan=p_plan and j.asset=resolved_asset::uuid
      and m.deleted_at is null and m.status in ('ready','legacy')
      and j.version=1 and j.payload is not null and j.etag ~ '^[0-9a-f]{32}$'
      and j.r2_manifest->>'store'='kv' and j.r2_manifest->>'version'='2';
  if not found or prepared.live is null or prepared.digest is null then return null; end if;
  result:=jsonb_build_object('authority',to_jsonb(a),'control',public.server_get_private_media_storage_status(),
    'project',p_site,'plan',p_plan,'uri',sheet.uri,'uploaded_at',sheet.uploaded_at,
    'revision_number',sheet.revision_number,'enabled',sheet.ai_enabled,
    'registryVerified',true,'candidates',jsonb_build_array(item),
    'prepared',jsonb_build_object('assetId',resolved_asset,'etag',prepared.etag,'version',2,
      'proof',jsonb_build_object('live',prepared.live,'digest',prepared.digest)));
  begin
    review:=jsonb_build_object('page',1,'asset',resolved_asset,
      'memory',public.plan_review_memory(p_actor,a.organization_id,p_site,p_plan,resolved_asset,1,null,null),
      'references',coalesce((select jsonb_agg(to_jsonb(r)) from public.plan_room_candidates(
        a.organization_id,p_site,p_plan,resolved_asset,1) r),'[]'::jsonb),
      'examples',coalesce((select jsonb_agg(to_jsonb(e)) from public.plan_room_examples(
        p_actor,a.organization_id,p_site,resolved_asset) e),'[]'::jsonb));
    if octet_length(review::text)<=262144 then result:=result||jsonb_build_object('review',review); end if;
  exception when others then
    -- No inferred review on error. The standard review path authorizes anew.
    null;
  end;
  return result;
end;
$function$;
revoke all on function public.server_cloudflare_binding_v2(uuid,text,text) from public, anon, authenticated;
grant execute on function public.server_cloudflare_binding_v2(uuid,text,text) to service_role;
do $assert$
begin
  if has_function_privilege('authenticated','public.server_cloudflare_binding_v2(uuid,text,text)','EXECUTE')
    or has_function_privilege('anon','public.server_cloudflare_binding_v2(uuid,text,text)','EXECUTE')
    or not has_function_privilege('service_role','public.server_cloudflare_binding_v2(uuid,text,text)','EXECUTE')
    or public.server_cloudflare_binding_v2(null,null,null) is not null then
      raise exception 'Unexpected reader scope';
  end if;
end;
$assert$;
