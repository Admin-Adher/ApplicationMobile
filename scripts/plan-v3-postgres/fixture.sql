-- Only the disposable PostgreSQL 17 test DB. Add the columns used by the
-- actual JS insert and narrow test-only Auth/RLS helpers. The V3 guard,
-- admission, receipt, journal and deferred checks are the real migrations.
begin;
do $$ begin
  if current_database()<>'bt_v3_test' or current_user<>'postgres'
     or current_setting('server_version_num')::integer / 10000 <> 17
     or to_regprocedure('public.test_legacy_rpc()') is null
     or not exists(select from private.plan_v3_creations where reserve_id='created')
     or exists(select from private.plan_v3_authority where org is not null)
     or exists(select from private.plan_v3_fence where org is not null)
  then raise exception 'Disposable fixture required'; end if;
end $$;

alter table public.profiles add column name text;
update public.profiles set name='Test user';
alter table public.reserves
  add column description text, add column priority text, add column status text,
  add column kind text, add column created_at text, add column plan_x numeric,
  add column plan_y numeric, add column building text, add column zone text,
  add column level text, add column deadline text, add column company text,
  add column companies jsonb, add column responsable_nom text, add column history jsonb,
  add column comments jsonb, add column version bigint not null default 1,
  add column plan_number integer generated always as identity;
create function auth.uid() returns uuid language sql stable set search_path='' as $$
  select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
grant usage on schema auth to authenticated;
grant select on public.profiles, public.organization_memberships, public.chantiers,
  public.site_plans, public.companies to authenticated;
create policy fixture_membership on public.organization_memberships for select to authenticated
  using(user_id=auth.uid() and status='active');
create function public.auth_user_org() returns uuid language sql stable set search_path='' as $$
  select organization_id from public.organization_memberships
  where user_id=auth.uid() and status='active' order by is_primary desc, updated_at desc, created_at desc limit 1
$$;
create function public.auth_user_role() returns text language sql stable set search_path='' as $$
  select role from public.organization_memberships
  where user_id=auth.uid() and organization_id=public.auth_user_org() and status='active'
$$;
create function public.auth_user_has_permission(p_permission text) returns boolean
language sql stable set search_path='' as $$
  select coalesce((permissions_override->>p_permission)::boolean,
    p_permission in ('canCreate','canEdit') and role in ('admin','conducteur','chef_equipe'))
  from public.organization_memberships
  where user_id=auth.uid() and organization_id=public.auth_user_org() and status='active'
$$;
create policy fixture_profile on public.profiles for select to authenticated
  using(id=auth.uid() and organization_id=public.auth_user_org());
create policy fixture_chantier on public.chantiers for select to authenticated
  using(organization_id=public.auth_user_org() and deleted_at is null);
create policy fixture_plan on public.site_plans for select to authenticated
  using(organization_id=public.auth_user_org() and deleted_at is null and file_deleted_at is null);
create policy fixture_company on public.companies for select to authenticated
  using(organization_id=public.auth_user_org());
create policy fixture_visible on public.reserves for select to authenticated
  using(organization_id=public.auth_user_org());
create policy fixture_edit on public.reserves for update to authenticated
  using(organization_id=public.auth_user_org()) with check(organization_id=public.auth_user_org());
drop policy test_create on public.reserves;
-- A company in another tenant forces real INSERT rejection after a valid
-- authorization. This extra policy is deliberately local to this test.
create policy fixture_create on public.reserves for insert to authenticated
  with check (organization_id=public.auth_user_org()
    and public.auth_user_has_permission('canCreate')
    and (company is null or exists(select from public.companies c
      where c.id=reserves.company and c.organization_id=reserves.organization_id)));

update private.plan_v3_fence set org='00000000-0000-0000-0000-000000000001',site='site' where singleton;
select private.plan_v3_authority_switch(org,site,true,repeat('d',32)) from private.plan_v3_fence;
commit;
