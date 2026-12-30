-- Install once, atomically, on a parked installation, after the journal
-- API and its pending-grant inspection migration. No LOGIN or EXECUTE grant.
-- The two new signatures require separate, explicit operator enrollment.
set local lock_timeout='400ms';
do $$ begin
  perform from private.plan_v3_fence where singleton and org is null and drain_org is null for update nowait;
  if not found then raise exception 'PLAN_JOURNAL_BUSY' using errcode='55000'; end if;
  perform from private.plan_v3_authority where singleton and org is null and d1_baseline is null for update nowait;
  if not found then raise exception 'PLAN_JOURNAL_BUSY' using errcode='55000'; end if;
  lock table private.plan_v3_journal_scopes, private.plan_v3_journal_operations,
    private.plan_v3_journal_projections in access exclusive mode nowait;
  if exists(select from private.plan_v3_journal_scopes)
    or exists(select from private.plan_v3_journal_operations)
    or exists(select from private.plan_v3_journal_projections)
    or to_regprocedure('plan_journal_api_v3.plan_v3_journal_authorize(uuid,text,uuid,text,uuid,text,text,bigint,text)') is null
    or to_regprocedure('plan_journal_api_v3.plan_v3_journal_project(uuid,text,uuid,text,uuid,text,text,bigint,text,uuid,text)') is null
  then raise exception 'PLAN_JOURNAL_BUSY' using errcode='55000'; end if;
end $$;

-- Keep the existing unique operation, nonce and revision keys, predecessor
-- FK, immutable triggers, RLS and all three existing pending-state vetoes.
-- A technical record has no person or mutable payload. Business operations
-- still require their actor and cannot carry any technical field.
alter table private.plan_v3_journal_operations
  add column renew_previous uuid,
  add column renew_digest text,
  add column renew_previous_until bigint,
  add column renew_business_at bigint,
  add column renew_valid_until bigint,
  alter column actor drop not null,
  drop constraint plan_v3_journal_operations_kind_check,
  add constraint plan_v3_journal_operations_kind_check check (
    (kind in ('create','edit','delete','status','annotatePlan','applyProgress')
      and actor is not null and renew_previous is null and renew_digest is null
      and renew_previous_until is null and renew_business_at is null and renew_valid_until is null)
    or (kind='renewCompact' and actor is null and renew_previous is not null
      and renew_previous<>epoch and renew_digest is not null and renew_digest ~ '^[0-9a-f]{64}$'
      and renew_business_at is not null and renew_previous_until is not null and renew_valid_until is not null
      and renew_business_at between 1 and 9007199254440991
      and renew_previous_until>renew_business_at and renew_previous_until<=renew_business_at+80000
      and renew_valid_until>renew_previous_until and renew_valid_until<=renew_business_at+300000)
  );

-- This private function is reached only by the two fixed entry points. The
-- old business APIs retain their original kind list and actor checks.
create function private.plan_v3_journal_renew_apply(
  p_access text,p_org uuid,p_site text,p_epoch uuid,p_operation uuid,p_hash text,p_expected bigint,
  p_nonce text,p_previous uuid,p_prior_digest text,p_previous_until bigint,p_at bigint,p_until bigint,
  p_generation uuid,p_digest text
) returns jsonb language plpgsql volatile set search_path='' as $$
declare
  o private.plan_v3_journal_operations%rowtype;
  prev private.plan_v3_journal_projections%rowtype;
  next_head private.plan_v3_journal_projections%rowtype;
  prior_until bigint;
  inspecting boolean:=p_access='project' and p_generation is null;
  observed bigint;
  challenge text;
  proposal jsonb;
  checked bigint;
  pin_count bigint;
  inserted boolean:=false;
