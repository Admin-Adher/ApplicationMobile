-- Install in one operator transaction while parked, after the journal API.
-- No login, enrollment, policy or grant. A subsequent operator action must
-- pin a separate login and limits, and grant USAGE and this signature only.
set local lock_timeout='400ms';
do $$ begin
  perform from private.plan_v3_fence where singleton and org is null and drain_org is null for update nowait;
  if not found then raise exception 'PLAN_STORE_BUSY' using errcode='55000'; end if;
  perform from private.plan_v3_authority where singleton and org is null and d1_baseline is null for update nowait;
  if not found or exists(select from private.plan_v3_journal_scopes where not revoked)
    or to_regprocedure('plan_journal_api_v3.plan_v3_journal_read(uuid,text,text)') is null
  then raise exception 'PLAN_STORE_PREREQUISITE' using errcode='55000'; end if;
end $$;

create schema plan_intent_api_v3;
revoke all on schema plan_intent_api_v3 from public,anon,authenticated,service_role;

create table private.plan_intent_scopes_v3 (
  org uuid not null, site text not null, epoch uuid primary key,
  login regrole not null unique,
  max_operations integer not null check(max_operations between 1 and 100000),
  max_bytes bigint not null check(max_bytes between 24689 and 1073741824),
  foreign key(org,site,epoch) references private.plan_v3_journal_scopes(org,site,epoch)
);

-- Ciphertext bytes include the 12-byte nonce and 16-byte authentication tag.
-- Charge the full remaining three slots at admission. No bulk deletion,
-- quota release or replacement of a consumed operation.
create table private.plan_intent_records_v3 (
  epoch uuid not null references private.plan_intent_scopes_v3(epoch),
  token text not null check(token ~ '^[0-9a-f]{64}$'),
  phase text not null check(phase in ('intent','grant','stage','receipt')),
  ciphertext bytea not null check(octet_length(ciphertext) between 29 and
    case when phase='intent' then 1048604 else 8220 end),
  charge integer generated always as
    (case when phase='intent' then octet_length(ciphertext)+24660 else 0 end) stored,
  primary key(epoch,token,phase)
);
create index plan_intent_budget_v3 on private.plan_intent_records_v3(epoch) include(charge)
  where phase='intent';

alter table private.plan_intent_scopes_v3 enable row level security;
alter table private.plan_intent_records_v3 enable row level security;
revoke all on private.plan_intent_scopes_v3,private.plan_intent_records_v3
  from public,anon,authenticated,service_role;
do $$
declare rel regclass;
begin
  foreach rel in array array['private.plan_intent_scopes_v3'::regclass,'private.plan_intent_records_v3'::regclass]
  loop
    execute format('create trigger bt_intent_rows before update or delete on %s for each row execute function private.plan_v3_journal_immutable()',rel);
    execute format('create trigger bt_intent_clear before truncate on %s for each statement execute function private.plan_v3_journal_immutable()',rel);
    execute format('alter table %s enable always trigger bt_intent_rows',rel);
    execute format('alter table %s enable always trigger bt_intent_clear',rel);
  end loop;
end $$;

-- The only storage entry point. The caller supplies an opaque key and an
-- already sealed binary frame. PostgreSQL never gets the decryption key.
-- Count is restricted to the operation quota, never an enumeration.
create function plan_intent_api_v3.entry(
  p_org uuid,p_site text,p_epoch uuid,p_action text,p_key text,p_frame bytea,p_challenge text
) returns jsonb language plpgsql volatile security definer
  set search_path='' set lock_timeout='300ms' as $$
declare
  connected oid;
  frozen text;
  witness jsonb;
  cfg private.plan_intent_scopes_v3%rowtype;
  part text;
  opaque text;
  value jsonb;
  payload bytea;
  total bigint;
  charged bigint;
  prefix constant bytea := convert_to('bt-intent-1:','UTF8');
