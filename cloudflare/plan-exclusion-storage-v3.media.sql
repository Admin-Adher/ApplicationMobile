-- Install atomically after plan-exclusion-jobs-v3 and before the DDL hold.
-- Empty until the offline operator selects the already drained job epoch.
set local lock_timeout='500ms';
create table private.plan_media_seal_v3(
  singleton boolean primary key default true check(singleton),
  epoch uuid references private.plan_job_holds_v3(epoch)
);
insert into private.plan_media_seal_v3 default values;
create table private.plan_media_sources_v3(
  epoch uuid not null references private.plan_job_holds_v3(epoch),
  plan text not null, asset uuid not null, key_hash bytea not null check(octet_length(key_hash)=32),
  primary key(epoch,plan), unique(epoch,asset), unique(epoch,key_hash)
);
alter table private.plan_media_seal_v3 enable row level security;
alter table private.plan_media_sources_v3 enable row level security;
revoke all on private.plan_media_seal_v3,private.plan_media_sources_v3 from public,anon,authenticated,service_role;

-- Every GC claim and unlink must write delete_pending before receiving a
-- key. Force the guard on OLD and NEW even for old server versions and
-- deferred cleanup. Successful claims issued before enrollment leave a
-- delete_pending row until server_mark_media_deleted acknowledges them.
create function private.plan_media_producer_v3() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  e uuid;
  h private.plan_job_holds_v3%rowtype;
  a uuid; b uuid; k bytea; l bytea;
begin
  select epoch into strict e from private.plan_media_seal_v3 where singleton for share;
  if e is null then return null; end if;
  if tg_op='TRUNCATE' then raise exception 'PLAN_MEDIA_HELD' using errcode='55000'; end if;
  select * into strict h from private.plan_job_holds_v3 where epoch=e;
  if tg_table_name='site_plans' then
    -- An outstanding PUT targeting a new object cannot be attached to a
    -- newly created or re-pointed pilot plan. Leave annotations editable.
    if tg_op='UPDATE' and (old.organization_id,old.chantier_id,old.id,old.uri,old.file_type,
      old.uploaded_at,old.revision_number,old.deleted_at,old.file_deleted_at,old.replaced_by_plan_id,old.is_latest_revision)
      is not distinct from (new.organization_id,new.chantier_id,new.id,new.uri,new.file_type,
      new.uploaded_at,new.revision_number,new.deleted_at,new.file_deleted_at,new.replaced_by_plan_id,new.is_latest_revision)
    then return null; end if;
    if (tg_op<>'INSERT' and (old.organization_id,old.chantier_id)=(h.org,h.site)) or
       (tg_op<>'DELETE' and (new.organization_id,new.chantier_id)=(h.org,h.site))
      then raise exception 'PLAN_MEDIA_HELD' using errcode='55000'; end if;
    return null;
  elsif tg_table_name='tenant_media_links' then
    -- Pin the resource side as well as the asset side. A deleted pilot
    -- plan with the retained original link cannot gain a different asset.
    -- Removing/repointing that last link itself is fenced by asset below.
    if exists(select from public.tenant_media_links kept
      join private.plan_media_sources_v3 s on s.epoch=e and s.asset=kept.asset_id
      where kept.organization_id=h.org and kept.resource_type='site_plans' and kept.resource_id<>s.plan
        and ((tg_op<>'INSERT' and (old.organization_id,old.resource_type,old.resource_id)=(h.org,'site_plans',kept.resource_id))
          or (tg_op<>'DELETE' and (new.organization_id,new.resource_type,new.resource_id)=(h.org,'site_plans',kept.resource_id))))
      then raise exception 'PLAN_MEDIA_HELD' using errcode='55000'; end if;
    if exists(select from private.plan_media_sources_v3 s where s.epoch=e and
      ((tg_op<>'INSERT' and (old.organization_id,old.resource_type,old.resource_id)=(h.org,'site_plans',s.plan)) or
       (tg_op<>'DELETE' and (new.organization_id,new.resource_type,new.resource_id)=(h.org,'site_plans',s.plan))))
      then raise exception 'PLAN_MEDIA_HELD' using errcode='55000'; end if;
    if tg_op<>'INSERT' then a:=old.asset_id; end if;
    if tg_op<>'DELETE' then b:=new.asset_id; end if;
  else
    if tg_op<>'INSERT' then a:=old.id; k:=sha256(convert_to(old.object_key,'UTF8')); end if;
    if tg_op<>'DELETE' then b:=new.id; l:=sha256(convert_to(new.object_key,'UTF8')); end if;
  end if;
  if exists(select from private.plan_media_sources_v3 s where s.epoch=e
     and (s.asset in (a,b) or s.key_hash in (k,l)))
    then raise exception 'PLAN_MEDIA_HELD' using errcode='55000'; end if;
  return null;
end $$;
revoke all on function private.plan_media_producer_v3() from public,anon,authenticated,service_role;
do $$
declare rel regclass;
begin
  foreach rel in array array['public.tenant_media_objects'::regclass,'public.tenant_media_links'::regclass,
    'public.site_plans'::regclass] loop
    execute format('create trigger bt_media_source_rows after insert or update or delete on %s for each row execute function private.plan_media_producer_v3()',rel);
    execute format('create trigger bt_media_source_truncate before truncate on %s for each statement execute function private.plan_media_producer_v3()',rel);
    execute format('alter table %s enable always trigger bt_media_source_rows',rel);
    execute format('alter table %s enable always trigger bt_media_source_truncate',rel);
  end loop;
end $$;

-- In one transaction pin the actual linked source set, never an operator
-- list of keys. The versioned singleton also fences old snapshots.
create function private.seal_plan_media_v3(p_epoch uuid) returns void
language plpgsql security invoker set search_path='' as $$
declare
  h private.plan_job_holds_v3%rowtype;
  secondary record;
  retained boolean:=false;
