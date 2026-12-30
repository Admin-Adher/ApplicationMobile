-- Run as postgres after 20261226140000_plan_transport.sql. No caller records,
-- media files, cron dispatch, network calls or persistent changes required.
begin;
set local lock_timeout='1500ms';
do $test$
declare
  tenant uuid:=gen_random_uuid();
  selected text:=gen_random_uuid()::text;
  other text:=gen_random_uuid()::text;
  token uuid;
  orphan uuid:=gen_random_uuid();
  removal jsonb;
  synthetic text:=repeat('x',120);
begin
  if current_user<>'postgres' then raise exception 'test requires postgres'; end if;
  if has_function_privilege('authenticated','public.server_claim_plan_transport(uuid)','execute')
    or has_function_privilege('anon','public.server_finish_plan_transport(uuid,jsonb)','execute')
    or has_function_privilege('service_role','private.next_plan_transport_ticket(boolean)','execute')
    or has_table_privilege('authenticated','private.plan_transport_budget','select')
    or has_table_privilege('service_role','private.plan_transport_groups','update')
    then raise exception 'transport privilege leak'; end if;
  if not pg_try_advisory_xact_lock(340317409) then raise exception 'queue busy'; end if;
  update private.plan_transport_budget set enabled=false,manual=true,remaining=2,
    scope_org=tenant,scope_site=selected,store='kv' where singleton;
  insert into private.plan_preparation(org,site,plan,asset,source,etag,payload,finished)
    values (tenant,selected,'a',gen_random_uuid(),'{}','first',synthetic,now()),
           (tenant,selected,'b',gen_random_uuid(),'{}','second',synthetic,now()),
           (tenant,other,'c',gen_random_uuid(),'{}','other',synthetic,now()+interval '1 minute');
  if private.next_plan_transport_ticket(true) is not null then raise exception 'disabled'; end if;
  update private.plan_transport_budget set enabled=true where singleton;
  if private.next_plan_transport_ticket(false) is not null then raise exception 'automatic mode'; end if;
  token:=private.next_plan_transport_ticket(true);
  if token is null or not exists(select 1 from private.plan_preparation
      where org=tenant and site=selected and plan='a' and ticket=token and r2_attempts=1)
    then raise exception 'site isolation'; end if;
  if private.next_plan_transport_ticket(true) is not null then raise exception 'parallel dispatch'; end if;
  if (select remaining from private.plan_transport_budget where singleton)<>1 then raise exception 'credits'; end if;
  -- No current file/link exists for the synthetic row.
  if public.server_claim_plan_transport(token) is not null then raise exception 'unlinked source'; end if;
  update private.plan_preparation set deadline=now()-interval '1 second'
    where org=tenant and site=selected and plan='a';
  if private.next_plan_transport_ticket(true) is null then raise exception 'expired lease'; end if;
  update private.plan_preparation set ticket=null,deadline=null,r2_retry_at=now() where org=tenant;
  if private.next_plan_transport_ticket(true) is not null then raise exception 'budget exceeded'; end if;
  if exists(select 1 from private.plan_preparation where org=tenant and site=other and r2_attempts<>0)
    then raise exception 'other site changed'; end if;

  insert into private.plan_transport_groups(id,org,site,store,retry_at) values(orphan,tenant,selected,'r2',now());
  update private.plan_preparation set r2_manifest=jsonb_build_object('id',orphan,'store','r2')
    where org=tenant and site=selected and plan='a';
  if private.next_plan_transport_ticket(true) is not null then raise exception 'live group cleanup'; end if;
  update private.plan_preparation set source='{"revision":2}' where org=tenant and site=selected and plan='a';
  if not exists(select 1 from private.plan_preparation where org=tenant and site=selected and plan='a'
      and r2_manifest is null and r2_attempts=0 and payload=synthetic)
    then raise exception 'replacement invalidation'; end if;
  token:=private.next_plan_transport_ticket(true);
  removal:=public.server_claim_plan_transport(token);
  if removal->>'remove' is distinct from orphan::text or removal->>'store' is distinct from 'r2'
    then raise exception 'orphan cleanup backend'; end if;
  if public.server_claim_plan_transport(token) is not null then raise exception 'replayed ticket'; end if;
  if not public.server_finish_plan_transport((removal->>'lease')::uuid,null) then raise exception 'cleanup'; end if;
  if public.server_finish_plan_transport((removal->>'lease')::uuid,null) then raise exception 'replayed receipt'; end if;
end $test$;
rollback;
