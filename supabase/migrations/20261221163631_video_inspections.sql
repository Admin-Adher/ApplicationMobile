-- Video capture is off by default. Only the authenticated BuildTrack API can
-- prepare an inspection, grant access to evidence or enable a project.
set local lock_timeout = '4s';
set local statement_timeout = '40s';

create table public.inspection_projects (
  organization_id uuid not null,
  chantier_id text not null,
  enabled boolean not null default false,
  ai_enabled boolean not null default false,
  -- Optional manual assignees only. Never used to grant site access or infer an assignment.
  manual_company_ids text[] not null default '{}',
  primary key (organization_id, chantier_id),
  foreign key (organization_id, chantier_id)
    references public.chantiers(organization_id, id) on delete cascade
);

create table public.inspection_responsibilities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  chantier_id text not null,
  lot_id text not null,
  company_id text not null,
  building text not null default '',
  level text not null default '',
  zone text not null default '',
  responsible text not null default '',
  foreign key (organization_id, chantier_id) references public.chantiers(organization_id,id) on delete cascade,
  foreign key (organization_id, lot_id) references public.lots(organization_id,id) on delete cascade,
  foreign key (organization_id, company_id) references public.companies(organization_id,id) on delete cascade,
  unique (organization_id,chantier_id,lot_id,building,level,zone,company_id)
);
create index inspection_responsibilities_lot_idx on public.inspection_responsibilities(organization_id, lot_id);
create index inspection_responsibilities_company_idx on public.inspection_responsibilities(organization_id, company_id);

create table public.video_inspections (
  id uuid primary key,
  organization_id uuid not null,
  owner_id uuid not null,
  chantier_id text not null,
  plan_id text not null,
  revision text not null default '',
  source_ref text not null,
  status text not null default 'uploading'
    check (status in ('uploading','ready','analyzing','review','failed','committed')),
  start_data jsonb not null,
  items jsonb not null default '[]' check (jsonb_typeof(items) = 'array'),
  frames jsonb not null default '{}' check (jsonb_typeof(frames) = 'object'),
  created_reserves jsonb not null default '[]' check (jsonb_typeof(created_reserves) = 'array'),
  version integer not null default 1 check (version > 0),
  attempts integer not null default 0 check (attempts >= 0),
  error text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '30 days'),
  video_deleted_at timestamptz,
  committed_at timestamptz,
  foreign key (organization_id, chantier_id) references public.chantiers(organization_id,id),
  foreign key (organization_id, plan_id) references public.site_plans(organization_id,id),
  check ((
    jsonb_typeof(start_data) = 'object'
    and (start_data->>'id')::uuid = id
    and start_data->>'planId' = plan_id and start_data->>'revision' = revision
    and (start_data->>'duration')::numeric > 0 and (start_data->>'duration')::numeric <= 90
    and (start_data->>'size')::bigint between 1 and 41943040
    and start_data->>'mime' in ('video/mp4','video/webm','video/quicktime')
    and start_data->>'language' in ('fr','es','en')
    and jsonb_typeof(start_data->'zones') = 'array' and jsonb_array_length(start_data->'zones') > 0
  ) is true)
);
create index video_inspections_owner_plan_idx on public.video_inspections(organization_id, plan_id, owner_id, created_at desc);
create index video_inspections_project_idx on public.video_inspections(organization_id, chantier_id);
create index video_inspections_expiration_idx on public.video_inspections(expires_at) where video_deleted_at is null;

alter table public.inspection_projects enable row level security;
alter table public.inspection_responsibilities enable row level security;
alter table public.video_inspections enable row level security;
revoke all on public.inspection_projects, public.inspection_responsibilities, public.video_inspections
  from public, anon, authenticated, service_role;
grant select,insert,update,delete on public.inspection_projects, public.inspection_responsibilities,
  public.video_inspections to service_role;

