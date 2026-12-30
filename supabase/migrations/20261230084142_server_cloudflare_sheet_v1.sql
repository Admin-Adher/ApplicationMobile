-- Used by the preview split reader only, after bearer verification.
-- No stored grants or client-supplied paths. Both checks use one snapshot.
-- The other half of the gate is plan_open_visible with the caller's JWT.
create function public.server_cloudflare_sheet_v1(p_actor uuid, p_site text, p_plan text)
returns jsonb
language plpgsql stable security invoker
set search_path = ''
set plan_cache_mode = 'force_generic_plan'
as $function$
declare
  sheet jsonb;
  item jsonb;
  links integer;
  identical boolean;
begin
  if p_actor is null or nullif(p_site,'') is null or nullif(p_plan,'') is null then
    return null;
  end if;
  sheet := public.server_plan_read_v2(p_actor,p_site,p_plan,1,false);
  if sheet is null or sheet#>>'{authority,user_id}' is distinct from p_actor::text
    or sheet#>>'{authority,membership_status}' is distinct from 'active'
    or sheet->>'project' is distinct from p_site or sheet->>'plan' is distinct from p_plan
    or nullif(sheet->>'uri','') is null
    or jsonb_array_length(sheet->'candidates') is distinct from 1 then
    return null;
  end if;
  item := sheet#>'{candidates,0}';
  if item->>'organization_id' is distinct from sheet#>>'{authority,organization_id}'
    or item->>'resource_type' is distinct from 'site_plans'
    or item->>'resource_id' is distinct from p_plan then
    return null;
  end if;
  -- The plan lookup filters on resource_id. Reject mixed or ambiguous
  -- rows in the unfiltered registry, including a different resource class.
  select count(*), bool_and(to_jsonb(x)=item)
    into links, identical from (
      select m.asset_id,m.organization_id,m.provider,m.bucket,m.object_key,
             m.status,m.legacy_url,m.resource_type,m.resource_id
      from public.server_get_media_candidates(p_actor,array[sheet->>'uri']) m
      limit 251
    ) x;
  if links not between 1 and 250 or identical is not true then return null; end if;
  return sheet || jsonb_build_object('registryVerified',true);
end;
$function$;
revoke all on function public.server_cloudflare_sheet_v1(uuid,text,text) from public, anon, authenticated;
grant execute on function public.server_cloudflare_sheet_v1(uuid,text,text) to service_role;
