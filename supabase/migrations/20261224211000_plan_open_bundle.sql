-- Two independent reads. The browser's bearer never has access to the
-- service payload. The server requires agreement on the principal, site,
-- organization, latest revision and exact file before signing or replying.
create or replace function public.plan_open_visible(p_site text,p_plan text)
returns jsonb language sql stable security invoker set search_path = '' as $$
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
  ) from site s, context c
$$;
revoke all on function public.plan_open_visible(text,text) from public,anon,authenticated,service_role;
grant execute on function public.plan_open_visible(text,text) to authenticated;

-- Called by the server only after validating the bearer with Auth. Derive
-- the asset from the live project row, never from a client-supplied key.
create or replace function public.server_plan_open(p_actor uuid,p_site text,p_plan text,p_page integer)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  a record;
  sheet record;
  candidates jsonb;
  result jsonb;
  asset text;
  review jsonb;
begin
  select * into a from public.get_authorization_context_for_user(p_actor);
  if not found or a.organization_id is null or a.membership_status is distinct from 'active'
     or a.role is null or a.role not in ('admin','super_admin','conducteur','chef_equipe')
    then return null; end if;
  select p.uri,p.uploaded_at,p.revision_number,ip.ai_enabled into sheet
    from public.site_plans p join public.inspection_projects ip
      on ip.organization_id=p.organization_id and ip.chantier_id=p.chantier_id
    join public.chantiers s on s.id=p.chantier_id and s.organization_id=p.organization_id
    where p.organization_id=a.organization_id and p.chantier_id=p_site and p.id=p_plan
      and s.deleted_at is null and ip.enabled is true
      and p.deleted_at is null and p.file_deleted_at is null
      and p.replaced_by_plan_id is null and p.is_latest_revision is not false
      and p.file_type in ('pdf','image');
  if not found or nullif(sheet.uri,'') is null then return null; end if;
  select jsonb_agg(to_jsonb(x)) into candidates from (
    select distinct m.asset_id,m.organization_id,m.provider,m.bucket,m.object_key,
      m.status,m.legacy_url,m.resource_type,m.resource_id
    from public.server_get_media_candidates(p_actor,array[sheet.uri]) m
    where m.organization_id=a.organization_id and m.resource_type='site_plans'
      and m.resource_id=p_plan and m.status in ('ready','legacy') limit 2
  ) x;
  result := jsonb_build_object('authority',to_jsonb(a),
    'control',public.server_get_private_media_storage_status(),
    'project',p_site,'plan',p_plan,'uri',sheet.uri,'uploaded_at',sheet.uploaded_at,
    'revision_number',sheet.revision_number,'enabled',sheet.ai_enabled,
    'candidates',coalesce(candidates,'[]'::jsonb));
  -- Optional, bounded read. No changes, no AI requests and no budget lock.
  if jsonb_array_length(candidates)=1 and p_page between 1 and 9999 then
    asset := candidates#>>'{0,asset_id}';
    begin
      review := jsonb_build_object('page',p_page,'asset',asset,
        'memory',public.plan_review_memory(p_actor,a.organization_id,p_site,p_plan,asset,p_page,null,null),
        'references',coalesce((select jsonb_agg(to_jsonb(r)) from public.plan_room_candidates(
          a.organization_id,p_site,p_plan,asset,p_page) r),'[]'::jsonb),
        'examples',coalesce((select jsonb_agg(to_jsonb(e)) from public.plan_room_examples(
          p_actor,a.organization_id,p_site,asset) e),'[]'::jsonb));
      if octet_length(review::text)<=262144 then
        result := result || jsonb_build_object('review',review);
      end if;
    exception when others then
      -- Optional reviews can still be fetched via the normal review endpoint.
      null;
    end;
  end if;
  return result;
end $$;
revoke all on function public.server_plan_open(uuid,text,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.server_plan_open(uuid,text,text,integer) to service_role;