begin
  if p_access is null or p_access not in ('authorize','project')
    or p_org is null or p_site is null or p_epoch is null or p_operation is null
    or p_operation='00000000-0000-0000-0000-000000000000' or p_operation in (p_epoch,p_previous)
    or p_hash is null or p_hash !~ '^[0-9a-f]{64}$'
    or p_nonce is null or p_nonce !~ '^[0-9a-f]{32}$'
    or p_expected is null or p_expected not between 0 and 9223372036854775806
    or p_previous is null or p_previous=p_epoch or p_prior_digest is null or p_prior_digest !~ '^[0-9a-f]{64}$'
    or p_at is null or p_at not between 1 and 9007199254440991
    or p_previous_until is null or p_previous_until<=p_at or p_previous_until>p_at+80000
    or p_until is null or p_until<=p_previous_until or p_until>p_at+300000
    or (p_access='authorize' and (p_generation is not null or p_digest is not null))
    or (inspecting and (p_digest is null or p_digest !~ '^inspect-v1:[0-9a-f]{32}$'))
    or (p_access='project' and not inspecting and (p_generation in
      (p_epoch,p_previous,p_operation,'00000000-0000-0000-0000-000000000000')
      or p_digest is null or p_digest !~ '^[0-9a-f]{64}$' or p_digest=p_prior_digest))
    or has_schema_privilege(session_user,'private','USAGE,CREATE')
    or has_schema_privilege(session_user,'plan_journal_api_v3','CREATE')
  then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;

  -- Compact JSON array. Revision is a string, the three UTC times are numbers.
  if encode(sha256(convert_to(array_to_json(array[
      to_json('bt-renew-1'::text),to_json(p_org),to_json(p_site),to_json(p_epoch),to_json(p_operation),
      to_json(p_expected::text),to_json(p_nonce),to_json(p_previous),to_json(p_prior_digest),
      to_json(p_previous_until),to_json(p_at),to_json(p_until)])::text,'UTF8')),'hex')<>p_hash
  then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
  challenge:=case when inspecting then right(p_digest,32) else p_nonce end;
  perform private.plan_v3_journal_lock(p_org,p_site,p_epoch,p_access,challenge);

  select * into prev from private.plan_v3_journal_projections
    where (org,site,epoch,revision,generation,digest)=(p_org,p_site,p_epoch,p_expected,p_previous,p_prior_digest);
  if not found or p_at<floor(extract(epoch from prev.confirmed_at)*1000)::bigint
    or p_previous_until>floor(extract(epoch from prev.confirmed_at)*1000)::bigint+300000
    or exists(select from private.plan_v3_journal_operations x
      where (x.org,x.site,x.epoch)=(p_org,p_site,p_epoch) and x.revision>p_expected
        and x.operation<>p_operation::text)
  then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
  -- When the preceding publication was already a renewal its upper bound
  -- is known on the primary. The private controller independently verifies
  -- the *actual* predecessor expiry on every transition, including revision 0.
  select renew_valid_until into prior_until from private.plan_v3_journal_operations
    where operation=prev.operation and kind='renewCompact';
  if found and prior_until<>p_previous_until then
    raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;

  -- A pin, publication approval and live account are required for every
  -- member of this immutable roster. No implicit user or session. The
  -- directory and verifier must still check the exact independently held set.
  select count(*) into pin_count from private.plan_v3_live_pins b where b.baseline=p_epoch;
  if pin_count=0 or pin_count<>(select count(*) from private.plan_v3_publication_approvals a where a.baseline=p_epoch)
  then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
  select count(*) into checked from (
    select b.actor from private.plan_v3_live_pins b
    join private.plan_v3_publication_approvals a on
      (a.org,a.site,a.baseline,a.actor,a.role,a.role_version,a.permissions_override)=
      (b.org,b.site,b.baseline,b.actor,b.role,b.role_version,b.permissions_override)
      and a.company_id is not distinct from b.company_id and a.reader<>b.reader
    join auth.users u on u.id=b.actor
    join public.organization_memberships m on m.user_id=b.actor and m.organization_id=b.org
    join public.profiles p on p.id=b.actor and p.organization_id=b.org
    where (b.org,b.site,b.baseline)=(p_org,p_site,p_epoch) and b.role in ('admin','conducteur','chef_equipe')
      and not a.revoked and not b.revoked and greatest(a.approved_at,b.approved_at)<=clock_timestamp()
      and floor(extract(epoch from least(a.approved_until,b.approved_until))*1000)::bigint>=p_until
      and u.role='authenticated' and u.confirmed_at is not null and u.deleted_at is null
      and u.is_anonymous is false and (u.banned_until is null or u.banned_until<=clock_timestamp())
      and m.status='active' and m.role=b.role and m.role_version=b.role_version
      and m.company_id is not distinct from b.company_id and m.permissions_override=b.permissions_override
      and p.role=m.role and p.company_id is not distinct from m.company_id
      and coalesce(p.permissions_override,'{}'::jsonb)=m.permissions_override
      and not exists(select from jsonb_each(m.permissions_override) k
        where k.key !~ '^can[A-Z][A-Za-z0-9]{0,62}$' or jsonb_typeof(k.value)<>'boolean')
      and not exists(select from private.platform_admins padmin where padmin.user_id=b.actor and padmin.status='active')
      and not exists(select from public.organization_memberships x
        where x.user_id=m.user_id and x.status='active' and x.organization_id<>m.organization_id
          and (x.is_primary is null or m.is_primary is null or x.updated_at is null or m.updated_at is null
            or (x.is_primary,x.updated_at)>=(m.is_primary,m.updated_at)))
    order by b.actor for share of b,a,m,p
  ) voters;
  if checked<>pin_count then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;

  select * into o from private.plan_v3_journal_operations where operation=p_operation::text;
  observed:=floor(extract(epoch from clock_timestamp())*1000)::bigint;
  if found then
    if (o.org,o.site,o.epoch,o.actor,o.kind,o.request_hash,o.expected_revision,o.nonce,
        o.renew_previous,o.renew_digest,o.renew_previous_until,o.renew_business_at,o.renew_valid_until)
      is distinct from (p_org,p_site,p_epoch,null::uuid,'renewCompact'::text,p_hash,p_expected,p_nonce,
        p_previous,p_prior_digest,p_previous_until,p_at,p_until)
    then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
  else
    if p_access<>'authorize' or observed<p_at or observed-p_at>20000 or observed>=p_previous_until
      or exists(select from private.plan_v3_receipts where nonce=p_nonce)
      or exists(select from private.plan_v3_creations where operation=p_operation::text)
      or exists(select from public.reserve_outbox_operations where operation_id=p_operation::text)
      or exists(select from public.site_plan_progress_operations where id=p_operation)
    then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
    insert into private.plan_v3_journal_operations
      (org,site,epoch,operation,actor,kind,request_hash,expected_revision,nonce,
       renew_previous,renew_digest,renew_previous_until,renew_business_at,renew_valid_until)
      values(p_org,p_site,p_epoch,p_operation::text,null,'renewCompact',p_hash,p_expected,p_nonce,
        p_previous,p_prior_digest,p_previous_until,p_at,p_until) returning * into o;
    inserted:=true;
  end if;
  proposal:=jsonb_build_object('org',p_org,'site',p_site,'epoch',p_epoch,'operation',p_operation,
    'kind','renewCompact','requestHash',p_hash,'expectedRevision',p_expected::text,'nonce',p_nonce,
    'previous',p_previous,'priorDigest',p_prior_digest,'previousUntil',p_previous_until,
    'businessAt',p_at,'validUntil',p_until);
  select * into next_head from private.plan_v3_journal_projections
    where (org,site,epoch,revision,operation)=(p_org,p_site,p_epoch,o.revision,o.operation);
  observed:=floor(extract(epoch from clock_timestamp())*1000)::bigint;
  if observed<p_at or observed>=p_until or (inserted and observed-p_at>20000)
  then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
  if found then
    if inspecting or (p_access='project' and (next_head.generation,next_head.digest) is distinct from (p_generation,p_digest))
    then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
  else
    -- No revival after loss of the predecessor. An uncertain command is
    -- quarantined until the operator reconciles the entire epoch.
    if observed>=p_previous_until then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
    if inspecting then
      return jsonb_build_object('grant',proposal,'previous',p_previous,'priorDigest',p_prior_digest,
        'challenge',challenge,'observedAt',observed);
    elsif p_access='project' then
      insert into private.plan_v3_journal_projections(org,site,epoch,revision,operation,generation,digest)
        values(p_org,p_site,p_epoch,o.revision,o.operation,p_generation,p_digest) returning * into next_head;
      if floor(extract(epoch from clock_timestamp())*1000)::bigint>=p_previous_until
      then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
    end if;
  end if;
  return proposal||jsonb_build_object('revision',o.revision::text,
    'state',case when next_head.generation is null then 'pending' else 'projected' end,
    'generation',next_head.generation,'digest',next_head.digest);
