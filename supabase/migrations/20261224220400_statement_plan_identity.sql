-- Reuse the same two STABLE identity checks for the duration of a
-- statement only. Keep the existing roles, predicates and CHECK semantics.
do $optimize$
declare
  p record;
  old_path text:=current_setting('search_path');
  old_timeout text:=current_setting('lock_timeout');
begin
  perform set_config('search_path','pg_catalog, public',true);
  perform set_config('lock_timeout','900ms',true);
  if (select count(*) from pg_proc where
      oid in ('public.auth_user_org()'::regprocedure,'public.auth_user_role()'::regprocedure)
      and provolatile='s' and pronargs=0)<>2 then
    raise exception 'Unexpected identity function contract';
  end if;
  lock table public.site_plans in access exclusive mode;
  for p in select * from (values
      ('Plans de masse visibles par organisation','SELECT','{public}',$expr$((organization_id = auth_user_org()) OR (auth_user_role() = 'super_admin'::text))$expr$),
      ('Plans de masse modifiables par org','ALL','{public}',$expr$(((organization_id = auth_user_org()) AND (auth_user_role() = ANY (ARRAY['admin'::text, 'conducteur'::text, 'chef_equipe'::text, 'super_admin'::text]))) OR (auth_user_role() = 'super_admin'::text))$expr$),
      ('site_plans_select','SELECT','{authenticated}',$expr$((EXISTS ( SELECT 1
   FROM chantiers c
  WHERE ((c.id = site_plans.chantier_id) AND (c.organization_id = auth_user_org())))) OR (auth_user_role() = 'super_admin'::text))$expr$),
      ('site_plans_write','ALL','{authenticated}',$expr$(((EXISTS ( SELECT 1
   FROM chantiers c
  WHERE ((c.id = site_plans.chantier_id) AND (c.organization_id = auth_user_org())))) AND (auth_user_role() = ANY (ARRAY['admin'::text, 'conducteur'::text, 'chef_equipe'::text]))) OR (auth_user_role() = 'super_admin'::text))$expr$),
      ('Site plans visibles par organisation','SELECT','{public}',$expr$((EXISTS ( SELECT 1
   FROM chantiers c
  WHERE ((c.id = site_plans.chantier_id) AND (c.organization_id = auth_user_org())))) OR (EXISTS ( SELECT 1
   FROM profiles
  WHERE ((profiles.id = auth.uid()) AND (profiles.role = 'super_admin'::text)))))$expr$),
      ('Site plans modifiables par org','ALL','{public}',$expr$(((EXISTS ( SELECT 1
   FROM chantiers c
  WHERE ((c.id = site_plans.chantier_id) AND (c.organization_id = auth_user_org())))) AND (EXISTS ( SELECT 1
   FROM profiles
  WHERE ((profiles.id = auth.uid()) AND (profiles.role = ANY (ARRAY['admin'::text, 'conducteur'::text, 'chef_equipe'::text])))))) OR (EXISTS ( SELECT 1
   FROM profiles
  WHERE ((profiles.id = auth.uid()) AND (profiles.role = 'super_admin'::text)))))$expr$)
  ) exact(policyname,cmd,roles,qual)
  loop
    -- Do not rewrite an unknown or subsequently customized policy.
    if not exists (
      select 1 from pg_policies q where q.schemaname='public' and q.tablename='site_plans'
        and q.policyname=p.policyname and q.cmd=p.cmd and q.roles::text=p.roles
        and q.qual=p.qual and q.with_check is null and q.permissive='PERMISSIVE'
    ) then raise exception 'Unexpected plan visibility contract on %',p.policyname;
    end if;
    execute format('alter policy %I on public.site_plans using (%s)',p.policyname,
      replace(replace(p.qual,'auth_user_org()','(select public.auth_user_org())'),
        'auth_user_role()','(select public.auth_user_role())'));
  end loop;
  perform set_config('lock_timeout',old_timeout,true);
  perform set_config('search_path',old_path,true);
end
$optimize$;

