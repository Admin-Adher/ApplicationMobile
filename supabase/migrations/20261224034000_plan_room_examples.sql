-- Personal examples for another PDF. The application first authorizes the
-- target and rechecks every returned source under the caller's site_plans RLS.
-- Source identifiers are for this check and grouping only, never for a client.
set local lock_timeout = '4s';
set local statement_timeout = '30s';

create function public.plan_room_examples(p_owner uuid,p_org uuid,p_site text,p_target text)
returns table(source_plan text,source_asset text,example jsonb)
language sql stable security definer set search_path = '' as $examples$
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
$examples$;

revoke all on function public.plan_room_examples(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.plan_room_examples(uuid,uuid,text,text) to service_role;
notify pgrst,'reload schema';