begin
  if pg_is_in_recovery() or current_setting('transaction_isolation')<>'read committed'
    or current_setting('transaction_read_only')<>'off' or current_setting('session_replication_role')<>'origin'
    or current_setting('fsync')<>'on'
    or (p_action='create' and current_setting('synchronous_commit') not in ('on','remote_apply'))
    or current_setting('role')<>'none' or p_challenge is null or p_challenge !~ '^[0-9a-f]{32}$'
    or p_org is null or p_site is null or p_epoch is null or p_action is null or p_key is null
    or p_action not in ('get','count','create') or (p_action='create')<>(p_frame is not null)
    or (p_action='count' and p_key<>'intent:')
    or (p_action<>'count' and p_key !~ '^(intent|grant|stage|receipt):[0-9a-f]{64}$')
  then raise exception 'PLAN_STORE_DENIED' using errcode='55000'; end if;

  select r.oid into connected from pg_catalog.pg_roles r
  where r.rolname=session_user and r.rolcanlogin and not r.rolinherit and not r.rolsuper
    and not r.rolbypassrls and not r.rolcreaterole and not r.rolcreatedb and not r.rolreplication
    and (r.rolvaliduntil is null or r.rolvaliduntil>clock_timestamp())
    and r.rolname not in ('anon','authenticated','service_role','authenticator','postgres')
    and not exists(select from pg_catalog.pg_auth_members g where g.member=r.oid
      or (g.roleid=r.oid and not exists(
        select from pg_catalog.pg_roles creator join pg_catalog.pg_roles bootstrap on bootstrap.oid=g.grantor
        where creator.oid=g.member and creator.rolname='postgres' and creator.rolcreaterole
          and not creator.rolsuper and bootstrap.oid=10 and bootstrap.rolsuper
          and g.admin_option and not g.inherit_option and not g.set_option)))
    and not exists(select from private.plan_v3_journal_scopes s
      where r.oid in (s.reader,s.authorizer,s.projector))
    and not exists(select from pg_catalog.pg_namespace n where
      (n.nspname in ('private','plan_journal_api_v3','plan_intent_api_v3','public')
        and has_schema_privilege(r.oid,n.oid,'CREATE'))
      or (n.nspname='private' and has_schema_privilege(r.oid,n.oid,'USAGE')))
    and not exists (
      select from pg_catalog.pg_namespace n where n.nspname='net' and (
        pg_catalog.has_schema_privilege(session_user,n.oid,'CREATE')
        or (pg_catalog.has_schema_privilege(session_user,n.oid,'USAGE') and (
          exists (select from pg_catalog.pg_class c where c.relnamespace=n.oid and
            case when c.relkind='S' then pg_catalog.has_sequence_privilege(session_user,c.oid,'SELECT,UPDATE,USAGE')
            when c.relkind in ('r','p','v','m','f') then
              pg_catalog.has_table_privilege(session_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
              or pg_catalog.has_any_column_privilege(session_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
            else false end)
          or exists (select from pg_catalog.pg_proc p where p.pronamespace=n.oid
            and pg_catalog.has_function_privilege(session_user,p.oid,'EXECUTE'))
        ))
      )
    )
    and not exists(select from pg_catalog.pg_proc p
      where p.pronamespace='plan_journal_api_v3'::regnamespace and has_function_privilege(r.oid,p.oid,'EXECUTE'))
    and not exists(select from pg_catalog.pg_class c
      where c.oid in ('private.plan_intent_scopes_v3'::regclass,'private.plan_intent_records_v3'::regclass,
        'private.plan_v3_journal_scopes'::regclass,'private.plan_v3_journal_operations'::regclass,
        'private.plan_v3_journal_projections'::regclass)
      and (c.relpersistence<>'p' or not c.relrowsecurity or has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
        or has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
    and exists(select from private.plan_intent_scopes_v3 c
      where (c.org,c.site,c.epoch,c.login)=(p_org,p_site,p_epoch,r.oid));
  if connected is null or exists(select from pg_catalog.pg_policy p where
      p.polrelid in ('private.plan_intent_scopes_v3'::regclass,'private.plan_intent_records_v3'::regclass))
    or (select count(*) from pg_catalog.pg_trigger t
      where t.tgrelid in ('private.plan_intent_scopes_v3'::regclass,'private.plan_intent_records_v3'::regclass)
        and t.tgfoid='private.plan_v3_journal_immutable()'::regprocedure and t.tgenabled='A'
        and t.tgqual is null and t.tgattr=''::int2vector and t.tgnargs=0 and not t.tgdeferrable
        and ((t.tgname='bt_intent_rows' and t.tgtype=27) or (t.tgname='bt_intent_clear' and t.tgtype=34)))<>4
  then raise exception 'PLAN_STORE_DENIED' using errcode='55000'; end if;

  -- Same ordering as the live journal. Lock the independent enrollment
  -- last. Even an absent-key observation holds it to transaction end.
  witness:=public.server_plan_fence_probe_v3(p_org,p_site,p_epoch,p_challenge);
  select s.fence_epoch into frozen from private.plan_v3_journal_scopes s
    where (s.org,s.site,s.epoch)=(p_org,p_site,p_epoch) and not s.revoked for share;
  if not found or witness->>'challenge' is distinct from p_challenge or witness->>'epoch' is distinct from frozen
  then raise exception 'PLAN_STORE_DENIED' using errcode='55000'; end if;
  select * into cfg from private.plan_intent_scopes_v3 c
    where (c.org,c.site,c.epoch,c.login)=(p_org,p_site,p_epoch,connected) for update;
  if not found or not exists(select from private.plan_v3_journal_projections p
      where (p.org,p.site,p.epoch,p.revision)=(p_org,p_site,p_epoch,0))
  then raise exception 'PLAN_STORE_DENIED' using errcode='55000'; end if;

  part:=split_part(p_key,':',1);
  opaque:=split_part(p_key,':',2);
  if p_action='get' then
    select to_jsonb(replace(encode(r.ciphertext,'base64'),chr(10),'')) into value
      from private.plan_intent_records_v3 r where (r.epoch,r.token,r.phase)=(p_epoch,opaque,part);
  elsif p_action='count' then
    select to_jsonb(count(*)) into value from private.plan_intent_records_v3 r
      where r.epoch=p_epoch and r.phase='intent';
  else
    if octet_length(p_frame)-octet_length(prefix) not between 29 and
      (case when part='intent' then 1048604 else 8220 end)
      or substr(p_frame,1,octet_length(prefix))<>prefix
    then raise exception 'PLAN_STORE_DENIED' using errcode='55000'; end if;
    payload:=substr(p_frame,octet_length(prefix)+1);
    if part='intent' then
      select count(*),coalesce(sum(r.charge),0) into total,charged from private.plan_intent_records_v3 r
        where r.epoch=p_epoch and r.phase='intent';
      if total>=cfg.max_operations or charged+octet_length(payload)+24660>cfg.max_bytes
      then raise exception 'PLAN_STORE_DENIED' using errcode='55000'; end if;
    elsif not exists(select from private.plan_intent_records_v3 r
      where r.epoch=p_epoch and r.token=opaque and r.phase=case part
        when 'grant' then 'intent' when 'stage' then 'grant' when 'receipt' then 'stage' end)
    then raise exception 'PLAN_STORE_DENIED' using errcode='55000'; end if;
    insert into private.plan_intent_records_v3(epoch,token,phase,ciphertext) values(p_epoch,opaque,part,payload)
      on conflict do nothing;
    if not found then raise exception 'PLAN_STORE_DENIED' using errcode='55000'; end if;
    value:='true'::jsonb;
  end if;
  return jsonb_build_object('challenge',p_challenge,'value',value,
    'observedAt',floor(extract(epoch from clock_timestamp())*1000)::bigint);
end $$;
revoke all on function plan_intent_api_v3.entry(uuid,text,uuid,text,text,bytea,text)
  from public,anon,authenticated,service_role;
