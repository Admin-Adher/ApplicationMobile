-- Install atomically after plan-exclusion-storage-v3.media. No new role, grants,
-- flags, triggers, DML, cron or transport. Only the private storage probe
-- may later receive EXECUTE on this function and USAGE on private.
set local lock_timeout='500ms';
create function private.plan_storage_source_v3(p_org uuid,p_site text,p_baseline uuid,
    p_challenge text,p_time bigint)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  held private.plan_job_holds_v3%rowtype;
  witness jsonb;
  catalog jsonb;
  media boolean;
begin
  if pg_is_in_recovery() or current_setting('transaction_isolation')<>'read committed'
      or current_setting('transaction_read_only')<>'off' or current_setting('session_replication_role')<>'origin'
      or p_time is null or abs(extract(epoch from clock_timestamp())*1000-p_time)>5000
      or p_challenge is null or p_challenge !~ '^[a-f0-9]{32}$'
  then raise exception 'PLAN_STORAGE_CLOSED' using errcode='55000'; end if;

  -- Never acquire or release a job hold from storage. This check uses
  -- the existing guard, with its exact, already installed epoch.
  select * into strict held from private.plan_job_holds_v3
    where org=p_org and site=p_site and baseline=p_baseline and released_at is null
      and epoch is not null and installation is not null;
  witness:=public.server_plan_job_hold_v3(p_org,p_site,held.adapter,p_baseline,
    held.installation,held.epoch,p_challenge,p_time);
  if witness is distinct from jsonb_build_object('installation',held.installation,
       'epoch',held.epoch,'challenge',p_challenge)
  then raise exception 'PLAN_STORAGE_CLOSED' using errcode='55000'; end if;

  -- Count from the actual site, never just from the prepared subset.
  -- Every missing link, stale preparation, image or unsealed manifest
  -- must prevent the handoff. No raw file or URL leaves the database.
  with sheets as materialized (
    select p.id,p.file_type from public.site_plans p
      where p.organization_id=p_org and p.chantier_id=p_site and p.deleted_at is null
        and p.file_deleted_at is null and p.replaced_by_plan_id is null
        and p.is_latest_revision is not false and p.file_type in ('pdf','image')
      order by p.id limit 101
  ), ready as (
    select p.id,j.asset,s.source->>'key' as object_key,j.etag,j.r2_manifest
    from sheets p
    join private.plan_preparation_sources s on s.org=p_org and s.site=p_site and s.plan=p.id
    join private.plan_preparation j
      on (j.org,j.site,j.plan,j.asset,j.source)=(s.org,s.site,s.plan,s.asset,s.source)
    where p.file_type='pdf' and s.source->>'provider'='r2' and s.source->>'bucket'='documents'
      and j.version=1 and j.payload is not null and j.ticket is null and j.lease is null
      and j.r2_manifest->>'store'='kv' and octet_length(j.r2_manifest::text)<=4096
      and octet_length(j.etag)<=128 and octet_length(s.source->>'key')<=1024
  )
  select jsonb_agg(jsonb_build_array(id,asset,object_key,etag,r2_manifest) order by id)
    into catalog from ready
    having count(*) between 1 and 100 and count(distinct id)=count(*)
      and count(*)=(select count(*) from sheets);
  if catalog is null then raise exception 'PLAN_STORAGE_CLOSED' using errcode='55000'; end if;

  perform from private.plan_media_seal_v3 where singleton and epoch=held.epoch for share nowait;
  media:=found and
    exists(select from pg_proc p where p.oid='private.plan_media_producer_v3()'::regprocedure
      and p.prosecdef and p.provolatile='v' and p.proconfig=array['search_path=""']
      and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='a0acddb367cb6362732f98f937475101ed4faa22634d2f5f809b4c376333483e') and
    (select count(*) from private.plan_media_sources_v3 s where s.epoch=held.epoch)=jsonb_array_length(catalog)
    and not exists(select from jsonb_array_elements(catalog) entry where not exists(
      select from private.plan_media_sources_v3 s where s.epoch=held.epoch and s.plan=entry->>0
        and s.asset=(entry->>1)::uuid and s.key_hash=sha256(convert_to(entry->>2,'UTF8'))))
    and (select count(*) from pg_trigger where tgrelid in
      ('public.tenant_media_objects'::regclass,'public.tenant_media_links'::regclass,'public.site_plans'::regclass)
      and ((tgname='bt_media_source_rows' and tgtype=29) or (tgname='bt_media_source_truncate' and tgtype=34))
      and tgenabled='A' and tgqual is null and tgattr=''::int2vector and tgnargs=0
      and not tgdeferrable and tgfoid='private.plan_media_producer_v3()'::regprocedure)=6;

  -- Until both plan membership and the source keys are sealed, unlinked
  -- pending uploads have no reliable site. Once sealed, unrelated uploads
  -- cannot join this scope and must not quarantine an independent pilot.
  return jsonb_build_object('epoch',held.epoch,'challenge',p_challenge,'catalog',catalog,'media',media,
    'pending',exists(select from public.tenant_media_objects m where m.organization_id=p_org
      and m.provider='r2' and m.status in ('pending','delete_pending')
      and (media is not true or exists(select from private.plan_media_sources_v3 s where s.epoch=held.epoch
        and (s.asset=m.id or s.key_hash=sha256(convert_to(m.object_key,'UTF8')))))));
end $$;
revoke all on function private.plan_storage_source_v3(uuid,text,uuid,text,bigint)
  from public,anon,authenticated,service_role;
