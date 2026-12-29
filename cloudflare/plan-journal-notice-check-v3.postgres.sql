-- Operator-side condition only. Install after the journal and notice gate.
-- No trigger, table change, permission grant, consent check or provider call.
-- Call from the existing restricted notice authority in the SAME transaction
-- as its insert into grants, checkouts or submissions. Do not call on opt-out,
-- revocation, preference changes, provider feedback or receipt reconciliation.
-- Compare the D1 attempt's generation, not its reserve-local revision.
create function private.plan_v3_journal_notice_check(
  p_org uuid,p_site text,p_baseline uuid,p_generation uuid,p_nonce text
) returns boolean language plpgsql volatile security definer set search_path='' set lock_timeout='300ms' as $$
declare witness jsonb; pin text; head private.plan_v3_journal_projections%rowtype;
begin
  if p_org is null or p_site is null or p_baseline is null or p_generation is null
    or p_nonce is null or p_nonce !~ '^[0-9a-f]{32}$'
    or current_setting('role')<>'none' or not exists(
      select from pg_catalog.pg_roles r
      where r.rolname=session_user and r.rolcanlogin and not r.rolinherit and not r.rolsuper
        and not r.rolbypassrls and not r.rolcreaterole and not r.rolcreatedb and not r.rolreplication
        and r.rolname not in ('postgres','anon','authenticated','service_role','authenticator')
        and not exists(select from pg_catalog.pg_auth_members m where m.member=r.oid)
        and has_table_privilege(r.oid,'private.plan_notice_grants','INSERT')
        and has_table_privilege(r.oid,'private.plan_notice_checkouts','INSERT')
        and has_table_privilege(r.oid,'private.plan_notice_submissions','INSERT')
        and not exists(select from private.plan_v3_journal_scopes s
          where r.oid in (s.authorizer,s.projector,s.reader)))
  then raise exception 'PLAN_NOTICE_JOURNAL_DENIED' using errcode='55000'; end if;
  witness:=public.server_plan_fence_probe_v3(p_org,p_site,p_baseline,p_nonce);
  select s.fence_epoch into pin from private.plan_v3_journal_scopes s
    where (s.org,s.site,s.epoch)=(p_org,p_site,p_baseline) and not s.revoked for share;
  if not found or witness->>'challenge' is distinct from p_nonce or witness->>'epoch' is distinct from pin
  then raise exception 'PLAN_NOTICE_JOURNAL_DENIED' using errcode='55000'; end if;
  select * into head from private.plan_v3_journal_projections p
    where (p.org,p.site,p.epoch)=(p_org,p_site,p_baseline) order by p.revision desc limit 1;
  if not found or head.generation<>p_generation or exists(
    select from private.plan_v3_journal_operations o
    where (o.org,o.site,o.epoch)=(p_org,p_site,p_baseline) and o.revision>head.revision)
  then raise exception 'PLAN_NOTICE_JOURNAL_DENIED' using errcode='55000'; end if;
  return true;
end $$;
revoke all on function private.plan_v3_journal_notice_check(uuid,text,uuid,uuid,text)
  from public,anon,authenticated,service_role;
