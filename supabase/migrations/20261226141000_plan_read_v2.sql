-- An opt-in service resolver. Public RLS visibility stays under the bearer.
-- A client can never read a transport manifest or the payload through this RPC.
create function public.server_plan_read_v2(
  p_actor uuid, p_site text, p_plan text, p_page integer, p_compare boolean
) returns jsonb language plpgsql stable security definer
set search_path = '' set plan_cache_mode = force_generic_plan
as $$
declare result jsonb; prepared jsonb; review jsonb; asset text; org uuid;
begin
  if p_page is distinct from 1 or p_compare is null or p_actor is null then return null; end if;
  result:=public.server_plan_open(p_actor,p_site,p_plan,case when p_compare then 0 else p_page end);
  if result is null or jsonb_array_length(result->'candidates') is distinct from 1 then return result; end if;
  org:=(result#>>'{authority,organization_id}')::uuid;
  asset:=result#>>'{candidates,0,asset_id}';
  if p_compare then
    begin
      review:=jsonb_build_object('page',p_page,'asset',asset,
        'memory',public.plan_review_memory(p_actor,org,p_site,p_plan,asset,p_page,null,null),
        'references',coalesce((select jsonb_agg(to_jsonb(r)) from public.plan_room_candidates(
          org,p_site,p_plan,asset,p_page) r),'[]'::jsonb),
        'examples','[]'::jsonb);
      if octet_length(review::text)<=262144 then
        result:=result||jsonb_build_object('review',review);
      end if;
    exception when others then
      -- Same bounded, separately authorized review fallback as v1.
      null;
    end;
  end if;
  select case when j.r2_manifest is null then
      jsonb_build_object('etag',j.etag,'version',j.version,'assetId',j.asset,'payload',j.payload)
    else
      jsonb_build_object('etag',j.etag,'version',2,'assetId',j.asset,'manifest',j.r2_manifest)
    end into prepared
    from private.plan_preparation j
    join private.plan_preparation_sources s
      on (j.org,j.site,j.plan,j.asset,j.source)=(s.org,s.site,s.plan,s.asset,s.source)
    where j.org=(result#>>'{authority,organization_id}')::uuid and j.site=p_site and j.plan=p_plan
      and j.asset=(result#>>'{candidates,0,asset_id}')::uuid and j.version=1 and j.payload is not null
      and j.source->>'ref'=result->>'uri'
      and j.source->>'key'=result#>>'{candidates,0,object_key}';
  if prepared is null then return result; end if;
  return result||jsonb_build_object('prepared',prepared);
end $$;
revoke all on function public.server_plan_read_v2(uuid,text,text,integer,boolean) from public,anon,authenticated;
grant execute on function public.server_plan_read_v2(uuid,text,text,integer,boolean) to service_role;
