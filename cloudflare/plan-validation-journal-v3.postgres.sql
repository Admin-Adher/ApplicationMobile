-- Install atomically after plan_v3_live_account and plan-fence-epoch-v3.
-- Empty on installation. No login, execute grant, seed, D1 switch or send.
-- All three entry points use a dedicated primary connection, READ COMMITTED.
-- Existing fence checks require FOR SHARE, including for the proof query.
set local lock_timeout='400ms';
do $$ begin
  perform from private.plan_v3_fence where singleton and org is null and drain_org is null for update nowait;
  if not found then raise exception 'PLAN_JOURNAL_BUSY' using errcode='55000'; end if;
  perform from private.plan_v3_authority where singleton and org is null and d1_baseline is null for update nowait;
  if not found or to_regprocedure('public.server_plan_fence_probe_v3(uuid,text,uuid,text)') is null
    or to_regclass('private.plan_v3_live_pins') is null
  then raise exception 'PLAN_JOURNAL_PREREQUISITE' using errcode='55000'; end if;
end $$;

-- epoch is the D1 import baseline. fence_epoch also pins the monotonic
-- installation witness, so a disable + re-enable cannot revive a previous pin.
create table private.plan_v3_journal_scopes (
  org uuid not null, site text not null check(length(site) between 1 and 255
    and btrim(site)=site and site<>'*' and site !~ '[[:cntrl:]]'),
  epoch uuid primary key check(epoch<>'00000000-0000-0000-0000-000000000000'),
  fence_epoch text not null check(fence_epoch ~ '^[0-9a-f-]{36}/[1-9][0-9]{0,18}$'),
  reader regrole not null, authorizer regrole not null, projector regrole not null,
  revoked boolean not null default false,
  unique(org,site,epoch),
  check(reader<>authorizer and reader<>projector and authorizer<>projector)
);
create unique index plan_v3_journal_active on private.plan_v3_journal_scopes(org,site) where not revoked;

-- The operation and its projection are two immutable receipts. The FK on
-- expected_revision prevents a second admission while a projection is missing.
create table private.plan_v3_journal_operations (
  operation text primary key check(length(operation) between 1 and 255 and btrim(operation)=operation
    and operation !~ '[[:cntrl:]]'),
  org uuid not null, site text not null, epoch uuid not null, actor uuid not null,
  kind text not null check(kind in ('create','edit','delete','status','annotatePlan','applyProgress')),
  request_hash text not null check(request_hash ~ '^[0-9a-f]{64}$'),
  expected_revision bigint not null check(expected_revision between 0 and 9223372036854775806),
  revision bigint generated always as (expected_revision+1) stored,
  nonce text not null unique check(nonce ~ '^[0-9a-f]{32}$'),
  admitted_at timestamptz not null default clock_timestamp(),
  unique(org,site,epoch,revision), unique(org,site,epoch,revision,operation),
  foreign key(org,site,epoch) references private.plan_v3_journal_scopes(org,site,epoch)
);
create table private.plan_v3_journal_projections (
  org uuid not null, site text not null, epoch uuid not null, revision bigint not null check(revision>=0),
  operation text, generation uuid not null unique check(generation<>epoch and generation<>'00000000-0000-0000-0000-000000000000'),
  digest text not null check(digest ~ '^[0-9a-f]{64}$'),
  confirmed_at timestamptz not null default clock_timestamp(),
  primary key(org,site,epoch,revision),
  foreign key(org,site,epoch) references private.plan_v3_journal_scopes(org,site,epoch),
  foreign key(org,site,epoch,revision,operation)
    references private.plan_v3_journal_operations(org,site,epoch,revision,operation),
  check((revision=0)=(operation is null))
);
alter table private.plan_v3_journal_operations add foreign key(org,site,epoch,expected_revision)
  references private.plan_v3_journal_projections(org,site,epoch,revision);
alter table private.plan_v3_journal_scopes enable row level security;
alter table private.plan_v3_journal_operations enable row level security;
alter table private.plan_v3_journal_projections enable row level security;
revoke all on private.plan_v3_journal_scopes,private.plan_v3_journal_operations,
  private.plan_v3_journal_projections from public,anon,authenticated,service_role;

create function private.plan_v3_journal_immutable() returns trigger
language plpgsql set search_path='' as $$
begin
  if tg_table_name='plan_v3_journal_scopes' and tg_op='UPDATE' then
    if not old.revoked and new.revoked and to_jsonb(old)-'revoked'=to_jsonb(new)-'revoked'
    then return new; end if;
  end if;
  raise exception 'PLAN_JOURNAL_IMMUTABLE' using errcode='55000';
