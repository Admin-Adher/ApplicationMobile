-- One request and one snapshot for the two existing private media checks.
-- Only service_role can run them. No table access or issuer identity changes.
create function public.server_read_media_access(p_user_id uuid)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
set plan_cache_mode = force_generic_plan
as $$
begin
  return jsonb_build_object(
    'authority', (select to_jsonb(a) from public.get_authorization_context_for_user(p_user_id) a),
    'control', public.server_get_private_media_storage_status()
  );
end;
$$;

revoke all on function public.server_read_media_access(uuid) from public, anon, authenticated;
grant execute on function public.server_read_media_access(uuid) to service_role;