-- No client may list other recordings, overwrite a signed upload or bypass a
-- project's opt-in through an unrelated permissive policy on storage.objects.
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
  values ('inspection-videos','inspection-videos',false,41943040,array['video/mp4','video/webm','video/quicktime']);
create policy inspection_videos_server_only on storage.objects as restrictive
  for all to authenticated, anon
  using (bucket_id is distinct from 'inspection-videos')
  with check (bucket_id is distinct from 'inspection-videos');

-- Upload starts are metered per UTC hour. Analysis is metered per UTC day.
-- One counter per organization/action. A conditional upsert serializes the
-- last available slot without racing a separate SELECT against a subsequent UPDATE.
create table private.inspection_quota (
  organization_id uuid not null,
  action text not null check (action in ('start','analyze')),
  window_start timestamptz not null,
  used integer not null check (used > 0),
  primary key (organization_id, action)
);
alter table private.inspection_quota enable row level security;
revoke all on private.inspection_quota from public, anon, authenticated, service_role;

create function public.claim_inspection_quota(p_organization_id uuid,p_action text,p_limit integer)
returns boolean language plpgsql security definer set search_path = ''
as $quota$
declare
  bucket timestamptz := date_trunc(
    case when p_action='analyze' then 'day' else 'hour' end, statement_timestamp(), 'UTC'
  );
begin
  if p_limit is null or p_limit < 1 then return false; end if;
  insert into private.inspection_quota as q (organization_id, action, window_start, used)
    values (p_organization_id, p_action, bucket, 1)
    on conflict (organization_id, action) do update
      set window_start = excluded.window_start,
          used = case when q.window_start < excluded.window_start then 1 else q.used+1 end
      where q.window_start < excluded.window_start
        or (q.window_start = excluded.window_start and q.used < p_limit);
  return found;
end
$quota$;
revoke all on function public.claim_inspection_quota(uuid,text,integer) from public, anon, authenticated;
grant execute on function public.claim_inspection_quota(uuid,text,integer) to service_role;

-- The only project setting exposed to a member is whether their own project
-- is enabled. Project, plan and reserve operations below remain subject to RLS.
create function private.inspection_project_enabled(p_chantier_id text)
returns boolean language sql stable security definer set search_path = ''
as $enabled$
  select auth.uid() is not null and exists (
    select 1 from public.inspection_projects i
    where i.organization_id = public.auth_user_org() and i.chantier_id = p_chantier_id and i.enabled
  )
$enabled$;
revoke all on function private.inspection_project_enabled(text) from public, anon, service_role;
grant execute on function private.inspection_project_enabled(text) to authenticated;

create function public.can_create_video_inspection(p_plan_id text)
returns boolean language sql stable security invoker set search_path = ''
as $can$
  select auth.uid() is not null and exists (
    select 1
    from public.site_plans p
      join public.chantiers c on c.organization_id=p.organization_id and c.id=p.chantier_id
    where p.id=p_plan_id and p.organization_id=public.auth_user_org()
      and public.auth_has_active_membership(p.organization_id)
      and public.auth_user_role() in ('super_admin','admin','conducteur','chef_equipe')
      and public.auth_user_has_permission('canCreate')
      and public.chantier_visible_to_current_user(c.organization_id,c.company_ids)
      and c.deleted_at is null and p.deleted_at is null and p.file_deleted_at is null
      and p.replaced_by_plan_id is null and p.is_latest_revision is not false
      and p.file_type in ('pdf','image') and nullif(btrim(p.uri),'') is not null
      and private.inspection_project_enabled(c.id)
  )
$can$;
revoke all on function public.can_create_video_inspection(text) from public, anon, service_role;
grant execute on function public.can_create_video_inspection(text) to authenticated;

