-- One thousandth of a percentage point on the displayed sheet.
set local lock_timeout = '3s';
set local statement_timeout = '30s';

do $coordinates$
declare
  before_positions jsonb;
begin
  lock table public.reserves in access exclusive mode;
  select jsonb_agg(jsonb_build_array(id, plan_id, plan_number, plan_x, plan_y) order by id)
    into before_positions from public.reserves;
  alter table public.reserves
    alter column plan_x type numeric(6,3) using plan_x::numeric(6,3),
    alter column plan_y type numeric(6,3) using plan_y::numeric(6,3),
    add constraint reserve_page_x check (plan_x between 0 and 100),
    add constraint reserve_page_y check (plan_y between 0 and 100);
  if before_positions is distinct from
    (select jsonb_agg(jsonb_build_array(id, plan_id, plan_number, plan_x, plan_y) order by id) from public.reserves)
    then raise exception 'Changed reserve positions'; end if;
end;
$coordinates$;

-- Change only the coordinate conversions in the existing write paths.
-- Guard each replacement against schema drift so an older RPC cannot
-- silently truncate values. CREATE OR REPLACE keeps owners and grants.
do $upgrade$
declare
  fn regprocedure;
  ddl text;
  src text;
  dst text;
begin
  for fn in select unnest(array[
    'public.apply_reserve_patch(text,text,text,bigint,jsonb)'::regprocedure,
    'public.create_reserve_with_photos_unconditional_v1(jsonb,jsonb)'::regprocedure,
    'private.write_video_reserves()'::regprocedure
  ]) loop
    ddl := pg_get_functiondef(fn);
    for src,dst in select old_value,new_value from (values
      ('apply_reserve_patch', $old$v_plan_x integer;$old$,
        $new$v_plan_x numeric;$new$),
      ('apply_reserve_patch', $old$((p_patch->>'plan_x') ~ '^-?[0-9]+$')$old$,
        $new$(case when (p_patch->>'plan_x') ~ '^[0-9]{1,3}([.][0-9]{1,20})?$'
      then (p_patch->>'plan_x')::numeric between 0 and 100 else false end)$new$),
      ('apply_reserve_patch', $old$(p_patch->>'plan_x')::integer$old$,
        $new$(p_patch->>'plan_x')::numeric$new$),
      ('create_reserve_with_photos_unconditional_v1', $old$NULLIF(p_reserve->>'plan_x', '')::integer$old$,
        $new$NULLIF(p_reserve->>'plan_x', '')::numeric$new$),
      ('write_video_reserves', $old$round((item->>'x')::numeric)::integer$old$,
        $new$round((item->>'x')::numeric,3)$new$),
      ('apply_reserve_patch', $old$v_plan_y integer;$old$,
        $new$v_plan_y numeric;$new$),
      ('apply_reserve_patch', $old$((p_patch->>'plan_y') ~ '^-?[0-9]+$')$old$,
        $new$(case when (p_patch->>'plan_y') ~ '^[0-9]{1,3}([.][0-9]{1,20})?$'
      then (p_patch->>'plan_y')::numeric between 0 and 100 else false end)$new$),
      ('apply_reserve_patch', $old$(p_patch->>'plan_y')::integer$old$,
        $new$(p_patch->>'plan_y')::numeric$new$),
      ('create_reserve_with_photos_unconditional_v1', $old$NULLIF(p_reserve->>'plan_y', '')::integer$old$,
        $new$NULLIF(p_reserve->>'plan_y', '')::numeric$new$),
      ('write_video_reserves', $old$round((item->>'y')::numeric)::integer$old$,
        $new$round((item->>'y')::numeric,3)$new$)
    ) as edits(routine,old_value,new_value)
    where routine = (select proname from pg_proc where oid = fn)
    loop
      if strpos(ddl,src)=0 then raise exception 'Unexpected coordinate expression in %',fn; end if;
      ddl := replace(ddl,src,dst);
    end loop;
    execute ddl;
  end loop;
end;
$upgrade$;

-- Keep one unambiguous PostgREST signature for both generations of
-- clients. Preserve the integer implementation privately for rollback.
alter function public.apply_web_reserve_pin(uuid,text,text,uuid,integer,integer)
  rename to apply_web_reserve_pin_integer_v1;