end $$;
revoke all on function private.plan_v3_journal_immutable() from public,anon,authenticated,service_role;
do $$
declare rel regclass;
begin
  foreach rel in array array['private.plan_v3_journal_scopes'::regclass,
    'private.plan_v3_journal_operations'::regclass,'private.plan_v3_journal_projections'::regclass]
  loop
    execute format('create trigger bt_journal_rows before update or delete on %s for each row execute function private.plan_v3_journal_immutable()',rel);
    execute format('create trigger bt_journal_clear before truncate on %s for each statement execute function private.plan_v3_journal_immutable()',rel);
    execute format('alter table %s enable always trigger bt_journal_rows',rel);
    execute format('alter table %s enable always trigger bt_journal_clear',rel);
  end loop;
end $$;

-- Internal helper. Never grant this function to the logins. Scope permissions
-- are bound to the actual connection and cannot be supplied by request claims.
create function private.plan_v3_journal_lock(
  p_org uuid,p_site text,p_epoch uuid,p_access text,p_challenge text
) returns uuid language plpgsql volatile set search_path='' as $$
declare
  s private.plan_v3_journal_scopes%rowtype;
  login oid; witness jsonb; target uuid;
begin
  if pg_is_in_recovery() or current_setting('transaction_isolation')<>'read committed'
    or current_setting('transaction_read_only')<>'off' or current_setting('session_replication_role')<>'origin'
    or current_setting('role')<>'none' or p_challenge is null or p_challenge !~ '^[0-9a-f]{32}$'
    or p_access is null or p_access not in ('read','authorize','project')
  then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
  select r.oid into login from pg_catalog.pg_roles r
    where r.rolname=session_user and r.rolcanlogin and not r.rolinherit and not r.rolsuper
      and not r.rolbypassrls and not r.rolcreaterole and not r.rolcreatedb and not r.rolreplication
      and r.rolname not in ('postgres','anon','authenticated','service_role','authenticator')
      and not exists(select from pg_catalog.pg_auth_members g where g.member=r.oid
        or (g.roleid=r.oid and not exists (
          select from pg_catalog.pg_roles creator join pg_catalog.pg_roles bootstrap on bootstrap.oid=g.grantor
          where creator.oid=g.member and creator.rolname='postgres' and creator.rolcreaterole
            and not creator.rolsuper and bootstrap.oid=10 and bootstrap.rolsuper
            and g.admin_option and not g.inherit_option and not g.set_option)))
      and not exists(select from pg_catalog.pg_class c
        where c.oid in ('private.plan_v3_journal_scopes'::regclass,
          'private.plan_v3_journal_operations'::regclass,'private.plan_v3_journal_projections'::regclass)
        and (not c.relrowsecurity or has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
          or has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE')));
  select epoch into target from private.plan_v3_journal_scopes
    where org=p_org and site=p_site and not revoked
      and (p_access='read' or epoch=p_epoch)
      and login=case p_access when 'read' then reader when 'authorize' then authorizer else projector end;
  if target is null then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
  -- Match the operator lock order, then lock the journal scope. Re-evaluate
  -- the immutable scope and its revocation bit after waiting for any writer.
  witness:=public.server_plan_fence_probe_v3(p_org,p_site,target,p_challenge);
  if p_access='read' then
    select * into s from private.plan_v3_journal_scopes where epoch=target for share;
  else
    select * into s from private.plan_v3_journal_scopes where epoch=target for update;
  end if;
  if not found or s.revoked or witness->>'challenge' is distinct from p_challenge
    or witness->>'epoch' is distinct from s.fence_epoch
  then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
  return target;
end $$;
revoke all on function private.plan_v3_journal_lock(uuid,text,uuid,text,text)
  from public,anon,authenticated,service_role;

-- The caller generates a new random challenge for every proof and checks it
-- exactly once, together with the primary timestamp and D1 snapshot. The
-- proof is not an account grant. No per-request rows are stored for reads.
create function private.plan_v3_journal_read(p_org uuid,p_site text,p_challenge text)
returns jsonb language plpgsql volatile security definer set search_path='' set lock_timeout='300ms' as $$
declare target uuid; p private.plan_v3_journal_projections%rowtype;
begin
  target:=private.plan_v3_journal_lock(p_org,p_site,null,'read',p_challenge);
  select * into p from private.plan_v3_journal_projections where epoch=target and org=p_org and site=p_site
    order by revision desc limit 1;
  if not found or exists(select from private.plan_v3_journal_operations o
    where o.org=p_org and o.site=p_site and o.epoch=target and o.revision>p.revision)
  then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
  return jsonb_build_object('org',p.org,'site',p.site,'epoch',p.epoch,'revision',p.revision::text,
    'generation',p.generation,'digest',p.digest,'challenge',p_challenge,
    'observedAt',floor(extract(epoch from clock_timestamp())*1000)::bigint);
end $$;
revoke all on function private.plan_v3_journal_read(uuid,text,text) from public,anon,authenticated,service_role;

-- Recheck the actor independently of the D1 claim. The command service also
-- has to validate the JWT, current session, per-plan visibility, tenant,
-- custom field permissions and the exact canonical request before admission.
-- This helper checks the live pin, membership and operation-level privilege.
create function private.plan_v3_journal_actor(
  p_org uuid,p_site text,p_epoch uuid,p_actor uuid,p_kind text
) returns boolean language plpgsql volatile set search_path='' as $$
declare perms jsonb;
begin
  select jsonb_build_object('canCreate',m.role<>'sous_traitant','canEdit',m.role<>'sous_traitant',
    'canEditOwn',true,'canDelete',m.role='admin') || m.permissions_override into perms
  from private.plan_v3_live_pins b
  join auth.users u on u.id=b.actor
  join public.organization_memberships m on m.user_id=b.actor and m.organization_id=b.org
  join public.profiles p on p.id=b.actor and p.organization_id=b.org
  where b.org=p_org and b.site=p_site and b.baseline=p_epoch and b.actor=p_actor
    and not b.revoked and b.approved_at<=clock_timestamp() and b.approved_until>clock_timestamp()
    and u.role='authenticated' and u.confirmed_at is not null and u.deleted_at is null
    and u.is_anonymous is false and (u.banned_until is null or u.banned_until<=clock_timestamp())
    and m.status='active' and m.role=b.role and m.role_version=b.role_version
    and m.company_id is not distinct from b.company_id and m.permissions_override=b.permissions_override
    and p.role=m.role and p.company_id is not distinct from m.company_id
    and coalesce(p.permissions_override,'{}'::jsonb)=m.permissions_override
    and not exists(select from jsonb_each(m.permissions_override) k
      where k.key !~ '^can[A-Z][A-Za-z0-9]{0,62}$' or jsonb_typeof(k.value)<>'boolean')
    and not exists(select from private.platform_admins a where a.user_id=p_actor and a.status='active')
    and not exists(select from public.organization_memberships x
      where x.user_id=m.user_id and x.status='active' and x.organization_id<>m.organization_id
        and (x.is_primary is null or m.is_primary is null or x.updated_at is null or m.updated_at is null
          or (x.is_primary,x.updated_at)>=(m.is_primary,m.updated_at)))
    and ((m.role='sous_traitant' and m.company_id is not null)
      or (m.role in ('admin','conducteur','chef_equipe') and exists(
        select from private.plan_v3_publication_approvals a
        where a.baseline=b.baseline and a.actor=b.actor and a.org=b.org and a.site=b.site
          and not a.revoked and a.reader<>b.reader and a.role=b.role and a.role_version=b.role_version
          and a.company_id is not distinct from b.company_id and a.permissions_override=b.permissions_override
          and a.approved_at<=clock_timestamp() and a.approved_until>clock_timestamp())))
    for share of b,m,p;
  return case
    when p_kind in ('create','annotatePlan') then perms @> '{"canCreate":true}'
    when p_kind in ('edit','status') then perms @> '{"canEdit":true}'
    when p_kind='delete' then perms @> '{"canDelete":true}'
    when p_kind='applyProgress' then perms @> '{"canEditOwn":true}'
      or perms @> '{"canCreate":true,"canEdit":true}'
    else false end;
end $$;
revoke all on function private.plan_v3_journal_actor(uuid,text,uuid,uuid,text)
  from public,anon,authenticated,service_role;

-- A projection may be confirmed only by a separate verifier after it has
-- independently read back the sealed D1 generation and verified its digest,
-- operation receipt, actor, request hash, nonce and previous revision.
-- This function never inserts a legacy write permit or a notification lease.
create function private.plan_v3_journal_apply(
  p_access text,p_org uuid,p_site text,p_epoch uuid,p_operation text,p_actor uuid,p_kind text,
  p_request_hash text,p_expected_revision bigint,p_nonce text,p_generation uuid,p_digest text
) returns jsonb language plpgsql volatile set search_path='' as $$
declare
  o private.plan_v3_journal_operations%rowtype;
  p private.plan_v3_journal_projections%rowtype;
begin
  if p_access is null or p_access not in ('authorize','project')
    or p_operation is null or length(p_operation) not between 1 and 255
    or btrim(p_operation)<>p_operation or p_operation ~ '[[:cntrl:]]'
    or p_actor is null or p_kind is null or p_kind not in ('create','edit','delete','status','annotatePlan','applyProgress')
    or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$'
    or p_expected_revision is null or p_expected_revision not between 0 and 9223372036854775806
    or (p_access='project' and (p_generation is null or p_generation=p_epoch
      or p_generation='00000000-0000-0000-0000-000000000000'
      or p_digest is null or p_digest !~ '^[0-9a-f]{64}$'))
  then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
  perform private.plan_v3_journal_lock(p_org,p_site,p_epoch,p_access,p_nonce);
  if p_access='authorize' and private.plan_v3_journal_actor(p_org,p_site,p_epoch,p_actor,p_kind) is not true
  then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;

  select * into o from private.plan_v3_journal_operations where operation=p_operation;
  if found then
    if (o.org,o.site,o.epoch,o.actor,o.kind,o.request_hash,o.expected_revision,o.nonce)
      is distinct from (p_org,p_site,p_epoch,p_actor,p_kind,p_request_hash,p_expected_revision,p_nonce)
    then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
  else
    if p_access<>'authorize'
      or not exists(select from private.plan_v3_journal_projections x
        where (x.org,x.site,x.epoch,x.revision)=(p_org,p_site,p_epoch,p_expected_revision))
      or exists(select from private.plan_v3_journal_operations x
        where x.org=p_org and x.site=p_site and x.epoch=p_epoch and x.revision>p_expected_revision)
      or exists(select from private.plan_v3_receipts x where x.nonce=p_nonce)
      or exists(select from private.plan_v3_creations x where x.operation=p_operation)
      or exists(select from public.reserve_outbox_operations x where x.operation_id=p_operation)
      or exists(select from public.site_plan_progress_operations x where x.id=case when p_operation
        ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then p_operation::uuid end)
    then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
    insert into private.plan_v3_journal_operations
      (org,site,epoch,operation,actor,kind,request_hash,expected_revision,nonce)
      values(p_org,p_site,p_epoch,p_operation,p_actor,p_kind,p_request_hash,p_expected_revision,p_nonce)
      returning * into o;
  end if;
  select * into p from private.plan_v3_journal_projections x
    where (x.org,x.site,x.epoch,x.revision)=(o.org,o.site,o.epoch,o.revision);
  if p_access='project' then
    if found then
      if (p.generation,p.digest) is distinct from (p_generation,p_digest)
      then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
    else
      insert into private.plan_v3_journal_projections(org,site,epoch,revision,operation,generation,digest)
        values(o.org,o.site,o.epoch,o.revision,o.operation,p_generation,p_digest) returning * into p;
    end if;
  end if;
  return jsonb_build_object('org',o.org,'site',o.site,'epoch',o.epoch,'operation',o.operation,
    'actor',o.actor,'kind',o.kind,'requestHash',o.request_hash,'expectedRevision',o.expected_revision::text,
    'revision',o.revision::text,'nonce',o.nonce,
    'state',case when p.generation is null then 'pending' else 'projected' end,
    'generation',p.generation,'digest',p.digest);
exception when unique_violation or foreign_key_violation or check_violation then
  raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000';
end $$;
revoke all on function private.plan_v3_journal_apply(text,uuid,text,uuid,text,uuid,text,text,bigint,text,uuid,text)
  from public,anon,authenticated,service_role;

create function private.plan_v3_journal_authorize(
  p_org uuid,p_site text,p_epoch uuid,p_operation text,p_actor uuid,p_kind text,
  p_request_hash text,p_expected_revision bigint,p_nonce text
) returns jsonb language sql volatile security definer set search_path='' set lock_timeout='300ms' as $$
  select private.plan_v3_journal_apply('authorize',$1,$2,$3,$4,$5,$6,$7,$8,$9,null,null)
$$;
revoke all on function private.plan_v3_journal_authorize(uuid,text,uuid,text,uuid,text,text,bigint,text)
  from public,anon,authenticated,service_role;

create function private.plan_v3_journal_project(
  p_org uuid,p_site text,p_epoch uuid,p_operation text,p_actor uuid,p_kind text,
  p_request_hash text,p_expected_revision bigint,p_nonce text,p_generation uuid,p_digest text
) returns jsonb language sql volatile security definer set search_path='' set lock_timeout='300ms' as $$
  select private.plan_v3_journal_apply('project',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
$$;
revoke all on function private.plan_v3_journal_project(uuid,text,uuid,text,uuid,text,text,bigint,text,uuid,text)
  from public,anon,authenticated,service_role;
