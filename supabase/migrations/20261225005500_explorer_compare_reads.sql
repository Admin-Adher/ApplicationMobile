-- A gallery/plan refresh uses the same lookup as the foreground reader.
-- Let PostgreSQL combine the three lookups (legacy_url already indexed)
-- instead of running three predicates for every file for every input ref.
set local lock_timeout='1500ms';
create index if not exists tenant_media_plan_uri_idx
  on public.tenant_media_objects (('btmedia://'::text||id::text));
create index if not exists tenant_media_plan_path_idx
  on public.tenant_media_objects(object_key);

-- B is a drawing, not a second editable workspace. Preserve caller RLS
-- and all permitted source IDs (needed for cross-sheet corrections).
-- Do not load reserve descriptions, metadata or the picker a second time.
create or replace function public.plan_compare_visible(p_site text,p_plan text)
returns jsonb language sql stable security invoker set search_path='' as $$
  with principal as materialized (
    select auth.uid() as actor,public.auth_user_org() as org
  ), site as materialized (
    select s.id,s.organization_id from public.chantiers s,principal c
    where s.id=p_site and s.organization_id=c.org and s.deleted_at is null
  ), sheets as materialized (
    select p.id,p.revision_number,p.file_type,
      case when p.id=p_plan then p.uri end as uri,
      case when p.id=p_plan then p.uploaded_at end as uploaded_at
    from public.site_plans p,site s
    where p.organization_id=s.organization_id and p.chantier_id=s.id
      and p.deleted_at is null and p.file_deleted_at is null
      and p.replaced_by_plan_id is null and p.is_latest_revision is not false
      and p.file_type in ('pdf','image')
    order by p.id limit 501
  )
  select jsonb_build_object(
    'actor',c.actor,'org',c.org,'site',jsonb_build_object('id',s.id),
    'plan',(select jsonb_build_object('id',p.id,'uri',p.uri,'uploaded_at',p.uploaded_at,
      'revision_number',p.revision_number) from sheets p where p.id=p_plan),
    'plans',(select jsonb_agg(jsonb_build_object('id',p.id,'revision_number',p.revision_number,
      'file_type',p.file_type) order by p.id) from sheets p),
    'pins','[]'::jsonb
  ) from site s,principal c
$$;
revoke all on function public.plan_compare_visible(text,text) from public,anon,authenticated,service_role;
grant execute on function public.plan_compare_visible(text,text) to authenticated;

-- One attachment path for A and B. Re-check the current registry and
-- revision on each request. No user/anon role can invoke this helper.
create or replace function private.attach_prepared_page(result jsonb,p_site text,p_plan text,p_page integer)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare prepared jsonb;
begin
  if p_page=1 and jsonb_array_length(result->'candidates')=1 then
    select jsonb_build_object('etag',j.etag,'version',j.version,'assetId',j.asset,'payload',j.payload)
      into prepared from private.plan_preparation j
      join private.plan_preparation_sources s
        on (j.org,j.site,j.plan,j.asset,j.source)=(s.org,s.site,s.plan,s.asset,s.source)
      where j.org=(result#>>'{authority,organization_id}')::uuid and j.site=p_site and j.plan=p_plan
        and j.asset=(result#>>'{candidates,0,asset_id}')::uuid and j.version=1 and j.payload is not null
        and j.source->>'ref'=result->>'uri'
        and j.source->>'key'=result#>>'{candidates,0,object_key}';
    if prepared is not null then result:=result||jsonb_build_object('prepared',prepared); end if;
  end if;
  return result;
end $$;
revoke all on function private.attach_prepared_page(jsonb,text,text,integer) from public,anon,authenticated,service_role;

create or replace function public.server_open_prepared_plan(p_actor uuid,p_site text,p_plan text,p_page integer)
returns jsonb language sql stable security definer set search_path='' as $$
  select private.attach_prepared_page(public.server_plan_open(p_actor,p_site,p_plan,p_page),p_site,p_plan,p_page)
$$;
revoke all on function public.server_open_prepared_plan(uuid,text,text,integer) from public,anon,authenticated;
grant execute on function public.server_open_prepared_plan(uuid,text,text,integer) to service_role;

create or replace function public.server_compare_prepared_plan(p_actor uuid,p_site text,p_plan text,p_page integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  result jsonb;
  review jsonb;
  asset text;
  org uuid;
begin
  if p_page is distinct from 1 then return null; end if;
  -- The existing resolver checks the actor, active project, revision,
  -- storage gate and media links. Page 0 omits the optional learning query.
  result:=public.server_plan_open(p_actor,p_site,p_plan,0);
  if jsonb_array_length(result->'candidates')=1 then
    org:=(result#>>'{authority,organization_id}')::uuid;
    asset:=result#>>'{candidates,0,asset_id}';
    begin
      review:=jsonb_build_object('page',p_page,'asset',asset,
        'memory',public.plan_review_memory(p_actor,org,p_site,p_plan,asset,p_page,null,null),
        'references',coalesce((select jsonb_agg(to_jsonb(r)) from public.plan_room_candidates(
          org,p_site,p_plan,asset,p_page) r),'[]'::jsonb),
        'examples','[]'::jsonb);
      if octet_length(review::text)<=262144 then
        result:=result||jsonb_build_object('review',review);
      end if;
    exception when others then
      -- The client fetches the independently authorized review on a miss.
      null;
    end;
  end if;
  return private.attach_prepared_page(result,p_site,p_plan,p_page);
end $$;
revoke all on function public.server_compare_prepared_plan(uuid,text,text,integer) from public,anon,authenticated;
grant execute on function public.server_compare_prepared_plan(uuid,text,text,integer) to service_role;
