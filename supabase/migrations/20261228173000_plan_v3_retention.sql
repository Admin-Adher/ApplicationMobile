-- Install atomically after plan_v3_publication during a deployment freeze.
-- Stop external writers and drain previously issued URLs, jobs and media
-- transports first. This migration grants no access and never enables D1.
do $$
begin
  perform 1 from private.plan_v3_fence where singleton and org is null for update;
  if not found then raise exception 'PLAN_V3_DRAIN_REQUIRED' using errcode='55000'; end if;
  perform 1 from private.plan_v3_authority
    where singleton and org is null and d1_baseline is null for update;
  if not found then raise exception 'PLAN_V3_DRAIN_REQUIRED' using errcode='55000'; end if;
end $$;

-- A transport UPDATE is how both the cleanup scheduler and the transport
-- RPC acquire ownership. Reject it before the transaction can return a
-- ticket or a deletion lease. Check both row images and the final values.
-- The same shared lock used by the D1 switch drains pending transactions.
create function private.plan_v3_retention_guard() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  target private.plan_v3_authority%rowtype;
  item public.reserve_outbox_operations%rowtype;
  side integer;
  protected boolean;
begin
  select * into strict target from private.plan_v3_authority where singleton for share;
  if target.d1_baseline is null then
    if tg_op='DELETE' then return old; end if;
    return null;
  end if;
  if tg_op='TRUNCATE' then
    raise exception 'PLAN_V3_RETENTION_FENCED' using errcode='55000';
  end if;

  if tg_table_name='plan_transport_groups' then
    if (tg_op<>'INSERT' and (old.org,old.site)=(target.org,target.site))
       or (tg_op<>'DELETE' and (new.org,new.site)=(target.org,target.site)) then
      raise exception 'PLAN_V3_RETENTION_FENCED' using errcode='55000';
    end if;
    return null;
  end if;

  -- Receipts have no tenant columns. Reserve IDs are primary keys. A
  -- conflicting creation tombstone or a link into the protected plan wins.
  -- Keep unassignable reserve receipts during the pilot. They cannot safely
  -- be attributed to a different site. Do not retain other entity families.
  for side in 1..2 loop
    if side=1 then
      if tg_op='INSERT' then continue; end if;
      item:=old;
    else
      if tg_op='DELETE' then continue; end if;
      item:=new;
    end if;
    if item.entity_type<>'reserve' then continue; end if;
    protected:=exists (
      select from private.plan_v3_creations c
      where c.org=target.org and c.site=target.site
        and (c.operation=item.operation_id or c.reserve_id=item.entity_id)
    ) or not exists (
      select from public.reserves r where r.id=item.entity_id
        and (r.organization_id<>target.org or
          (r.organization_id=target.org and r.chantier_id<>target.site and not exists (
            select from public.site_plans p
            where p.organization_id=target.org and p.chantier_id=target.site and p.id=r.plan_id
          )))
    );
    if protected then
      -- A mixed retention sweep must still remove unrelated rows and report
      -- the correct deleted count. Do not simulate a successful new receipt.
      if tg_op='DELETE' then return null; end if;
      raise exception 'PLAN_V3_RETENTION_FENCED' using errcode='55000';
    end if;
  end loop;
  if tg_op='DELETE' then return old; end if;
  return null;
end $$;
revoke all on function private.plan_v3_retention_guard() from public,anon,authenticated,service_role;

create trigger bt_v3_retain_changes after insert or update on public.reserve_outbox_operations
  for each row execute function private.plan_v3_retention_guard();
create trigger bt_v3_retain_delete before delete on public.reserve_outbox_operations
  for each row execute function private.plan_v3_retention_guard();
create trigger bt_v3_retain_truncate before truncate on public.reserve_outbox_operations
  for each statement execute function private.plan_v3_retention_guard();
alter table public.reserve_outbox_operations enable always trigger bt_v3_retain_changes;
alter table public.reserve_outbox_operations enable always trigger bt_v3_retain_delete;
alter table public.reserve_outbox_operations enable always trigger bt_v3_retain_truncate;

create trigger bt_v3_retain_changes after insert or update or delete on private.plan_transport_groups
  for each row execute function private.plan_v3_retention_guard();
create trigger bt_v3_retain_truncate before truncate on private.plan_transport_groups
  for each statement execute function private.plan_v3_retention_guard();
alter table private.plan_transport_groups enable always trigger bt_v3_retain_changes;
alter table private.plan_transport_groups enable always trigger bt_v3_retain_truncate;

-- Extend the existing switch and operator check. A missing guard or a
-- live or undated pending job prevents activation. A wall clock cannot
-- prove external requests have stopped. Keep the independent fence.
create or replace function private.plan_v3_d1_locked(p_org uuid,p_site text,p_baseline uuid) returns boolean
language plpgsql volatile security definer set search_path='' as $$
begin
  if p_baseline is null or private.plan_v3_authority_locked(p_org,p_site) is not true then
    return false;
  end if;
  return exists (
    select from private.plan_v3_authority where singleton and org=p_org and site=p_site
      and d1_baseline=p_baseline
  ) and not exists (
    select from private.plan_transport_groups g
    where g.org=p_org and g.site=p_site and (g.ticket is not null or g.lease is not null)
      and (g.deadline is null or g.deadline>clock_timestamp())
  ) and not exists (
    select from private.plan_preparation j
    where j.org=p_org and j.site=p_site and (j.ticket is not null or j.lease is not null)
      and (j.deadline is null or j.deadline>clock_timestamp())
  ) and not exists (
    select from (
      select rel,'bt_v3_sheet_scope' as name,29 as kind,
        'private.plan_v3_sheet_scope()'::regprocedure as proc,false as deferred
        from unnest(private.plan_v3_sheet_relations()) as required(rel)
      union all values
        ('public.reserve_outbox_operations'::regclass,'bt_v3_retain_changes',21,
          'private.plan_v3_retention_guard()'::regprocedure,false),
        ('public.reserve_outbox_operations'::regclass,'bt_v3_retain_delete',11,
          'private.plan_v3_retention_guard()'::regprocedure,false),
        ('public.reserve_outbox_operations'::regclass,'bt_v3_retain_truncate',34,
          'private.plan_v3_retention_guard()'::regprocedure,false),
        ('private.plan_transport_groups'::regclass,'bt_v3_retain_changes',29,
          'private.plan_v3_retention_guard()'::regprocedure,false),
        ('private.plan_transport_groups'::regclass,'bt_v3_retain_truncate',34,
          'private.plan_v3_retention_guard()'::regprocedure,false),
        ('public.tenant_media_links'::regclass,'bt_v3_keep_sheet_link',11,
          'private.plan_v3_keep_sheet_link()'::regprocedure,false),
        ('private.plan_v3_creations'::regclass,'bt_v3_creation_commit',5,
          'private.plan_v3_created()'::regprocedure,true),
        ('private.plan_v3_receipts'::regclass,'bt_v3_d1_receipt',23,
          'private.plan_v3_d1_receipt()'::regprocedure,false)
    ) expected where not exists (
      select from pg_catalog.pg_trigger t
      where t.tgrelid=expected.rel and t.tgname=expected.name and t.tgtype=expected.kind
        and t.tgenabled='A' and t.tgqual is null and t.tgattr=''::int2vector
        and t.tgfoid=expected.proc and t.tgdeferrable=expected.deferred and t.tginitdeferred=expected.deferred
    )
  );
end $$;
