-- Additive, no rewrite of plans, history or offline operation IDs.
-- A saved range is a fraction of path length, unaffected by screen zoom.
create or replace function private.check_duct_ranges(p_work jsonb) returns void
language plpgsql immutable set search_path = '' as $$
declare
  spans jsonb := nullif(p_work->'ductRanges','null'::jsonb);
  flag jsonb := nullif(p_work->'duct','null'::jsonb);
  width_hint jsonb := nullif(p_work->'ductWidth','null'::jsonb);
  part jsonb;
  prev numeric := 0;
  covered numeric := 0;
  expected numeric;
begin
  if flag is null and width_hint is null and spans is null then return; end if;
  if p_work->>'kind' is distinct from 'line' or
     (flag is not null and jsonb_typeof(flag) <> 'boolean') or
     (width_hint is not null and (jsonb_typeof(width_hint) <> 'number' or (width_hint::text)::numeric not between 0.1 and 150)) then
    raise exception 'Tracé ou largeur de gaine invalide' using errcode='22023';
  end if;
  if spans is null then return; end if;
  if nullif(p_work->'mep','null'::jsonb) is not null or jsonb_typeof(spans)<>'array' or jsonb_array_length(spans)>500 then
    raise exception 'Portions de tracé invalides' using errcode='22023';
  end if;
  for part in select value from jsonb_array_elements(spans) loop
    if jsonb_typeof(part)<>'array' or jsonb_array_length(part)<>2 or
       jsonb_typeof(part->0) is distinct from 'number' or jsonb_typeof(part->1) is distinct from 'number' or
       (part->>0)::numeric < prev or (part->>1)::numeric > 1 or (part->>0)::numeric >= (part->>1)::numeric then
      raise exception 'Portions superposées ou invalides' using errcode='22023';
    end if;
    prev := (part->>1)::numeric;
    covered := covered + prev - (part->>0)::numeric;
  end loop;
  expected := case p_work->>'status' when 'todo' then 0 when 'progress' then coalesce((p_work->>'progressPercent')::numeric,50)/100 else 1 end;
  if abs(covered-expected)>0.00000001 or (p_work->>'status'<>'progress' and abs((p_work->>'progressPercent')::numeric/100-expected)>0.00000001) then
    raise exception 'Pourcentage incohérent avec le tracé' using errcode='22023';
  end if;
end $$;
revoke all on function private.check_duct_ranges(jsonb) from public, anon, authenticated;

-- Keep the existing RPC owner, search_path, grants and authorisation checks.
-- Only editors may change classification/width. Own-work permissions extend
-- to the portions of the same company's unlocked lines, as for MEP portions.
do $upgrade$
declare
  body text:=pg_get_functiondef('public.apply_plan_progress(uuid,text,text,jsonb)'::regprocedure);
  fields text:=$a$'priceBasis','progressPercent','mep','blockers','executedRanges'$a$;
  own_fields text:=$a$'status','note','progressPercent','blockers','executedRanges'$a$;
  own_guard text:=$a$'status','note','progressPercent','executedRanges'$a$;
  anchor text:='perform private.validate_mep_work(v_next,v_old,v_org,v_plan.chantier_id,p_plan_id,p_operation_id);';
begin
  if strpos(body,'perform private.check_duct_ranges(v_next);')>0 then return; end if;
  if strpos(body,fields)=0 or strpos(body,own_fields)=0 or strpos(body,own_guard)=0 or strpos(body,anchor)=0 then
    raise exception 'Unexpected apply_plan_progress contract';
  end if;
  body:=replace(body,fields,fields||$a$,'duct','ductWidth','ductRanges'$a$);
  body:=replace(body,own_fields,own_fields||$a$,'ductRanges'$a$);
  body:=replace(body,own_guard,own_guard||$a$,'ductRanges'$a$);
  body:=replace(body,anchor,'perform private.check_duct_ranges(v_next);'||chr(10)||'      '||anchor);
  execute body;
end $upgrade$;
