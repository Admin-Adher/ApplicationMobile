-- Only for disposable PostgreSQL CI; never initialize an app database here.
begin;
do $guard$
begin
  if current_database() <> 'reader_acl_tests' or
     exists(select from pg_catalog.pg_namespace where nspname in ('private','auth','storage')) then
    raise exception 'An empty reader_acl_tests database is required';
  end if;
end
$guard$;
create schema auth;
create schema private;
create schema storage;
create table auth.users(
  id uuid primary key, aud text not null, role text not null,
  email_confirmed_at timestamptz, is_anonymous boolean not null,
  confirmed_at timestamptz generated always as (email_confirmed_at) stored,
  banned_until timestamptz, deleted_at timestamptz
);
create table auth.sessions(
  id uuid primary key, user_id uuid not null references auth.users(id),
  not_after timestamptz, oauth_client_id uuid
);
create function auth.jwt() returns jsonb language sql stable set search_path = ''
as $jwt$
  select coalesce(nullif(current_setting('request.jwt.claim',true),''),
                  nullif(current_setting('request.jwt.claims',true),''))::jsonb
$jwt$;
create function auth.uid() returns uuid language sql stable set search_path = ''
as $uid$
  select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),
         nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid
$uid$;
create table storage.buckets(id text primary key, public boolean not null);
insert into storage.buckets values ('photos',false),('documents',false);
create table public.organization_memberships(user_id uuid, organization_id uuid, status text, role_version bigint);
create table private.platform_admins(user_id uuid, status text);
create table public.profiles(id uuid, organization_id uuid, role text, company_id text,
  permissions_override jsonb, last_read_by_channel jsonb);
create table public.companies(id text, organization_id uuid, name text);
create table private.runtime_security_flags(flag text, enabled boolean, details jsonb);
create table public.tenant_media_objects(id uuid, status text);
create table public.tenant_media_links(asset_id uuid, resource_type text);
create table public.chantiers(id text, deleted_at timestamptz);
create table public.site_plans(id text, revision_number integer);
create table public.inspection_projects(chantier_id text, enabled boolean);
create table public.reserves(
  id text, organization_id uuid, chantier_id text, plan_id text, company text, companies jsonb,
  title text, status text, kind text, plan_number integer, plan_x numeric, plan_y numeric,
  deleted_at timestamptz, archived_at timestamptz, comments jsonb
);
create table public.site_plan_progress(plan_id text, document jsonb);
create table private.plan_reviews(owner_id uuid, plan_id text, revisions jsonb);
create table private.plan_room_references(plan_id text, features jsonb);
create table private.plan_preparation(org uuid, site text, plan text, asset uuid, source jsonb,
  version integer, etag text, r2_manifest jsonb, payload text, attempts integer);
create view private.plan_preparation_sources as
  select org,site,plan,asset,source from private.plan_preparation;
grant usage on schema public to authenticated, service_role, anon;
commit;