revoke all on function public.apply_web_reserve_pin_integer_v1(uuid,text,text,uuid,integer,integer)
  from public, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.apply_web_reserve_pin(p_organization_id uuid, p_reserve_id text, p_plan_id text, p_operation_id uuid, p_x numeric, p_y numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_actor uuid := auth.uid();
  v_author text;
  v_plan public.site_plans%rowtype;
  v_reserve public.reserves%rowtype;
  v_history jsonb;
begin
  if v_actor is null or p_organization_id is null or
     (public.auth_user_role() is distinct from 'super_admin' and
       (p_organization_id is distinct from public.auth_user_org() or not coalesce(public.auth_user_has_permission('canMovePins'), false))) then
    raise exception 'Déplacement de l’épingle non autorisé.' using errcode = '42501';
  end if;
  if p_operation_id is null or p_x is null or p_y is null or p_x not between 0 and 100 or p_y not between 0 and 100 then
    raise exception 'Coordonnées invalides.' using errcode = '22023';
  end if;

  select p.* into v_plan from public.site_plans p
  where p.id = p_plan_id and p.deleted_at is null
    and coalesce(p.organization_id, (select c.organization_id from public.chantiers c where c.id = p.chantier_id)) = p_organization_id
  for share;
  if not found then raise exception 'Plan inaccessible.' using errcode = '42501'; end if;

  select r.* into v_reserve from public.reserves r
  where r.id = p_reserve_id and r.deleted_at is null
    and coalesce(r.organization_id, (select c.organization_id from public.chantiers c where c.id = r.chantier_id)) = p_organization_id
    and (r.chantier_id is null or r.chantier_id = v_plan.chantier_id)
  for update;
  if not found then raise exception 'Réserve inaccessible depuis ce plan.' using errcode = '42501'; end if;

  v_history := case when jsonb_typeof(v_reserve.history) = 'array' then v_reserve.history else '[]'::jsonb end;
  if v_history @> jsonb_build_array(jsonb_build_object('id', p_operation_id, 'actorId', v_actor)) then
    return to_jsonb(v_reserve);
  end if;
  select coalesce(nullif(btrim(name), ''), nullif(btrim(email), '')) into v_author from public.profiles where id = v_actor;

  update public.reserves r set plan_id = v_plan.id, plan_x = p_x, plan_y = p_y,
    building = coalesce(nullif(v_plan.building, ''), r.building, ''),
    building_id = coalesce(v_plan.building_id, r.building_id),
    level = coalesce(nullif(v_plan.level, ''), r.level, ''),
    level_id = coalesce(v_plan.level_id, r.level_id),
    history = v_history || jsonb_build_array(jsonb_build_object(
      'id', p_operation_id, 'actorId', v_actor, 'author', coalesce(v_author, 'Équipe'),
      'action', 'Épingle déplacée depuis le web', 'createdAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    ))
  where r.id = p_reserve_id returning r.* into v_reserve;
  if not found then raise exception 'Déplacement de l’épingle refusé.' using errcode = '42501'; end if;
  return to_jsonb(v_reserve);
end;
$function$;
revoke all on function public.apply_web_reserve_pin(uuid,text,text,uuid,numeric,numeric) from public, anon;
grant execute on function public.apply_web_reserve_pin(uuid,text,text,uuid,numeric,numeric) to authenticated, service_role;

-- Corrections are per viewer, page and exact asset. Check the original
-- identity and position again on write, after the API's RLS checks.
CREATE OR REPLACE FUNCTION public.plan_review_memory(p_owner uuid, p_org uuid, p_site text, p_plan text, p_asset text, p_page integer, p_version integer DEFAULT NULL::integer, p_review jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    elsif p_review->>'action' in ('confirm','correct','add','reject','link','unlink')
      and jsonb_typeof(p_review->'feature')='object' then
      if p_review->>'action' in ('link','unlink') then
        if p_page<>1 then return jsonb_build_object('code','CONFLICT'); end if;
        perform 1 from public.reserves r where r.organization_id=p_org and r.chantier_id=p_site
          and r.plan_id=p_plan and r.deleted_at is null and r.archived_at is null
          and r.kind is distinct from 'observation' and r.id=p_review#>>'{pin,id}'
          and r.plan_number=(p_review#>>'{pin,number}')::integer and r.plan_number>0
          and r.plan_x=(p_review#>>'{pin,x}')::numeric and r.plan_y=(p_review#>>'{pin,y}')::numeric
          for share;
        if not found then return jsonb_build_object('code','CONFLICT'); end if;
      end if;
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
$function$;
revoke all on function public.plan_review_memory(uuid,uuid,text,text,text,integer,integer,jsonb)
  from public,anon,authenticated;
grant execute on function public.plan_review_memory(uuid,uuid,text,text,text,integer,integer,jsonb) to service_role;
notify pgrst,'reload schema';
