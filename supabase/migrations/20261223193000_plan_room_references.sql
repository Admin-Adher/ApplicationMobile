-- Optional, privately registered reference overlays. No page content,
-- training examples, signed URLs or tenant identifiers ship with the app.
set local lock_timeout = '4s';
set local statement_timeout = '40s';
create table private.plan_room_references (
  organization_id uuid not null,
  chantier_id text not null,
  plan_id text not null,
  asset_id uuid not null,
  page int not null check(page between 1 and 9999),
  source_plan text not null,
  source_asset uuid not null,
  features jsonb not null check (jsonb_typeof(features)='array'
    and jsonb_array_length(features) between 1 and 150 and octet_length(features::text)<=200000),
  primary key (organization_id,chantier_id,plan_id,asset_id,page,source_plan),
  foreign key (organization_id,plan_id) references public.site_plans(organization_id,id) on delete cascade,
  foreign key (organization_id,source_plan) references public.site_plans(organization_id,id) on delete cascade,
  foreign key (organization_id,chantier_id) references public.chantiers(organization_id,id) on delete cascade,
  foreign key (asset_id) references public.tenant_media_objects(id) on delete cascade,
  foreign key (source_asset) references public.tenant_media_objects(id) on delete cascade
);
alter table private.plan_room_references enable row level security;
revoke all on private.plan_room_references from public,anon,authenticated,service_role;

-- The caller authenticates the target PDF and rechecks visibility of
-- each source through the requesting user's site_plans RLS before use.
create function public.plan_room_candidates(p_org uuid,p_site text,p_plan text,p_asset text,p_page int)
returns table(source_plan text,features jsonb)
language sql stable security definer set search_path = '' as $refs$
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
$refs$;
revoke all on function public.plan_room_candidates(uuid,text,text,text,int) from public,anon,authenticated;
grant execute on function public.plan_room_candidates(uuid,text,text,text,int) to service_role;
