-- Per-user, per-revision corrections. Only the authenticated application
-- server can call the function, after checking site access and current asset.
set local lock_timeout = '4s';
set local statement_timeout = '40s';
create table private.plan_reviews (
  owner_id uuid not null references auth.users(id) on delete cascade,
  organization_id uuid not null,
  chantier_id text not null,
  plan_id text not null,
  asset_id text not null,
  page int not null check(page between 1 and 9999),
  version int not null check(version>0),
  revisions jsonb not null check(jsonb_typeof(revisions)='array'
    and jsonb_array_length(revisions)<=1000 and octet_length(revisions::text)<=2000000),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (owner_id,organization_id,chantier_id,plan_id,asset_id,page),
  foreign key (organization_id,plan_id) references public.site_plans(organization_id,id) on delete cascade,
  foreign key (organization_id,chantier_id) references public.chantiers(organization_id,id) on delete cascade
);
create index plan_reviews_project on private.plan_reviews(organization_id,chantier_id,plan_id);
alter table private.plan_reviews enable row level security;
revoke all on private.plan_reviews from public,anon,authenticated,service_role;

create function public.plan_review_memory(p_owner uuid,p_org uuid,p_site text,p_plan text,p_asset text,
  p_page int,p_version int default null,p_review jsonb default null)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $memory$
declare
  current_ver int;
  changes jsonb;
  scale jsonb;
begin
  if p_page is null or p_page not between 1 and 9999 or coalesce(p_asset,'')=''
    or (p_version is null)<>(p_review is null) then
    raise exception 'invalid scope' using errcode='22023';
  end if;
  -- Only reuse a calibration recorded for this exact PDF. Progress uses
  -- a 1000-unit-wide drawing with a proportional display height.
  select sp.document->'calibrations'->(p_plan||':'||p_page::text) into scale
    from public.site_plans pl left join public.site_plan_progress sp
      on sp.organization_id=pl.organization_id and sp.plan_id=pl.id and sp.source_ref=pl.uri
    where pl.id=p_plan and pl.chantier_id=p_site and pl.organization_id=p_org
      and pl.deleted_at is null and pl.file_deleted_at is null and pl.replaced_by_plan_id is null
      and pl.is_latest_revision is not false;
  if not found then return jsonb_build_object('code','FORBIDDEN'); end if;

  select r.version,r.revisions into current_ver,changes from private.plan_reviews r
    where r.owner_id=p_owner and r.organization_id=p_org and r.chantier_id=p_site
      and r.plan_id=p_plan and r.asset_id=p_asset and r.page=p_page;
  current_ver:=coalesce(current_ver,0);
  changes:=coalesce(changes,'[]'::jsonb);
  if p_review is not null then
    if current_ver<>p_version then return jsonb_build_object('code','CONFLICT'); end if;
    if p_review->>'action'='undo' then
      if jsonb_array_length(changes)=0 then return jsonb_build_object('code','CONFLICT'); end if;
      changes:=changes - (jsonb_array_length(changes)-1);
    elsif p_review->>'action' in ('confirm','correct','add','reject')
      and jsonb_typeof(p_review->'feature')='object' then
      changes:=changes || jsonb_build_array(p_review);
      if jsonb_array_length(changes)>1000 or octet_length(changes::text)>2000000 then
        return jsonb_build_object('code','TOO_LARGE');
      end if;
    else raise exception 'invalid action' using errcode='22023';
    end if;
    if current_ver=0 then
      insert into private.plan_reviews(owner_id,organization_id,chantier_id,plan_id,asset_id,page,version,revisions)
        values(p_owner,p_org,p_site,p_plan,p_asset,p_page,1,changes) on conflict do nothing;
    else
      update private.plan_reviews r set revisions=changes,version=current_ver+1,updated_at=clock_timestamp()
        where r.owner_id=p_owner and r.organization_id=p_org and r.chantier_id=p_site and r.plan_id=p_plan
          and r.asset_id=p_asset and r.page=p_page and r.version=current_ver;
    end if;
    if not found then return jsonb_build_object('code','CONFLICT'); end if;
    current_ver:=current_ver+1;
  end if;
  return jsonb_strip_nulls(jsonb_build_object('version',current_ver,'revisions',changes,
    'metersPerWidth',case when jsonb_typeof(scale)='number' and scale::numeric>0 then scale::numeric*1000 end));
end;
$memory$;
revoke all on function public.plan_review_memory(uuid,uuid,text,text,text,int,int,jsonb) from public,anon,authenticated;
grant execute on function public.plan_review_memory(uuid,uuid,text,text,text,int,int,jsonb) to service_role;
