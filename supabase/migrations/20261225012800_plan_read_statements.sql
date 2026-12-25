-- Keep permission and revision checks live, and cache only the statement
-- plans on each PostgreSQL connection. All function identities, owners,
-- privileges, search paths and security modes must be preserved.
set local lock_timeout = '1500ms';

-- Refuse a partial installation before replacing any existing function.
-- CREATE OR REPLACE keeps the original signature, owner and ACL.
do $checks$
declare
  routine regprocedure;
  caller boolean;
begin
  foreach routine in array array[
    'public.plan_open_visible(text,text)'::regprocedure,
    'public.plan_compare_visible(text,text)'::regprocedure,
    'public.server_open_prepared_plan(uuid,text,text,integer)'::regprocedure,
    'public.server_compare_prepared_plan(uuid,text,text,integer)'::regprocedure,
    'public.plan_room_candidates(uuid,text,text,text,integer)'::regprocedure,
    'public.plan_room_examples(uuid,uuid,text,text)'::regprocedure,
    'public.server_get_media_candidates(uuid,text[])'::regprocedure
  ] loop
    select p.proname in ('plan_open_visible','plan_compare_visible') into caller
      from pg_catalog.pg_proc p where p.oid=routine;
    if has_function_privilege('anon',routine,'execute')
      or has_function_privilege('authenticated',routine,'execute') is distinct from caller
      or has_function_privilege('service_role',routine,'execute') is distinct from (not caller)
      or (select p.prosecdef from pg_catalog.pg_proc p where p.oid=routine) is distinct from (not caller)
    then raise exception 'Unexpected reader privileges on %',routine; end if;
  end loop;
end
$checks$;