-- Preserve the source document, captured location and its revision. An owner
-- may consent to analysis later. Erasing a recording must not erase a receipt.
create function private.protect_video_inspection()
returns trigger language plpgsql security invoker set search_path = ''
as $protect$
begin
  if tg_op='INSERT' then
    -- A replacement can keep the same plan id and revision. Pin its private
    -- registry reference independently of anything supplied by the device.
    select p.uri into new.source_ref from public.site_plans p
      where p.id=new.plan_id and p.organization_id=new.organization_id
        and p.chantier_id=new.chantier_id and p.deleted_at is null and p.file_deleted_at is null
        and coalesce(nullif(btrim(p.revision_code),''),nullif(p.revision_number,0)::text,'')=new.revision
      for share;
    if not found or nullif(btrim(new.source_ref),'') is null then
      raise exception 'inspection_plan_changed' using errcode='P0001';
    end if;
    return new;
  end if;
  if tg_op='DELETE' then
    if old.status='committed' then raise exception 'inspection_already_committed' using errcode='23514'; end if;
    return old;
  end if;
  if row(new.id,new.organization_id,new.owner_id,new.chantier_id,new.plan_id,new.revision,new.source_ref,new.created_at,new.start_data - 'allowAI')
     is distinct from row(old.id,old.organization_id,old.owner_id,old.chantier_id,old.plan_id,old.revision,old.source_ref,old.created_at,old.start_data - 'allowAI')
    or (old.status='committed' and
        (to_jsonb(old) - array['video_deleted_at','updated_at']) is distinct from
        (to_jsonb(new) - array['video_deleted_at','updated_at'])) then
    raise exception 'inspection_immutable' using errcode='23514';
  end if;
  return new;
end
$protect$;
revoke all on function private.protect_video_inspection() from public, anon, authenticated, service_role;
create trigger protect_video_inspection before insert or update or delete on public.video_inspections
  for each row execute function private.protect_video_inspection();

-- Insert-only receipts are in a non-API schema. This lets the reserve and photo
-- writes run as the authenticated caller, without granting that caller any
-- access to the private drafts, storage registry, project rules or AI settings.
create table private.video_inspection_receipts (
  inspection_id uuid primary key references public.video_inspections(id),
  source_version integer not null,
  owner_id uuid not null,
  organization_id uuid not null,
  plan_id text not null,
  previous_items jsonb not null,
  confirmed_items jsonb not null,
  created_reserves jsonb not null,
  recorded_at timestamptz not null default now()
);
alter table private.video_inspection_receipts enable row level security;
revoke all on private.video_inspection_receipts from public, anon, authenticated, service_role;
grant insert (inspection_id, source_version, confirmed_items), select (inspection_id, created_reserves)
  on private.video_inspection_receipts to authenticated;
create policy insert_inspection_receipt on private.video_inspection_receipts for insert to authenticated
  with check (owner_id=(select auth.uid()) and organization_id=(select public.auth_user_org())
              and public.can_create_video_inspection(plan_id));
create policy read_inspection_receipt on private.video_inspection_receipts for select to authenticated
  using (owner_id=(select auth.uid()) and organization_id=(select public.auth_user_org())
         and public.can_create_video_inspection(plan_id));

-- Trigger 1 runs only on the private insert. Lock before looking at status.
-- A simultaneous retry blocks until the winner commits, then inserts nothing.
create function private.lock_video_inspection()
returns trigger language plpgsql security definer set search_path = ''
as $lock$
declare
  draft public.video_inspections%rowtype;
  project_companies jsonb;
  manual_companies text[];
  item jsonb;
  item_id text;
  photo_ref text;
