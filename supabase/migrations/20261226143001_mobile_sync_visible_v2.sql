-- A single statement snapshot includes the entire currently visible ID set.
-- An absent ID is a removal, even when it disappeared through an RLS change.
-- No service credentials, change log, schema mutation or cross-session cursor.
create or replace function public.mobile_sync_visible_v2(
  p_kind text, p_owner uuid, p_org text, p_known jsonb
) returns jsonb
language plpgsql stable security invoker
set search_path = ''
set row_security = on
as $$
declare
  items jsonb;
begin
  if p_owner is null or auth.uid() is distinct from p_owner then
    raise exception 'Session changed' using errcode = '42501';
  end if;
  if jsonb_typeof(p_known) is distinct from 'object' or pg_column_size(p_known) > 262144 then
    return jsonb_build_object('fallback', true);
  end if;
  -- Tokens are equality hints only. Updates produce a new tuple even when an
  -- application-level version was not bumped. Rewrites may cause extra refreshes.
  -- Both branches use the caller's table privileges and SELECT policies.
  if p_kind = 'reserves' then
    select coalesce(jsonb_agg(jsonb_build_array(v.id, v.rev,
      case when v.n <= 2000 and (p_known ->> v.id) is distinct from v.rev then to_jsonb(v.body) end)
      order by v.created_at desc, v.id), '[]'::jsonb)
    into items
    from (select limited.*, count(*) over () n from (
      select r.id::text id, r.created_at, r as body,
        r.tableoid::text || '/' || r.xmin::text || '/' || r.ctid::text as rev
      from public.reserves r
      where p_org is null or r.organization_id::text = p_org
      limit 2001
    ) limited) v;
  elsif p_kind = 'site_plans' then
    select coalesce(jsonb_agg(jsonb_build_array(v.id, v.rev,
      case when v.n <= 2000 and (p_known ->> v.id) is distinct from v.rev then to_jsonb(v.body) end)
      order by v.created_at desc, v.id), '[]'::jsonb)
    into items
    from (select limited.*, count(*) over () n from (
      select p.id::text id, p.created_at, p as body,
        p.tableoid::text || '/' || p.xmin::text || '/' || p.ctid::text as rev
      from public.site_plans p
      where p_org is null or p.organization_id::text = p_org
      limit 2001
    ) limited) v;
  else
    raise exception 'Unknown collection' using errcode = '22023';
  end if;
  if jsonb_array_length(items) > 2000 then
    return jsonb_build_object('fallback', true);
  end if;
  return jsonb_build_object('owner', p_owner, 'kind', p_kind, 'org', p_org,
    'count', jsonb_array_length(items), 'items', items);
end;
$$;
revoke all on function public.mobile_sync_visible_v2(text,uuid,text,jsonb) from public, anon, service_role;
grant execute on function public.mobile_sync_visible_v2(text,uuid,text,jsonb) to authenticated;