CREATE OR REPLACE FUNCTION public.plan_open_visible(p_site text, p_plan text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY INVOKER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
  return (
  with context as materialized (
    select auth.uid() as actor, public.auth_user_org() as org
  ), site as materialized (
    select s.id,s.name,s.organization_id from public.chantiers s, context c
      where s.id=p_site and s.organization_id=c.org and s.deleted_at is null
  ), sheets as materialized (
    select p.id,p.name,p.building,p.level,p.revision_code,p.revision_number,p.file_type,
           p.uri,p.uploaded_at
      from public.site_plans p, site s
      where p.organization_id=s.organization_id and p.chantier_id=s.id
        and p.deleted_at is null and p.file_deleted_at is null
        and p.replaced_by_plan_id is null and p.is_latest_revision is not false
        and p.file_type in ('pdf','image')
      order by p.id limit 501
  )
  select jsonb_build_object(
    'actor',c.actor,'org',c.org,'site',jsonb_build_object('id',s.id,'name',s.name),
    'plan',(select jsonb_build_object('id',p.id,'uri',p.uri,'uploaded_at',p.uploaded_at,
      'revision_number',p.revision_number) from sheets p where p.id=p_plan),
    'plans',(select jsonb_agg(to_jsonb(p)-'uri'-'uploaded_at' order by p.id) from sheets p),
    'pins',coalesce((select jsonb_agg(to_jsonb(r) order by r.id) from (
      select i.id,i.title,i.status,i.kind,i.plan_id,i.plan_number,i.plan_x,i.plan_y
        from public.reserves i where i.organization_id=c.org and i.chantier_id=s.id
          and i.plan_id=p_plan and i.deleted_at is null and i.archived_at is null
          and exists(select 1 from sheets p where p.id=p_plan)
        order by i.id limit 501
    ) r),'[]'::jsonb)
  ) from site s, context c);
end;
$function$;

CREATE OR REPLACE FUNCTION public.plan_compare_visible(p_site text, p_plan text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY INVOKER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
  return (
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
  ) from site s,principal c);
end;
$function$;

CREATE OR REPLACE FUNCTION public.server_open_prepared_plan(p_actor uuid, p_site text, p_plan text, p_page integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
  return (
  select private.attach_prepared_page(public.server_plan_open(p_actor,p_site,p_plan,p_page),p_site,p_plan,p_page));
end;
$function$;

CREATE OR REPLACE FUNCTION public.server_compare_prepared_plan(p_actor uuid, p_site text, p_plan text, p_page integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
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
end $function$
;

CREATE OR REPLACE FUNCTION public.plan_room_candidates(p_org uuid, p_site text, p_plan text, p_asset text, p_page integer)
 RETURNS TABLE(source_plan text, features jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
  return query
  select r.source_plan,r.features
    from private.plan_room_references r
    join public.site_plans t on t.organization_id=r.organization_id and t.chantier_id=r.chantier_id and t.id=r.plan_id
    join public.site_plans s on s.organization_id=r.organization_id and s.chantier_id=r.chantier_id and s.id=r.source_plan
    join public.tenant_media_objects a on a.organization_id=r.organization_id and a.id=r.asset_id
    join public.tenant_media_objects b on b.organization_id=r.organization_id and b.id=r.source_asset
   where r.organization_id=p_org and r.chantier_id=p_site and r.plan_id=p_plan and r.page=p_page and r.asset_id::text=p_asset
     and t.deleted_at is null and t.file_deleted_at is null and t.replaced_by_plan_id is null and t.is_latest_revision is not false
     and s.deleted_at is null and s.file_deleted_at is null and s.replaced_by_plan_id is null and s.is_latest_revision is not false
     and t.building is not distinct from s.building and t.level is not distinct from s.level
     and a.deleted_at is null and a.status in ('ready','legacy') and b.deleted_at is null and b.status in ('ready','legacy')
     and (t.uri='btmedia://'||a.id::text or split_part(t.uri,'?',1) in (a.legacy_url,a.object_key))
     and (s.uri='btmedia://'||b.id::text or split_part(s.uri,'?',1) in (b.legacy_url,b.object_key))
   order by r.source_plan limit 100;
end;
$function$;

CREATE OR REPLACE FUNCTION public.plan_room_examples(p_owner uuid, p_org uuid, p_site text, p_target text)
 RETURNS TABLE(source_plan text, source_asset text, example jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
  return query
  with recent_pages as (
    select r.plan_id,r.asset_id,r.page,r.updated_at,r.revisions
      from private.plan_reviews r
      join public.site_plans p on p.organization_id=r.organization_id
        and p.chantier_id=r.chantier_id and p.id=r.plan_id
     where r.owner_id=p_owner and r.organization_id=p_org and r.chantier_id=p_site
       and coalesce(p_target,'')<>'' and r.asset_id<>p_target
       and p.file_type='pdf' and p.deleted_at is null and p.file_deleted_at is null
       and p.replaced_by_plan_id is null and p.is_latest_revision is not false
       -- A link can occur in multiple slots. Require the exact live file,
       -- even when the plan ID has not changed since the user's correction.
       and exists (
         select 1 from public.tenant_media_links l
         join public.tenant_media_objects a on a.organization_id=l.organization_id and a.id=l.asset_id
          where l.organization_id=r.organization_id and l.resource_type='site_plans'
            and l.resource_id=r.plan_id and l.asset_id::text=r.asset_id
            and a.deleted_at is null and a.status in ('ready','legacy')
            and (p.uri='btmedia://'||a.id::text
              or split_part(p.uri,'?',1)=a.legacy_url
              or regexp_replace(split_part(p.uri,'?',1),'^/?(photos|documents)/','','i')=a.object_key)
       )
     order by r.updated_at desc,r.plan_id,r.page
     limit 64
  ), samples as (
    select p.plan_id,p.asset_id,p.page,p.updated_at,f.ord,
      jsonb_build_object('category',f.sample->'category','signature',f.sample->'signature') as sample
      from recent_pages p
      cross join lateral (
        -- Pick the latest non-pin edit BEFORE testing its opt-in. A later
        -- rejection, changed category or edit without an example cancels it.
        -- Undo already removes the final entry in plan_review_memory.
        select distinct on (e.item#>>'{feature,id}')
          e.item->>'action' as action,e.item#>>'{feature,kind}' as kind,
          e.item->'example' as sample,e.ord
          from jsonb_array_elements(p.revisions) with ordinality as e(item,ord)
         where not (e.item ? 'pin') and e.item->>'action' not in ('link','unlink')
           and coalesce(e.item#>>'{feature,id}','')<>''
         order by e.item#>>'{feature,id}',e.ord desc
      ) f
     where f.action in ('correct','add') and f.kind='room'
       and jsonb_typeof(f.sample->'category')='string'
       and length(f.sample->>'category') between 1 and 32
       and case when jsonb_typeof(f.sample->'signature')='array'
             then jsonb_array_length(f.sample->'signature')=104 else false end
       and f.sample#>'{signature,0}'='1'::jsonb
       and octet_length(f.sample::text)<=1024
  ), numbered as (
    select s.*,max(s.updated_at) over (partition by s.asset_id) as last_edit,
      row_number() over (partition by s.asset_id order by s.updated_at desc,s.plan_id,s.page,s.ord desc) as n
      from samples s
  ), ranked as (
    select n.*,dense_rank() over (order by n.last_edit desc,n.asset_id) as pdf
      from numbered n where n.n<=32
  )
  select r.plan_id,r.asset_id,r.sample from ranked r
   where r.pdf<=16 order by r.pdf,r.n;
end;
$function$;

CREATE OR REPLACE FUNCTION public.server_get_media_candidates(p_user_id uuid, p_refs text[])
 RETURNS TABLE(asset_id uuid, organization_id uuid, owner_user_id uuid, provider text, bucket text, object_key text, content_type text, expected_size bigint, status text, legacy_url text, resource_type text, resource_id text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
  return query
  with principal as (
    select om.organization_id, false as platform
    from public.organization_memberships om
    where om.user_id = p_user_id and om.status = 'active'
    order by om.is_primary desc, om.updated_at desc
    limit 1
  ), platform as (
    select pa.user_id from private.platform_admins pa
    where pa.user_id = p_user_id and pa.status = 'active'
  ), requested as (
    select unnest(coalesce(p_refs, '{}'::text[])) ref
  )
  select a.id, a.organization_id, a.owner_user_id, a.provider, a.bucket,
         a.object_key, a.content_type, a.expected_size, a.status, a.legacy_url,
         l.resource_type, l.resource_id
  from requested r
  join public.tenant_media_objects a
    on r.ref = 'btmedia://' || a.id::text
    or split_part(r.ref, '?', 1) = a.legacy_url
    or regexp_replace(split_part(r.ref, '?', 1), '^/?(photos|documents)/', '', 'i') = a.object_key
  left join public.tenant_media_links l on l.asset_id = a.id
  where a.status in ('pending', 'ready', 'legacy')
    and (
      exists (select 1 from platform)
      or a.organization_id = (select principal.organization_id from principal)
    );
end;
$function$;