begin
  select * into draft from public.video_inspections v
    where v.id=new.inspection_id and v.owner_id=auth.uid() and v.organization_id=public.auth_user_org()
    for update;
  if not found or auth.uid() is null or public.auth_user_has_permission('canCreate') is not true then
    raise exception 'inspection_forbidden' using errcode='42501';
  end if;
  if draft.status='committed' then return null; end if;
  if draft.version is distinct from new.source_version or draft.status <> 'review'
     or draft.video_deleted_at is not null or draft.expires_at <= now() then
    raise exception 'inspection_version_conflict' using errcode='P0001';
  end if;

  -- Pin the opt-in, exact plan index and project while saving. The next
  -- trigger also checks their visibility with the caller's normal RLS.
  select c.company_ids, i.manual_company_ids into project_companies, manual_companies
    from public.inspection_projects i
    join public.chantiers c on c.organization_id=i.organization_id and c.id=i.chantier_id
    join public.site_plans p on p.organization_id=i.organization_id and p.chantier_id=i.chantier_id
    where i.enabled and i.organization_id=draft.organization_id and i.chantier_id=draft.chantier_id
      and p.id=draft.plan_id and p.uri=draft.source_ref
      and coalesce(nullif(btrim(p.revision_code),''), nullif(p.revision_number,0)::text,'')=draft.revision
    for share of i,c,p;
  if not found then raise exception 'inspection_plan_changed' using errcode='P0001'; end if;

  if jsonb_typeof(new.confirmed_items) is distinct from 'array'
     or jsonb_array_length(new.confirmed_items) not between 1 and 20
     or octet_length(new.confirmed_items::text) > 1600000 then
    raise exception 'inspection_invalid_batch' using errcode='22023';
  end if;
  if (select count(distinct value->>'id') from jsonb_array_elements(new.confirmed_items))
     <> jsonb_array_length(new.confirmed_items) then
    raise exception 'inspection_duplicate_item' using errcode='22023';
  end if;

  for item in select value from jsonb_array_elements(new.confirmed_items) loop
    item_id := item->>'id';
    photo_ref := draft.frames->>item_id;
    if (
      jsonb_typeof(item)='object'
      and item_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      and item @> '{"confirmed":true,"selected":true}'
      and jsonb_typeof(item->'at')='number' and (item->>'at')::numeric between 0 and (draft.start_data->>'duration')::numeric
      and jsonb_typeof(item->'x')='number' and (item->>'x')::numeric between 0 and 100
      and jsonb_typeof(item->'y')='number' and (item->>'y')::numeric between 0 and 100
      and item->>'priority' in ('low','medium','high','critical')
      and jsonb_typeof(item->'title')='string' and length(btrim(item->>'title')) between 1 and 150
      and jsonb_typeof(item->'description')='string' and length(btrim(item->>'description')) between 1 and 1500
      and jsonb_typeof(item->'companyId')='string' and length(btrim(item->>'companyId')) between 1 and 255
      and length(coalesce(item->>'lotId','')) <= 255
      and length(coalesce(item->>'zone','')) <= 120 and length(coalesce(item->>'trade','')) <= 120
      and length(coalesce(item->>'responsible','')) <= 120 and length(coalesce(item->>'action','')) <= 600
      and (coalesce(item->>'deadline','')='' or ((item->>'deadline') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        and to_char((item->>'deadline')::date,'YYYY-MM-DD')=item->>'deadline'))
      and (item - 'photoRef')::text !~* '(btmedia://|https?://)'
    ) is not true then
      raise exception 'inspection_invalid_item' using errcode='22023';
    end if;
    -- The allowlist only supplements the normal project selection. The
    -- following invoker trigger still has to resolve the chosen id via RLS.
    if (project_companies is null or project_companies='[]'::jsonb
        or project_companies @> jsonb_build_array(item->>'companyId')
        or (item->>'companyId') = any(manual_companies)) is not true then
      raise exception 'inspection_company_unavailable' using errcode='42501';
    end if;
    if (photo_ref = item->>'photoRef' and photo_ref ~ '^btmedia://[a-f0-9-]{36}$') is not true then
      raise exception 'inspection_frame_missing' using errcode='22023';
    end if;
    perform 1 from public.tenant_media_objects m
      where m.id = substr(photo_ref,11)::uuid and m.organization_id=draft.organization_id
        and m.owner_user_id=draft.owner_id and m.bucket='photos' and m.provider='supabase'
        and m.status='ready' and m.content_type='image/jpeg'
        and m.actual_size between 1 and 1572864 and m.deleted_at is null
      for share;
    if not found then raise exception 'inspection_frame_unavailable' using errcode='42501'; end if;
  end loop;
  new.owner_id := draft.owner_id;
  new.organization_id := draft.organization_id;
  new.plan_id := draft.plan_id;
  new.previous_items := draft.items;
  return new;
