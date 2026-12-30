-- PR 197 only. The caller still presents its original token separately to
-- plan_open_visible under RLS. A session id is never an authorization grant.
create function public.server_cloudflare_session_v3(
  p_actor uuid, p_session uuid, p_site text, p_plan text
) returns jsonb
language plpgsql stable security definer
set search_path = ''
set plan_cache_mode = 'force_generic_plan'
as $function$
declare
  binding jsonb;
  deadline timestamptz;
begin
  if p_actor is null or p_session is null or nullif(p_site,'') is null
    or nullif(p_plan,'') is null or length(p_site)>255 or length(p_plan)>255
    then return null; end if;
  select s.not_after into deadline
    from auth.sessions s
    join auth.users u on u.id=s.user_id
    where s.id=p_session and s.user_id=p_actor and s.oauth_client_id is null
      and (s.not_after is null or s.not_after>statement_timestamp())
      and u.aud='authenticated' and u.role='authenticated'
      and u.is_anonymous is false and u.deleted_at is null and u.confirmed_at is not null
      and (u.banned_until is null or u.banned_until<=statement_timestamp());
  if not found then return null; end if;

  -- Same live membership, current revision, policy, canonical media link
  -- and immutable R2 metadata proof as the split reader. No auth rows
  -- or session identifiers in the response.
  binding:=public.server_cloudflare_binding_v2(p_actor,p_site,p_plan);
  if binding is null or binding->'registryVerified' is distinct from 'true'::jsonb
    or (deadline is not null and deadline<=clock_timestamp()) then return null; end if;
  return binding || jsonb_build_object('sessionVerified',true,
    'sessionUntil',case when deadline is not null then floor(extract(epoch from deadline)) end);
end;
$function$;
revoke all on function public.server_cloudflare_session_v3(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.server_cloudflare_session_v3(uuid,uuid,text,text) to service_role;
do $guard$
begin
  if has_function_privilege('authenticated','public.server_cloudflare_session_v3(uuid,uuid,text,text)','EXECUTE')
    or has_function_privilege('anon','public.server_cloudflare_session_v3(uuid,uuid,text,text)','EXECUTE')
    or not has_function_privilege('service_role','public.server_cloudflare_session_v3(uuid,uuid,text,text)','EXECUTE')
    or public.server_cloudflare_session_v3(null,null,null,null) is not null then
      raise exception 'Unexpected session reader scope';
  end if;
end;
$guard$;
