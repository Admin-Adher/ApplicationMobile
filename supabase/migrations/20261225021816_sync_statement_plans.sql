-- Reuse execution plans on each connection. Membership rows and auth.uid()
-- are evaluated anew on every call, including after a session change.
-- Refuse to overwrite any changed policy implementation or privilege boundary.
set local lock_timeout = '1500ms';

do $check$
declare
  target record;
  routine pg_catalog.pg_proc%rowtype;
begin
  for target in select * from (values
    ('public.auth_is_platform_admin()'::regprocedure, $before$
  select exists (
    select 1
    from private.platform_admins pa
    where pa.user_id = auth.uid()
      and pa.status = 'active'
  )
$before$),
    ('public.auth_has_active_membership(uuid)'::regprocedure, $before$
  select exists (
    select 1
    from public.organization_memberships om
    where om.user_id = auth.uid()
      and om.organization_id = p_organization_id
      and om.status = 'active'
  )
$before$),
    ('public.auth_can_access_channel(uuid,text)'::regprocedure, $before$
  select
    public.auth_is_platform_admin()
    or exists (
      select 1
      from public.channels c
      where c.organization_id = p_organization_id
        and c.id = p_channel_id
        and public.auth_has_active_membership(c.organization_id)
        and (
          c.type not in ('group', 'dm')
          or exists (
            select 1
            from public.channel_members cm
            where cm.organization_id = c.organization_id
              and cm.channel_id = c.id
              and cm.user_id = auth.uid()
              and cm.status = 'active'
          )
        )
    )
$before$)
  ) as expected(signature, source_text) loop
    select * into strict routine from pg_catalog.pg_proc where oid = target.signature;
    if routine.prosrc is distinct from target.source_text
       or routine.prolang <> (select oid from pg_catalog.pg_language where lanname = 'sql')
       or routine.prorettype <> 'boolean'::regtype or routine.proretset
       or not routine.prosecdef or routine.provolatile <> 's' or routine.proisstrict
       or routine.proconfig is distinct from array['search_path=""']
       or has_function_privilege('anon', routine.oid, 'execute')
       or not has_function_privilege('authenticated', routine.oid, 'execute')
       or not has_function_privilege('service_role', routine.oid, 'execute') then
      raise exception 'Unexpected security function definition for %',target.signature;
    end if;
  end loop;
end
$check$;

-- Replacing in place preserves owner, ACL, OID and every referencing policy.
CREATE OR REPLACE FUNCTION public.auth_is_platform_admin()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
  return (
  select exists (
    select 1
    from private.platform_admins pa
    where pa.user_id = auth.uid()
      and pa.status = 'active'
  )
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.auth_has_active_membership(p_organization_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
  return (
  select exists (
    select 1
    from public.organization_memberships om
    where om.user_id = auth.uid()
      and om.organization_id = p_organization_id
      and om.status = 'active'
  )
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.auth_can_access_channel(p_organization_id uuid, p_channel_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
  return (
  select
    public.auth_is_platform_admin()
    or exists (
      select 1
      from public.channels c
      where c.organization_id = p_organization_id
        and c.id = p_channel_id
        and public.auth_has_active_membership(c.organization_id)
        and (
          c.type not in ('group', 'dm')
          or exists (
            select 1
            from public.channel_members cm
            where cm.organization_id = c.organization_id
              and cm.channel_id = c.id
              and cm.user_id = auth.uid()
              and cm.status = 'active'
          )
        )
    )
  );
end;
$function$;