end
$lock$;

-- Trigger 2 deliberately stays SECURITY INVOKER. The normal reserve RPC
-- checks tenant RLS, creates gallery entries and allocates permanent numbers.
create function private.write_video_reserves()
returns trigger language plpgsql security invoker set search_path = ''
as $write$
declare
  plan public.site_plans%rowtype;
  actor_name text;
  company_name text;
  item jsonb;
  lot_id_text text;
  id_prefix text;
  reserve_id text;
  photo_id text;
  shot jsonb;
  saved public.reserves%rowtype;
  stamp text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  revision text;
begin
  if public.can_create_video_inspection(new.plan_id) is not true then
    raise exception 'inspection_forbidden' using errcode='42501';
  end if;
  select * into strict plan from public.site_plans p
    where p.id=new.plan_id and p.organization_id=new.organization_id;
  select p.name into actor_name from public.profiles p where p.id=auth.uid();
  actor_name := coalesce(nullif(btrim(actor_name),''),'BuildTrack');
  revision := coalesce(nullif(btrim(plan.revision_code),''),nullif(plan.revision_number,0)::text,'');
  new.created_reserves := '[]'::jsonb;

  for item in select value from jsonb_array_elements(new.confirmed_items) loop
    -- The API accepts company ids. The existing reserve and subcontractor
    -- visibility contract stores the resolved company NAME.
    select c.name into company_name from public.companies c
      where c.organization_id=new.organization_id and c.id=item->>'companyId';
    if nullif(btrim(company_name),'') is null then
      raise exception 'inspection_company_unavailable' using errcode='42501';
    end if;
    if company_name ~* '(btmedia://|https?://)' or exists (
      select 1 from public.companies c where c.organization_id=new.organization_id
        and c.name=company_name and c.id<>item->>'companyId'
    ) then raise exception 'inspection_company_ambiguous' using errcode='22023'; end if;

    lot_id_text := nullif(item->>'lotId','');
    id_prefix := null;
    if lot_id_text is not null then
      select left(regexp_replace(upper(l.code),'[^A-Z0-9]','','g'),4) into id_prefix
      from public.lots l where l.organization_id=new.organization_id and l.id=lot_id_text
        and l.chantier_id=plan.chantier_id;
      if not found then raise exception 'inspection_lot_unavailable' using errcode='42501'; end if;
    end if;
    reserve_id := coalesce(nullif(id_prefix,''),'RSV') || '-V' || upper(left(replace(gen_random_uuid()::text,'-',''),16));
    photo_id := 'PHOTO-' || replace(gen_random_uuid()::text,'-','');
    shot := jsonb_build_object(
      'id',photo_id,'uri',item->>'photoRef','kind','defect','takenAt',stamp,
      'takenBy',actor_name,'name',btrim(item->>'title'),'annotations','[]'::jsonb
    );
    saved := public.create_reserve_with_photos(
      jsonb_build_object(
        'id',reserve_id,'organization_id',new.organization_id,'chantier_id',plan.chantier_id,
        'plan_id',plan.id,'building',plan.building,'building_id',plan.building_id,
        'level',plan.level,'level_id',plan.level_id,'zone',item->>'zone',
        'plan_x',round((item->>'x')::numeric)::integer,'plan_y',round((item->>'y')::numeric)::integer,
        'title',btrim(item->>'title'),
        'description',concat_ws(E'\n',btrim(item->>'description'),nullif(btrim(item->>'action'),'')),
        'priority',item->>'priority','status','open','kind','reserve','created_at',left(stamp,10),
        'deadline',nullif(item->>'deadline',''),'responsable_nom',nullif(item->>'responsible',''),
        'company',company_name,'companies',jsonb_build_array(company_name),'lot_id',lot_id_text,
        'photo_uri',item->>'photoRef','photos',jsonb_build_array(shot),
        'history',jsonb_build_array(jsonb_build_object(
          'id',gen_random_uuid(),'author',actor_name,'createdAt',stamp,'action','Réserve créée après inspection vidéo',
          'inspectionId',new.inspection_id,'itemId',item->>'id','videoAt',item->'at',
          'planRevision',revision,'trade',item->>'trade'
        ))
      ),
      jsonb_build_array(jsonb_build_object(
        'id',photo_id,'uri',item->>'photoRef','taken_at',stamp,'taken_by',actor_name,
        'comment',btrim(item->>'title'),'color_code','#003082'
      ))
    );
    if saved.plan_number is null or saved.organization_id is distinct from new.organization_id
       or saved.plan_id is distinct from plan.id or saved.photo_uri is distinct from item->>'photoRef'
       or saved.id is distinct from reserve_id then
      raise exception 'inspection_insert_incomplete' using errcode='P0001';
    end if;
    new.created_reserves := new.created_reserves || jsonb_build_array(
      jsonb_build_object('id',saved.id,'number',saved.plan_number,'itemId',item->>'id')
    );
  end loop;
  return new;