exception when unique_violation or foreign_key_violation or check_violation or numeric_value_out_of_range then
  raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000';
end $$;
revoke all on function private.plan_v3_journal_renew_apply(
  text,uuid,text,uuid,uuid,text,bigint,text,uuid,text,bigint,bigint,bigint,uuid,text)
  from public,anon,authenticated,service_role;

create function plan_journal_api_v3.plan_v3_journal_renew_authorize(
  uuid,text,uuid,uuid,text,bigint,text,uuid,text,bigint,bigint,bigint
) returns jsonb language sql volatile security definer set search_path='' set lock_timeout='300ms' as $$
  select private.plan_v3_journal_renew_apply('authorize',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,null,null)
$$;
create function plan_journal_api_v3.plan_v3_journal_renew_project(
  uuid,text,uuid,uuid,text,bigint,text,uuid,text,bigint,bigint,bigint,uuid,text
) returns jsonb language sql volatile security definer set search_path='' set lock_timeout='300ms' as $$
  select private.plan_v3_journal_renew_apply('project',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
$$;
revoke all on function plan_journal_api_v3.plan_v3_journal_renew_authorize(
  uuid,text,uuid,uuid,text,bigint,text,uuid,text,bigint,bigint,bigint),
  plan_journal_api_v3.plan_v3_journal_renew_project(
  uuid,text,uuid,uuid,text,bigint,text,uuid,text,bigint,bigint,bigint,uuid,text)
  from public,anon,authenticated,service_role;
