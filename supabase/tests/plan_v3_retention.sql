-- Only the isolated PG17 fixture, after plan_v3_d1. The dispatcher
-- stays disabled. Direct ticket and lease calls never touch a network.
\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'bt_v3_test' or current_user<>'postgres'
    or current_setting('server_version_num')::integer / 10000 <> 17
    or to_regprocedure('private.fixture_refresh_index()') is null
    or exists(select from private.plan_v3_fence where org is not null)
    or exists(select from private.plan_v3_authority where org is not null)
  then raise exception 'Disposable inactive fixture required'; end if;
end $$;

begin;
-- Only fields used by the legacy transport claim and retention sweep.
create table public.reserve_outbox_operations(
  operation_id text primary key,entity_type text not null,entity_id text not null,
  created_at timestamptz not null default now(),result jsonb not null default '{}');
alter table private.plan_preparation add column payload text,add column etag text,add column source jsonb,
  add column version integer,add column asset uuid,add column deadline timestamptz,add column lease uuid,
  add column ticket uuid,add column finished timestamptz;
create view private.plan_preparation_sources as select * from private.plan_preparation;
create function private.dispatch_plan_preparation(int) returns int language plpgsql as $$
begin raise exception 'Disabled in fixture'; end $$;
\ir ../migrations/20261226140000_plan_transport.sql
\ir ../migrations/20261228173000_plan_v3_retention.sql
commit;

do $$
declare r text;
begin
  foreach r in array array['anon','authenticated','service_role'] loop
    if has_function_privilege(r,'private.plan_v3_retention_guard()','EXECUTE')
       or has_function_privilege(r,'private.plan_v3_d1_locked(uuid,text,uuid)','EXECUTE')
    then raise exception 'Retention rights leaked'; end if;
  end loop;
end $$;

insert into public.reserve_outbox_operations(operation_id,entity_type,entity_id,created_at)
  select op,family,id,now()-interval '30 days' from (values
    ('protected','reserve','pin'),('linked','reserve','orphan'),('unassigned','reserve','missing'),
    ('elsewhere','reserve','elsewhere'),('foreign','reserve','foreign'),('unrelated','task','pin'),
    ('created-receipt','reserve','created')) v(op,family,id);
insert into private.plan_preparation(org,site,plan,r2_manifest)
  values ('00000000-0000-0000-0000-000000000001','site','p','{"id":"00000000-0000-0000-0000-000000000011"}');
insert into private.plan_transport_groups(id,org,site,store,retry_at) values
  ('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000001','site','kv',now()-interval '5 hours'),
  ('00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000001','site','kv',now()-interval '4 hours'),
  ('00000000-0000-0000-0000-000000000013','00000000-0000-0000-0000-000000000001','site','r2',now()-interval '3 hours'),
  ('00000000-0000-0000-0000-000000000014','00000000-0000-0000-0000-000000000001','other','r2',now()-interval '2 hours');
update private.plan_transport_budget set enabled=true,manual=false,
  scope_org='00000000-0000-0000-0000-000000000001',scope_site='site',store='kv',remaining=0;

-- A missing expiry on a queued preparation cannot be assumed safe.
update private.plan_preparation set ticket=gen_random_uuid(),deadline=null where plan='p';
update private.plan_v3_fence set org='00000000-0000-0000-0000-000000000001',site='site' where singleton;
select private.plan_v3_authority_switch(org,site,true,repeat('ab0e',8)) from private.plan_v3_fence;
do $$ begin
  perform private.plan_v3_d1_switch('00000000-0000-0000-0000-000000000001','site',
    '00000000-0000-0000-0000-000000000123',true,repeat('ab11',8));
  raise exception 'Undated preparation';
exception when sqlstate '55000' then
  if sqlerrm<>'PLAN_V3_D1_FENCE' then raise; end if;
end $$;
select private.plan_v3_authority_switch(org,site,false,repeat('ab0f',8)) from private.plan_v3_fence;
update private.plan_v3_fence set site=null,org=null;
update private.plan_preparation set ticket=null where plan='p';

update private.plan_v3_fence set org='00000000-0000-0000-0000-000000000001',site='site' where singleton;
select private.plan_v3_authority_switch(org,site,true,repeat('ab10',8)) from private.plan_v3_fence;

-- Check an outstanding scheduler ticket and an in-flight cleanup.
do $$
declare o uuid:='00000000-0000-0000-0000-000000000001';
        b uuid:='00000000-0000-0000-0000-000000000123';
        t uuid; j jsonb;
begin
  t:=private.next_plan_transport_ticket(false);
  if t is null then raise exception 'Missing scheduler ticket'; end if;
  begin
    perform private.plan_v3_d1_switch(o,'site',b,true,repeat('ab11',8));
    raise exception 'Unexpired ticket';
  exception when sqlstate '55000' then
    if sqlerrm<>'PLAN_V3_D1_FENCE' then raise; end if;
  end;
  j:=public.server_claim_plan_transport(t);
  if j->>'store' is distinct from 'kv' then raise exception 'Missing lease'; end if;
  begin
    perform private.plan_v3_d1_switch(o,'site',b,true,repeat('ab11',8));
    raise exception 'Unexpired lease';
  exception when sqlstate '55000' then
    if sqlerrm<>'PLAN_V3_D1_FENCE' then raise; end if;
  end;
  update private.plan_transport_groups set lease=null,deadline=null,retry_at=now()-interval '4 hours'
    where lease=(j->>'lease')::uuid;
