-- Only server-generated base pages. Never store user corrections, issues,
-- session information, or signed URLs in these records.
create table private.plan_preparation (
  org uuid not null, site text not null, plan text not null, asset uuid not null,
  source jsonb not null, version int not null default 1,
  ticket uuid, lease uuid, deadline timestamptz, retry_at timestamptz not null default now(),
  attempts int not null default 0, last_error text, finished timestamptz,
  etag text, payload text check (octet_length(payload)<=2600000),
  primary key (org,site,plan)
);
alter table private.plan_preparation enable row level security;
revoke all on private.plan_preparation from public,anon,authenticated,service_role;
create unique index plan_prep_ticket on private.plan_preparation(ticket) where ticket is not null;
create unique index plan_prep_lease on private.plan_preparation(lease) where lease is not null;

-- The file must have exactly one matching, direct registry link. A second
-- plan can refer to the same asset. An archived plan never supplies a page.
create view private.plan_preparation_sources with (security_invoker=true) as
select s.organization_id org,s.chantier_id site,s.id plan,a.id asset,
  jsonb_build_object('ref',s.uri,'uploaded',s.uploaded_at,'revision',s.revision_number,
    'key',a.object_key,'bucket',a.bucket,'provider',a.provider,'etag',a.etag,
    'modified',a.updated_at,'bytes',a.actual_size) source
from public.site_plans s
join public.chantiers c on c.organization_id=s.organization_id and c.id=s.chantier_id and c.deleted_at is null
join public.inspection_projects i on i.organization_id=s.organization_id and i.chantier_id=s.chantier_id and i.enabled
join lateral (
  select m.id,m.object_key,m.bucket,m.provider,m.etag,m.updated_at,m.actual_size,count(*) over() matches
  from public.tenant_media_objects m
  where m.organization_id=s.organization_id and m.status in ('ready','legacy') and m.deleted_at is null
    and m.provider in ('r2','supabase') and nullif(m.object_key,'') is not null
    and exists(select 1 from public.tenant_media_links l where l.organization_id=s.organization_id
      and l.resource_type='site_plans' and l.resource_id=s.id and l.asset_id=m.id)
    and (s.uri='btmedia://'||m.id::text or split_part(s.uri,'?',1)=m.legacy_url or
         regexp_replace(split_part(s.uri,'?',1),'^/?(photos|documents)/','','i')=m.object_key)
) a on a.matches=1
where s.file_type='pdf' and s.deleted_at is null and s.file_deleted_at is null
  and s.replaced_by_plan_id is null and s.is_latest_revision is not false;
revoke all on private.plan_preparation_sources from public,anon,authenticated,service_role;

-- Called after commit, including imports that register the file and link
-- in separate transactions. No extraction or network call in the write path.
create function private.refresh_plan_preparation() returns void
language plpgsql security invoker set search_path='' as $$
begin
  delete from private.plan_preparation j where not exists(
    select 1 from private.plan_preparation_sources s
    where j.org=s.org and j.site=s.site and j.plan=s.plan and j.asset=s.asset
      and j.source=s.source and j.version=1);
  insert into private.plan_preparation(org,site,plan,asset,source)
    select org,site,plan,asset,source from private.plan_preparation_sources
    on conflict do nothing;
end $$;
revoke all on function private.refresh_plan_preparation() from public,anon,authenticated,service_role;

-- Tickets have a short lifetime and authorize one background computation.
-- Only this RPC can turn a ticket into a separate, never transmitted lease.
create function public.server_claim_plan_preparation(p_ticket uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare job private.plan_preparation;
begin
  update private.plan_preparation j set ticket=null,lease=gen_random_uuid(),
      deadline=clock_timestamp()+interval '140 seconds',attempts=j.attempts+1
    where j.ticket=p_ticket and j.deadline>clock_timestamp() and j.payload is null
      and exists(select 1 from private.plan_preparation_sources s where
        (j.org,j.site,j.plan,j.asset,j.source)=(s.org,s.site,s.plan,s.asset,s.source))
    returning j.* into job;
  if not found then return null; end if;
  return jsonb_build_object('lease',job.lease,'provider',job.source->>'provider',
    'bucket',job.source->>'bucket','object_key',job.source->>'key',
    'etag',job.source->>'etag','size',job.source->>'bytes');
end $$;
revoke all on function public.server_claim_plan_preparation(uuid) from public,anon,authenticated;
grant execute on function public.server_claim_plan_preparation(uuid) to service_role;

create function public.server_finish_plan_preparation(p_lease uuid,p_payload text,p_etag text,p_error text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_error is null then
    if coalesce(octet_length(p_payload),0) not between 100 and 2600000
      or coalesce(length(p_etag),0) not between 1 and 200 then return false; end if;
    update private.plan_preparation j set payload=p_payload,etag=p_etag,finished=clock_timestamp(),
        last_error=null,lease=null,deadline=null
      where j.lease=p_lease and j.deadline>clock_timestamp() and j.payload is null and j.version=1
        and exists(select 1 from private.plan_preparation_sources s where
          (j.org,j.site,j.plan,j.asset,j.source)=(s.org,s.site,s.plan,s.asset,s.source));
  else
    update private.plan_preparation set lease=null,deadline=null,last_error=left(p_error,48),
      retry_at=clock_timestamp()+case when attempts>=3 then interval '12 hours'
        else interval '90 seconds' * greatest(attempts,1) end
      where lease=p_lease and payload is null;
  end if;
  return found;
end $$;
revoke all on function public.server_finish_plan_preparation(uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.server_finish_plan_preparation(uuid,text,text,text) to service_role;

-- Preserve the existing caller-RLS check in parallel on the server. No
-- client can call this function. Never attach a page from a different file.
create function public.server_open_prepared_plan(p_actor uuid,p_site text,p_plan text,p_page integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb; prepared jsonb;
begin
  result:=public.server_plan_open(p_actor,p_site,p_plan,p_page);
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
revoke all on function public.server_open_prepared_plan(uuid,text,text,integer) from public,anon,authenticated;
grant execute on function public.server_open_prepared_plan(uuid,text,text,integer) to service_role;

create function public.server_requeue_plan_preparation(p_site text,p_plan text,p_asset uuid,p_old_etag text)
returns void language sql security definer set search_path='' as $$
  update private.plan_preparation set payload=null,etag=null,finished=null,attempts=0,retry_at=now()
    where site=p_site and plan=p_plan and asset=p_asset and etag=p_old_etag
$$;
revoke all on function public.server_requeue_plan_preparation(text,text,uuid,text) from public,anon,authenticated;
grant execute on function public.server_requeue_plan_preparation(text,text,uuid,text) to service_role;
select private.refresh_plan_preparation();
