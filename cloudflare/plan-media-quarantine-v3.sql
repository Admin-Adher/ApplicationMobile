-- Run in a read-only transaction under an existing administrative role.
-- Returns aggregate counts. No keys, URLs, names, tag values or tenant IDs.
-- A name or an ETag/size match is only a lead. It never proves ownership,
-- byte identity, R2 availability or permission to remove the source file.
with q as materialized (
  select id, provider, bucket, object_key, resource_type, resource_id, slot, media_ref
  from private.media_cutover_quarantine where resolved_at is null
), refs as materialized (
  select r.organization_id, r.resource_type, r.resource_id, r.slot, r.media_ref,
         p.provider, p.bucket, p.object_key
  from private.current_media_references() r
  left join lateral private.media_url_parts(r.media_ref) p on true
), hosted as materialized (
  -- Keep URL and btmedia joins separate to avoid evaluating a disjunction
  -- for every asset on every current reference.
  select r.*, a.id asset_id, a.status
  from refs r
  left join public.tenant_media_objects a
    on (a.provider,a.bucket,a.object_key,a.organization_id)
     = (r.provider,r.bucket,r.object_key,r.organization_id)
  where r.provider is not null
  union all
  select r.*, a.id, a.status
  from refs r
  left join public.tenant_media_objects a
    on a.organization_id = r.organization_id and 'btmedia://' || a.id::text = lower(r.media_ref)
  where r.provider is null and r.media_ref ~ '^btmedia://[0-9a-fA-F-]{36}$'
), links as materialized (
  -- Media triggers use 'auto' when the same object is referenced repeatedly.
  select distinct organization_id, asset_id, resource_type, resource_id
  from public.tenant_media_links
), coverage as (
  select count(h.organization_id) owned_hosted_refs,
         count(*) filter (where h.organization_id is null) tenantless_hosted_refs,
         count(*) filter (where h.organization_id is not null and
           (l.asset_id is null or h.status not in ('ready','legacy'))) unresolved_owned_refs
  from hosted h
  left join links l using (organization_id,asset_id,resource_type,resource_id)
), registry as (
  select count(*) unlinked_registry_assets
  from public.tenant_media_objects a
  where a.status in ('ready','legacy')
    and not exists (select from links l where l.asset_id=a.id and l.organization_id=a.organization_id)
), inventory as (
  select count(*) unregistered_objects,
         count(*) filter (where not exists (
           select from q where q.provider='supabase' and q.bucket=o.bucket_id and q.object_key=o.name
         )) unregistered_outside_quarantine
  from storage.objects o
  where o.bucket_id in ('photos','documents')
    and not exists (
      select from public.tenant_media_objects a
      where a.provider='supabase' and a.bucket=o.bucket_id and a.object_key=o.name and a.status<>'deleted'
    )
), r2_names as (
  select bucket, regexp_replace(object_key,'^.*/','') basename,
         count(*) filter (where status in ('ready','legacy')) active_names,
         count(*) filter (where status='deleted') deleted_names
  from public.tenant_media_objects where provider='r2'
  group by 1,2
), raw_objects as (
  select q.id, q.bucket, o.id is not null present,
         lower(trim(both '"' from o.metadata->>'eTag')) tag,
         case when o.metadata->>'size' ~ '^[0-9]{1,18}$'
              then (o.metadata->>'size')::bigint end bytes,
         coalesce(n.active_names,0) active_names, coalesce(n.deleted_names,0) deleted_names
  from q
  left join storage.objects o on o.bucket_id=q.bucket and o.name=q.object_key
  left join r2_names n on n.bucket=q.bucket and n.basename=regexp_replace(q.object_key,'^.*/','')
  where q.provider='supabase'
), tagged as (
  select *, present and coalesce(tag ~ '^[0-9a-f]{32}$',false) and coalesce(bytes>0,false) comparable
  from raw_objects
), ranked as (
  select *, count(*) over g group_size, count(*) filter (where active_names=1) over g named_peers
  from tagged window g as (partition by bucket,tag,bytes)
), classified as (
  select *, case
    when not present then 'absent'
    when active_names>1 then 'ambiguous_name'
    when active_names=1 then 'same_name'
    when comparable and named_peers>0 then 'similar_metadata'
    else 'unmatched'
  end category
  from ranked
), totals as (
  select count(*) supabase_rows,
         count(*) filter (where category='absent') missing_objects,
         count(*) filter (where category='ambiguous_name') ambiguous_names,
         count(*) filter (where category='same_name') same_names,
         count(*) filter (where category='similar_metadata') similar_metadata,
         count(*) filter (where category='unmatched') unmatched,
         count(*) filter (where category='unmatched' and bucket='photos') unmatched_photos,
         count(*) filter (where category='unmatched' and bucket='documents') unmatched_documents,
         count(*) filter (where category='unmatched' and deleted_names>0) unmatched_with_deleted_name,
         count(*) filter (where bytes=0) empty_objects,
         count(*) filter (where comparable and group_size>1) repeated_metadata_rows,
         count(distinct (bucket,tag,bytes)) filter (where comparable and group_size>1) repeated_metadata_groups
  from classified
), quarantine as (
  select count(*) unresolved_rows,
         count(*) filter (where q.provider='r2') r2_rows,
         count(*) filter (where exists (
           select from refs r where r.organization_id is not null
           and (q.provider,q.bucket,q.object_key)=(r.provider,r.bucket,r.object_key)
         )) exact_owned_url_matches,
         count(*) filter (where exists (
           select from public.tenant_media_objects a
           where (a.provider,a.bucket,a.object_key)=(q.provider,q.bucket,q.object_key)
         )) exact_registry_matches,
         count(*) filter (where q.provider='r2' and q.resource_type='site_plans' and q.slot='uri'
           and exists (
             select from public.site_plans p
             where p.id::text=q.resource_id and p.uri=q.media_ref and p.organization_id is null
               and not exists (select from public.chantiers c where c.id=p.chantier_id)
           )) tenantless_plans_without_site
  from q
), preparation as (
  select count(*) plan_sources,
         count(distinct m.id) filter (where m.provider='r2') distinct_r2_plan_assets,
         count(*) filter (where m.id is null) plan_sources_without_owned_asset,
         count(*) filter (where exists (
           select from q
           where (q.provider,q.bucket,q.object_key)=(m.provider,m.bucket,m.object_key)
             or (q.resource_type='site_plans' and q.resource_id=s.plan::text)
         )) plan_sources_in_quarantine
  from private.plan_preparation_sources s
  left join public.tenant_media_objects m on m.id=s.asset and m.organization_id=s.org
), privacy as (
  select count(*) filter (where not b.public) private_buckets,
         public.private_media_storage_enforced() private_mode,
         has_table_privilege('anon','private.media_cutover_quarantine','SELECT')
           or has_table_privilege('authenticated','private.media_cutover_quarantine','SELECT') client_can_read_quarantine
  from storage.buckets b where b.id in ('photos','documents')
)
select * from coverage cross join registry cross join inventory cross join totals
  cross join quarantine cross join preparation cross join privacy;
