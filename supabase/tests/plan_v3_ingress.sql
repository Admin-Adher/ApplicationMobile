-- Disposable PG17 fixture only. No HTTP, live job, media mutation or secret.
\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'bt_v3_test' or current_user<>'postgres'
     or current_setting('server_version_num')::integer / 10000 <> 17
     or to_regprocedure('private.fixture_refresh_index()') is null
     or to_regnamespace('net') is not null
     or exists(select from private.plan_v3_fence where org is not null)
     or exists(select from private.plan_v3_authority where org is not null)
  then raise exception 'Disposable inactive fixture required'; end if;
end $$;

begin;
-- Extend only the disposable transport fixture.
create schema net;
create table net.wakeups(ticket uuid primary key);
create function net.http_post(url text,body jsonb,timeout_milliseconds integer)
returns bigint language plpgsql as $$
begin
  if (body-'ticket')<>'{}'::jsonb or timeout_milliseconds<>110000
    then raise exception 'Unexpected wakeup'; end if;
  insert into net.wakeups values((body->>'ticket')::uuid);
  return 1;
end $$;
alter table private.plan_preparation
  add column attempts int not null default 0,
  add column retry_at timestamptz not null default now(), add column last_error text,
  add primary key(org,site,plan);
create function public.server_finish_plan_preparation(p_lease uuid,p_payload text,p_etag text,p_error text)
returns boolean language sql as $$select false$$;
revoke all on function public.server_finish_plan_preparation(uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.server_finish_plan_preparation(uuid,text,text,text) to service_role;
delete from private.plan_transport_groups;
delete from private.plan_preparation;
insert into private.plan_preparation(org,site,plan,asset,source,version) values
  ('00000000-0000-0000-0000-000000000001','site','p',gen_random_uuid(),'{}',1),
  ('00000000-0000-0000-0000-000000000001','other','q',gen_random_uuid(),'{}',1),
  ('00000000-0000-0000-0000-000000000002','site','r',gen_random_uuid(),'{}',1);
insert into private.plan_transport_groups(id,org,site,store,retry_at) values
  (gen_random_uuid(),'00000000-0000-0000-0000-000000000001','site','kv',now()),
  (gen_random_uuid(),'00000000-0000-0000-0000-000000000001','other','r2',now());
update private.plan_transport_budget set enabled=true,manual=false,
  scope_org='00000000-0000-0000-0000-000000000001',scope_site='site',store='kv',remaining=5;
-- This in-flight claim predates the migration.
update private.plan_preparation set lease=gen_random_uuid(),deadline=now()+interval '60 seconds'
  where plan='p';
\ir ../migrations/20261229081000_plan_v3_ingress.sql

do $$
declare
  o uuid:='00000000-0000-0000-0000-000000000001'; b uuid:=gen_random_uuid();
  old_lease uuid; j jsonb; role_name text;
begin
  foreach role_name in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(role_name,'private.plan_v3_ingress_jobs','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      or has_function_privilege(role_name,'private.plan_v3_ingress_queue()','EXECUTE')
      or has_function_privilege(role_name,'private.plan_v3_ingress_arm()','EXECUTE')
      or has_function_privilege(role_name,'private.plan_v3_ingress_clear(uuid,text)','EXECUTE')
      or has_function_privilege(role_name,'public.server_finish_plan_preparation(uuid,text,text,text)','EXECUTE')
         is distinct from (role_name='service_role')
      or has_function_privilege(role_name,'public.server_finish_plan_transport(uuid,jsonb)','EXECUTE')
         is distinct from (role_name='service_role')
    then raise exception 'Ingress privileges changed'; end if;
  end loop;
  if (select count(*) from private.plan_v3_ingress_jobs)<>1
    or private.plan_v3_ingress_clear(o,'site') is not false
  then raise exception 'Existing work was forgotten'; end if;
  select lease into strict old_lease from private.plan_preparation where plan='p';
  update private.plan_v3_fence set drain_org=o,drain_site='site';
  begin
    update private.plan_v3_fence set org=o,site='site';
    raise exception 'Unfinished preparation admitted';
  exception when sqlstate '55000' then
    if sqlerrm<>'PLAN_V3_QUEUE_NOT_DRAINED' then raise; end if;
  end;
  if not public.server_finish_plan_preparation(old_lease,null,null,'renderer')
    or public.server_finish_plan_preparation(old_lease,null,null,'renderer')
    or private.plan_v3_ingress_clear(o,'site') is not true
  then raise exception 'Invalid preparation completion'; end if;
  -- V1 can dispatch both foreign assignments while V2 must skip the scope.
  update private.plan_preparation set retry_at=now() where plan='p';
  if private.dispatch_plan_preparation(3)<>2 then raise exception 'Wrong dispatch count'; end if;
  if (select count(*) from net.wakeups)<>2
    or (select count(*) from private.plan_preparation where plan in ('q','r') and ticket is not null)<>2
    or exists(select from private.plan_preparation where plan='p' and ticket is not null)
    or private.next_plan_transport_ticket(false) is not null
    or (select remaining from private.plan_transport_budget)<>5
  then raise exception 'Wrong selective dispatch'; end if;
  begin
    update private.plan_preparation set ticket=gen_random_uuid() where plan='p';
    raise exception 'Stale scheduler admitted';
  exception when sqlstate '55000' then
    if sqlerrm<>'PLAN_V3_QUEUE_CLOSED' then raise; end if;
  end;

  update private.plan_v3_fence set drain_org=null,drain_site=null;
  begin
    j:=public.server_claim_plan_transport(private.next_plan_transport_ticket(false));
    if j->>'store' is distinct from 'kv' then raise exception 'Missing stale claim'; end if;
    update private.plan_transport_groups set deadline=now()-interval '2 hours' where lease=(j->>'lease')::uuid;
    if public.server_finish_plan_transport((j->>'lease')::uuid,null)
      then raise exception 'Expired finish'; end if;
    update private.plan_transport_groups set lease=null,deadline=null where site='site';
    if private.plan_v3_ingress_clear(o,'site') is not false then raise exception 'Lost claim'; end if;
    update private.plan_v3_fence set org=o,site='site';
    raise exception 'Age or row replacement silently cleared a claim';
  exception when sqlstate '55000' then
    if sqlerrm<>'PLAN_V3_QUEUE_NOT_DRAINED' then raise; end if;
  end;
  update private.plan_v3_fence set org=o,site='site';
  perform private.plan_v3_authority_switch(o,'site',true,repeat('ca31',8));
end $$;
commit;
do $$
declare
  o uuid:='00000000-0000-0000-0000-000000000001'; b uuid:=gen_random_uuid();
  j jsonb; tr record; manifest jsonb; fp jsonb;
begin
  perform private.plan_v3_d1_switch(o,'site',b,true,repeat('ca32',8));
  if private.plan_v3_d1_locked(o,'site',b) is not true then raise exception 'Pilot not locked'; end if;
  if private.dispatch_plan_preparation(3)<>0 then raise exception 'Pilot dispatched'; end if;
  -- Existing legacy clients can still request other cleanup work.
  update private.plan_transport_budget set scope_site='other';
  j:=public.server_claim_plan_transport(private.next_plan_transport_ticket(false));
  if j->>'store' is distinct from 'r2'
    or not public.server_finish_plan_transport((j->>'lease')::uuid,null)
  then raise exception 'Unrelated cleanup blocked'; end if;
  if exists(select from private.plan_v3_ingress_jobs)
  then raise exception 'Unrelated cleanup not acknowledged'; end if;
  -- The second site still has a V1 dispatch. Complete and convert that
  -- page, including its quota charge and the existing V2 publication RPC.
  update private.plan_preparation set ticket=null,lease=gen_random_uuid(),
    asset='cccccccc-cccc-cccc-cccc-cccccccccccc',deadline=now()+interval '60 seconds'
    where plan='q' and ticket is not null;
  if (select public.server_finish_plan_preparation(lease,repeat('x',100),'test',null)
      from private.plan_preparation where plan='q') is not true
  then raise exception 'Foreign V1 completion blocked'; end if;
  j:=public.server_claim_plan_transport(private.next_plan_transport_ticket(false));
  if j->>'plan' is distinct from 'q' or (select remaining from private.plan_transport_budget)<>4
    or not exists(select from private.plan_v3_ingress_jobs
      where operation='publish' and lease=(j->>'lease')::uuid and org=o and site='other')
  then raise exception 'Foreign V2 conversion blocked or mischarged'; end if;
  fp:=jsonb_build_object('bytes',10,'sha256',repeat('a',64));
  manifest:=jsonb_build_object('id',j->>'lease','store','kv','version',2,
    'binding',repeat('b',64),'image',fp,'geometry',fp,'detail',fp);
  if public.server_finish_plan_transport((j->>'lease')::uuid,manifest) is not true
  then raise exception 'Foreign V2 completion blocked'; end if;
  if public.server_finish_plan_transport((j->>'lease')::uuid,manifest)
    or exists(select from private.plan_v3_ingress_jobs)
  then raise exception 'Foreign V2 replay or leaked hold'; end if;
  for tr in select tgrelid::regclass as rel,tgname from pg_trigger where tgname like 'bt_v3_ingress_%' loop
    begin
      execute format('alter table %s disable trigger %I',tr.rel,tr.tgname);
      if private.plan_v3_d1_locked(o,'site',b) is not false then raise exception 'Missing gate undetected'; end if;
      raise exception 'rollback fixture' using errcode='ZX001';
    exception when sqlstate 'ZX001' then null;
    end;
  end loop;
end $$;
select private.plan_v3_d1_switch(org,site,d1_baseline,false,repeat('ca33',8)) from private.plan_v3_authority;
select private.plan_v3_authority_switch(org,site,false,repeat('ca34',8)) from private.plan_v3_fence;
do $$
declare j jsonb;
begin
  update private.plan_v3_fence set org=null,site=null;
  update private.plan_transport_budget set scope_site='site';
  j:=public.server_claim_plan_transport(private.next_plan_transport_ticket(false));
  if j->>'store' is distinct from 'kv' or not public.server_finish_plan_transport((j->>'lease')::uuid,null)
    or private.dispatch_plan_preparation_v1(3)<>1
  then raise exception 'Explicit rollback did not restore timer'; end if;
end $$;
-- Return the synthetic worker queues to idle before the concurrency tests.
update private.plan_transport_budget set enabled=false,remaining=0;
update private.plan_preparation set ticket=null,deadline=null where ticket is not null;
drop schema net cascade;
