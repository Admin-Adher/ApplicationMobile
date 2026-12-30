-- Keep the registry and policy in one service-only snapshot. This is
-- not a permission to sign. Caller-scoped link visibility is still required.
create function public.server_read_media_batch(p_user_id uuid, p_refs text[])
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
set plan_cache_mode = force_generic_plan
as $$
declare
  access_check jsonb;
  batch jsonb;
begin
  if cardinality(p_refs) not between 1 and 100 or p_refs is null then
    raise exception 'Invalid media batch';
  end if;
  access_check := public.server_read_media_access(p_user_id);
  if access_check #>> '{authority,user_id}' is distinct from p_user_id::text
      or p_user_id is null or jsonb_typeof(access_check #> '{control,enabled}') is distinct from 'boolean' then
    return access_check;
  end if;
  -- Bound the aggregate even when one link resolves to a large gallery.
  -- A large result uses the original paginated/capped PostgREST response.
  select case when count(*) > 250 then jsonb_build_object('overflow',true)
      else jsonb_build_object('candidates',coalesce(jsonb_agg(to_jsonb(c)), '[]'::jsonb)) end
    into batch
    from (
      select m.asset_id,m.organization_id,m.provider,m.bucket,m.object_key,
        m.status,m.legacy_url,m.resource_type,m.resource_id
      from public.server_get_media_candidates(p_user_id,p_refs) m
      limit 251
    ) c;
  return access_check || batch;
end;
$$;

revoke all on function public.server_read_media_batch(uuid,text[]) from public, anon, authenticated;
grant execute on function public.server_read_media_batch(uuid,text[]) to service_role;
