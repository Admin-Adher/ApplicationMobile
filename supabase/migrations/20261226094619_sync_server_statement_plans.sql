-- Reduce planning work for repeated server checks during sync.
-- Each call still reads live membership, platform rights and storage flags.
-- Preserve the owner, arguments, result types and existing execution grants.
set local lock_timeout='1500ms';
do $check$
declare
  target record;
  routine pg_catalog.pg_proc%rowtype;
begin
  for target in select * from (values
    ('public.get_authorization_context_for_user(uuid)'::regprocedure, 'TABLE(user_id uuid, organization_id uuid, role text, company_id text, permissions_override jsonb, membership_status text, role_version bigint, is_platform_admin boolean)', $before$
  select
    p_user_id,
    om.organization_id,
    case when pa.user_id is not null then 'super_admin' else om.role end,
    om.company_id,
    coalesce(om.permissions_override, '{}'::jsonb),
    om.status,
    om.role_version,
    pa.user_id is not null
  from (select 1) seed
  left join lateral (
    select m.*
    from public.organization_memberships m
    where m.user_id = p_user_id and m.status = 'active'
    order by m.is_primary desc, m.updated_at desc, m.created_at desc
    limit 1
  ) om on true
  left join private.platform_admins pa
    on pa.user_id = p_user_id and pa.status = 'active'
  where om.user_id is not null or pa.user_id is not null
$before$),
    ('public.server_get_private_media_storage_status()'::regprocedure, 'jsonb', $before$
  select jsonb_build_object(
    'enabled', coalesce(f.enabled, false),
    'details', coalesce(f.details, '{}'::jsonb),
    'photos_private', coalesce((select not b.public from storage.buckets b where b.id = 'photos'), false),
    'documents_private', coalesce((select not b.public from storage.buckets b where b.id = 'documents'), false)
  )
  from (select 1) seed
  left join private.runtime_security_flags f on f.flag = 'private_media_storage'
$before$)
  ) as expected(signature, result_type, source_text) loop
    select * into strict routine from pg_catalog.pg_proc where oid = target.signature;
    if routine.prosrc is distinct from target.source_text
       or routine.prolang <> (select oid from pg_catalog.pg_language where lanname = 'sql')
       or pg_catalog.pg_get_function_result(routine.oid) is distinct from target.result_type
       or not routine.prosecdef or routine.provolatile <> 's' or routine.proisstrict
       or routine.proconfig is distinct from array['search_path=""']
       or has_function_privilege('anon', routine.oid, 'execute')
       or has_function_privilege('authenticated', routine.oid, 'execute')
       or not has_function_privilege('service_role', routine.oid, 'execute') then
      raise exception 'Unexpected server routine %', target.signature;
    end if;
  end loop;
end
$check$;

CREATE OR REPLACE FUNCTION public.get_authorization_context_for_user(p_user_id uuid)
 RETURNS TABLE(user_id uuid, organization_id uuid, role text, company_id text, permissions_override jsonb, membership_status text, role_version bigint, is_platform_admin boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
  return query
  select
    p_user_id,
    om.organization_id,
    case when pa.user_id is not null then 'super_admin' else om.role end,
    om.company_id,
    coalesce(om.permissions_override, '{}'::jsonb),
    om.status,
    om.role_version,
    pa.user_id is not null
  from (select 1) seed
  left join lateral (
    select m.*
    from public.organization_memberships m
    where m.user_id = p_user_id and m.status = 'active'
    order by m.is_primary desc, m.updated_at desc, m.created_at desc
    limit 1
  ) om on true
  left join private.platform_admins pa
    on pa.user_id = p_user_id and pa.status = 'active'
  where om.user_id is not null or pa.user_id is not null;
end;
$function$;

CREATE OR REPLACE FUNCTION public.server_get_private_media_storage_status()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
  return (select jsonb_build_object(
    'enabled', coalesce(f.enabled, false),
    'details', coalesce(f.details, '{}'::jsonb),
    'photos_private', coalesce((select not b.public from storage.buckets b where b.id = 'photos'), false),
    'documents_private', coalesce((select not b.public from storage.buckets b where b.id = 'documents'), false)
  )
  from (select 1) seed
  left join private.runtime_security_flags f on f.flag = 'private_media_storage');
end;
$function$;
