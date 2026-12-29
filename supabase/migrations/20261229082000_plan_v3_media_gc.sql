-- Apply atomically after plan_v3_ingress while inactive. Replace only the
-- existing service RPC, retaining its owner, ACL and return shape.
set local lock_timeout='1500ms';
do $$
declare rpc regprocedure:='public.server_claim_media_gc_candidates(integer)'::regprocedure;
begin
  if has_function_privilege('anon',rpc,'execute')
    or has_function_privilege('authenticated',rpc,'execute')
    or not has_function_privilege('service_role',rpc,'execute')
    or not exists (
      select from pg_catalog.pg_proc p
      where p.oid=rpc and p.prosecdef
        and p.proowner=(select relowner from pg_catalog.pg_class where oid='private.plan_v3_fence'::regclass)
        and p.proowner=(select relowner from pg_catalog.pg_class where oid='private.plan_v3_authority'::regclass)
    )
  then raise exception 'PLAN_V3_MEDIA_GC_ACL' using errcode='55000'; end if;
  perform 1 from private.plan_v3_fence
    where singleton and org is null and drain_org is null for update;
  if not found then raise exception 'PLAN_V3_DRAIN_REQUIRED' using errcode='55000'; end if;
  perform 1 from private.plan_v3_authority
    where singleton and org is null and d1_baseline is null for update;
  if not found then raise exception 'PLAN_V3_DRAIN_REQUIRED' using errcode='55000'; end if;
end $$;

create or replace function public.server_claim_media_gc_candidates(p_limit integer default 100)
returns table (asset_id uuid, provider text, bucket text, object_key text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  f private.plan_v3_fence%rowtype;
  target private.plan_v3_authority%rowtype;
  protected_org uuid;
begin
  -- Match the switch lock order even while inactive. An already returned
  -- batch still needs to finish outside PostgreSQL before the cutover.
  select * into strict f from private.plan_v3_fence where singleton for share;
  select * into strict target from private.plan_v3_authority where singleton for share;
  if target.org is not null and (target.org,target.site) is distinct from (f.org,f.site) then
    raise exception 'PLAN_V3_MEDIA_GC_SCOPE' using errcode='55000';
  end if;
  -- Unlinked objects have no reliable site. Exclude the protected tenant
  -- before locking and limiting the batch so other tenants can still run.
  protected_org:=coalesce(f.org,f.drain_org);
  return query
  with candidates as (
    select a.id
    from public.tenant_media_objects a
    where (
      (a.status = 'delete_pending' and a.updated_at < now() - interval '1 hour')
      or (a.status = 'pending' and a.created_at < now() - interval '24 hours')
      or (a.status = 'ready' and a.completed_at < now() - interval '24 hours')
    )
      and (protected_org is null or a.organization_id <> protected_org)
      and not exists (
        select 1 from public.tenant_media_links l where l.asset_id = a.id
      )
    order by a.updated_at
    for update skip locked
    limit least(greatest(coalesce(p_limit, 100), 1), 500)
  ), claimed as (
    update public.tenant_media_objects a
    set status = 'delete_pending', updated_at = now()
    from candidates c
    where a.id = c.id
    returning a.id, a.provider, a.bucket, a.object_key
  )
  select c.id, c.provider, c.bucket, c.object_key from claimed c;
end $$;