end
$write$;

-- Trigger 3 seals the server record in the same transaction. An exception on
-- any item rolls back the entire batch, photos and allocated plan numbers.
create function private.seal_video_inspection()
returns trigger language plpgsql security definer set search_path = ''
as $seal$
begin
  update public.video_inspections set
    status='committed', committed_at=now(), updated_at=now(), version=version+1,
    items=new.confirmed_items, created_reserves=new.created_reserves, error=''
  where id=new.inspection_id and organization_id=new.organization_id and owner_id=auth.uid()
    and version=new.source_version and status='review';
  if not found then raise exception 'inspection_version_conflict' using errcode='P0001'; end if;
  return new;
end
$seal$;

revoke all on function private.lock_video_inspection(), private.write_video_reserves(), private.seal_video_inspection()
  from public, anon, authenticated, service_role;
-- BEFORE triggers run in name order.
create trigger a_lock_inspection before insert on private.video_inspection_receipts
  for each row execute function private.lock_video_inspection();
create trigger b_create_reserves before insert on private.video_inspection_receipts
  for each row execute function private.write_video_reserves();
create trigger c_seal_inspection after insert on private.video_inspection_receipts
  for each row execute function private.seal_video_inspection();

create function public.commit_video_inspection(p_id uuid,p_version integer,p_items jsonb)
returns jsonb language plpgsql security invoker set search_path = ''
as $commit$
declare
  receipts jsonb;
  replayed boolean;
begin
  if auth.uid() is null then raise exception 'inspection_forbidden' using errcode='42501'; end if;
  insert into private.video_inspection_receipts(inspection_id,source_version,confirmed_items)
    values (p_id,p_version,p_items)
    returning created_reserves into receipts;
  replayed := not found;
  if replayed then
    select r.created_reserves into receipts from private.video_inspection_receipts r where r.inspection_id=p_id;
    if not found then raise exception 'inspection_forbidden' using errcode='42501'; end if;
  end if;
  return jsonb_build_object('created',receipts,'replayed',replayed);
end
$commit$;
revoke all on function public.commit_video_inspection(uuid,integer,jsonb) from public, anon, service_role;
grant execute on function public.commit_video_inspection(uuid,integer,jsonb) to authenticated;
notify pgrst, 'reload schema';
