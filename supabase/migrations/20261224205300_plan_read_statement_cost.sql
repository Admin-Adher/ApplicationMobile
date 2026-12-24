-- Schedule the same two STABLE, zero-argument identity checks as initplans.
-- Each statement still sees the current JWT and current membership. Keep the
-- restrictive policy, target roles, null handling and WITH CHECK unchanged.
do $optimize$
declare
  target text;
  original constant text :=
    '(auth_is_platform_admin() OR ((organization_id IS NOT NULL) AND (organization_id = auth_user_org())))';
  prior_path text := current_setting('search_path');
  prior_timeout text := current_setting('lock_timeout');
begin
  perform set_config('search_path','pg_catalog, public',true);
  perform set_config('lock_timeout','900ms',true);
  if (select count(*) from pg_proc
      where oid in ('public.auth_user_org()'::regprocedure, 'public.auth_is_platform_admin()'::regprocedure)
      and provolatile='s' and pronargs=0) <> 2 then
    raise exception 'Unexpected identity function contract';
  end if;
  foreach target in array array['chantiers','messages','photos','reserves','site_plans'] loop
    execute format('lock table public.%I in access exclusive mode', target);
    if not exists (
      select 1 from pg_policies
      where schemaname='public' and tablename=target
        and policyname='tenant_boundary_restrictive'
        and cmd='ALL' and permissive='RESTRICTIVE'
        and roles=array['authenticated']::name[]
        and qual=original and with_check=original
    ) then
      raise exception 'Unexpected tenant policy on %',target;
    end if;
    execute format(
      'alter policy tenant_boundary_restrictive on public.%I using ('
      '(select public.auth_is_platform_admin()) or (organization_id is not null '
      'and organization_id = (select public.auth_user_org())))', target
    );
  end loop;
  perform set_config('lock_timeout',prior_timeout,true);
  perform set_config('search_path',prior_path,true);
end
$optimize$;