begin
  if current_setting('transaction_isolation')<>'read committed' or pg_is_in_recovery() then
    raise exception 'PLAN_MEDIA_CLOSED' using errcode='55000'; end if;
  perform from private.plan_v3_fence where singleton for share nowait;
  select * into strict h from private.plan_job_holds_v3
    where epoch=p_epoch and released_at is null and installation is not null for share nowait;
  perform from private.plan_media_seal_v3 where singleton and epoch is null for update nowait;
  if not found or private.plan_v3_ingress_clear(h.org,h.site) is not true then
    raise exception 'PLAN_MEDIA_CLOSED' using errcode='55000'; end if;
  insert into private.plan_media_sources_v3(epoch,plan,asset,key_hash)
    select h.epoch,s.plan,s.asset,sha256(convert_to(s.source->>'key','UTF8'))
    from private.plan_preparation_sources s
    join private.plan_preparation j on (j.org,j.site,j.plan,j.asset,j.source)=(s.org,s.site,s.plan,s.asset,s.source)
    where s.org=h.org and s.site=h.site and s.source->>'provider'='r2' and s.source->>'bucket'='documents'
      and j.version=1 and j.payload is not null and j.r2_manifest->>'store'='kv';
  if not found or (select count(*) from private.plan_media_sources_v3 where epoch=h.epoch)
    <> (select count(*) from public.site_plans where organization_id=h.org and chantier_id=h.site
      and deleted_at is null and file_deleted_at is null and replaced_by_plan_id is null
      and is_latest_revision is not false and file_type in ('pdf','image'))
    or exists(select from private.plan_media_sources_v3 s join public.tenant_media_links l
      on (l.organization_id,l.resource_type,l.resource_id)=(h.org,'site_plans',s.plan)
      where s.epoch=h.epoch and l.asset_id<>s.asset)
    or exists(select from private.plan_media_sources_v3 s join public.tenant_media_objects m
      on m.id<>s.asset and m.provider='r2' and sha256(convert_to(m.object_key,'UTF8'))=s.key_hash
      where s.epoch=h.epoch)
    then raise exception 'PLAN_MEDIA_CLOSED' using errcode='55000'; end if;

  -- Allow at most one retained link in the entire inventory. It must
  -- identify the very same document on one soft-deleted plan. Never
  -- import, restore, unlink or count that plan as an active source.
  for secondary in
    select s.plan,s.asset,l.organization_id,l.resource_type,l.resource_id
      from private.plan_media_sources_v3 s join public.tenant_media_links l on l.asset_id=s.asset
      where s.epoch=h.epoch and (l.organization_id,l.resource_type,l.resource_id)
        is distinct from (h.org,'site_plans'::text,s.plan)
      for share of l nowait
  loop
    if retained or (secondary.organization_id,secondary.resource_type) is distinct from (h.org,'site_plans'::text)
      or secondary.resource_id is null or secondary.resource_id=secondary.plan
      or (select count(*) from public.site_plans where id=secondary.resource_id)<>1
      or (select count(*) from public.tenant_media_links where organization_id=h.org
            and resource_type='site_plans' and resource_id=secondary.resource_id)<>1
      or (select count(*) from pg_trigger where tgrelid in
        ('public.tenant_media_objects'::regclass,'public.tenant_media_links'::regclass,'public.site_plans'::regclass)
        and ((tgname='bt_media_source_rows' and tgtype=29) or (tgname='bt_media_source_truncate' and tgtype=34))
        and tgenabled='A' and tgqual is null and tgattr=''::int2vector and tgnargs=0
        and not tgdeferrable and tgfoid='private.plan_media_producer_v3()'::regprocedure)<>6
      or not exists(select from pg_proc p where p.oid='private.plan_media_producer_v3()'::regprocedure
        and p.prosecdef and p.provolatile='v' and p.proconfig=array['search_path=""']
        and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='3717e54a738b4c803fba77f723aded5603a9c709ccfb1ca3fbf51d39f578b568')
      then raise exception 'PLAN_MEDIA_CLOSED' using errcode='55000'; end if;
    perform from public.site_plans p
      where p.organization_id=h.org and p.chantier_id=h.site and p.id=secondary.resource_id
        and p.file_type='pdf' and p.deleted_at is not null and isfinite(p.deleted_at)
        and p.deleted_at<=clock_timestamp() and p.file_deleted_at is null and p.replaced_by_plan_id is null
        and p.uri='btmedia://'||secondary.asset::text for share nowait;
    if not found then raise exception 'PLAN_MEDIA_CLOSED' using errcode='55000'; end if;
    retained:=true;
  end loop;
  update private.plan_media_seal_v3 set epoch=h.epoch where singleton;
end $$;
revoke all on function private.seal_plan_media_v3(uuid) from public,anon,authenticated,service_role;

-- Offline recovery only, after the job hold is retired and D1 disarmed.
create function private.unseal_plan_media_v3(p_epoch uuid) returns void
language plpgsql security invoker set search_path='' as $$
begin
  perform from private.plan_v3_authority where singleton and d1_baseline is null for share nowait;
  if not found then raise exception 'PLAN_MEDIA_CLOSED' using errcode='55000'; end if;
  update private.plan_media_seal_v3 set epoch=null where singleton and epoch=p_epoch and
    exists(select from private.plan_job_holds_v3 h where h.epoch=p_epoch and h.released_at is not null);
  if not found then raise exception 'PLAN_MEDIA_CLOSED' using errcode='55000'; end if;
end $$;
revoke all on function private.unseal_plan_media_v3(uuid) from public,anon,authenticated,service_role;