end $$;
select private.plan_v3_d1_switch(org,site,'00000000-0000-0000-0000-000000000123',true,repeat('ab11',8))
  from private.plan_v3_fence;
do $$
declare o uuid:='00000000-0000-0000-0000-000000000001';
        b uuid:='00000000-0000-0000-0000-000000000123';
        q text; cnt int; j jsonb;
begin
  if private.plan_v3_d1_locked(o,'site',b) is not true then raise exception 'D1 check failed'; end if;
  delete from public.reserve_outbox_operations where created_at<now()-interval '14 days';
  get diagnostics cnt=row_count;
  if cnt<>3 or (select array_agg(operation_id order by operation_id) from public.reserve_outbox_operations)
      is distinct from array['created-receipt','linked','protected','unassigned']
  then raise exception 'Wrong retention scope'; end if;
  insert into public.reserve_outbox_operations(operation_id,entity_type,entity_id) values ('other','reserve','elsewhere');
  update public.reserve_outbox_operations set result='{"status":"ok"}' where operation_id='other';
  foreach q in array array[
    $q$delete from private.plan_transport_groups where site='site'$q$,
    $q$select private.next_plan_transport_ticket(false)$q$,
    $q$update private.plan_transport_groups set site='other' where site='site'$q$,
    $q$update private.plan_transport_groups set site='site' where site='other'$q$,
    $q$insert into private.plan_transport_groups(id,org,site,store,retry_at)
       select gen_random_uuid(),org,site,'kv',now() from private.plan_v3_fence$q$,
    $q$update public.reserve_outbox_operations set entity_id='elsewhere' where operation_id='protected'$q$,
    $q$update public.reserve_outbox_operations set entity_id='pin' where operation_id='other'$q$,
    $q$insert into public.reserve_outbox_operations(operation_id,entity_type,entity_id) values ('bad','reserve','pin')$q$,
    $q$truncate public.reserve_outbox_operations$q$,
    $q$truncate private.plan_transport_groups$q$
  ] loop
    begin
      execute q;
      raise exception 'Expected protected scope %',q;
    exception when sqlstate '55000' then
      if sqlerrm<>'PLAN_V3_RETENTION_FENCED' then raise; end if;
    end;
  end loop;
  if exists(select from private.plan_transport_groups where site='site' and (ticket is not null or lease is not null))
    then raise exception 'Lease escaped'; end if;
  -- The budget is scoped. A different site should still be able to clean up.
  update private.plan_transport_budget set scope_site='other';
  j:=public.server_claim_plan_transport(private.next_plan_transport_ticket(false));
  if j->>'remove' is distinct from '00000000-0000-0000-0000-000000000014'
    or not public.server_finish_plan_transport((j->>'lease')::uuid,null)
  then raise exception 'Unrelated site interrupted'; end if;
  update private.plan_transport_budget set scope_site='site';
end $$;

-- Each registration is required by the live operator check.
do $$
declare obj record;
begin
  if (select count(*) from pg_trigger where tgname like 'bt_v3_retain_%')<>5 then
    raise exception 'Missing trigger'; end if;
  for obj in select tgrelid::regclass as rel,tgname from pg_trigger where tgname like 'bt_v3_retain_%'
  loop
    begin
      execute format('alter table %s disable trigger %I',obj.rel,obj.tgname);
      if private.plan_v3_d1_locked('00000000-0000-0000-0000-000000000001','site','00000000-0000-0000-0000-000000000123') is not false
        then raise exception 'Inactive retention guard not detected'; end if;
      raise exception 'fixture rollback' using errcode='ZX001';
    exception when sqlstate 'ZX001' then null;
    end;
  end loop;
end $$;
select private.plan_v3_d1_switch(org,site,d1_baseline,false,repeat('ab12',8)) from private.plan_v3_authority;
select private.plan_v3_authority_switch(org,site,false,repeat('ab13',8)) from private.plan_v3_fence;
update private.plan_v3_fence set site=null,org=null;
do $$
declare j jsonb; k text;
begin
  delete from public.reserve_outbox_operations;
  if exists(select from public.reserve_outbox_operations) then raise exception 'Receipts still fenced'; end if;
  foreach k in array array['kv','r2'] loop
    j:=public.server_claim_plan_transport(private.next_plan_transport_ticket(false));
    if j->>'store' is distinct from k or not public.server_finish_plan_transport((j->>'lease')::uuid,null)
      then raise exception 'Cleanup did not resume'; end if;
  end loop;
  if private.next_plan_transport_ticket(false) is not null or (select count(*) from private.plan_transport_groups)<>1
    then raise exception 'Live manifest unprotected'; end if;
  update private.plan_transport_budget set enabled=false;
end $$;
