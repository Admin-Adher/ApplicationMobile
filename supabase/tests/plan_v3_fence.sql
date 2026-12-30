-- Disposable database only. Never point this test at the application DB.
\set ON_ERROR_STOP on
do $$ begin
  if current_database() <> 'bt_v3_test' then raise exception 'Disposable DB required'; end if;
end $$;
create schema private;
do $$
declare r text;
begin
  foreach r in array array['anon','authenticated','service_role'] loop
    if not exists(select 1 from pg_roles where rolname=r) then execute format('create role %I',r); end if;
  end loop;
end $$;
create table public.reserves(id text primary key,organization_id uuid,chantier_id text,plan_id text,title text);
create table public.site_plans(id text primary key,organization_id uuid,chantier_id text);
create table public.chantiers(id text primary key,organization_id uuid);
create table public.site_plan_progress(organization_id uuid,plan_id text);
create table public.inspection_projects(organization_id uuid,chantier_id text);
create table private.plan_reviews(organization_id uuid,chantier_id text,plan_id text);
create table private.plan_room_references(organization_id uuid,chantier_id text,plan_id text);
create table private.plan_preparation(org uuid,site text,plan text);
\ir ../migrations/20261227093000_plan_v3_fence.sql
grant usage on schema private to anon,authenticated,service_role;
do $$
declare r text;
begin
  foreach r in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(r,'private.plan_v3_fence','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      or has_table_privilege(r,'private.plan_v3_receipts','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      or has_function_privilege(r,'private.plan_v3_admit(uuid,text,text,text)','EXECUTE')
      or has_function_privilege(r,'private.plan_v3_locked(uuid,text)','EXECUTE') then
        raise exception 'private writer capabilities leaked';
    end if;
  end loop;
end $$;
grant select,insert,update,delete,truncate on public.reserves to authenticated,service_role;
insert into public.site_plans values ('p','00000000-0000-0000-0000-000000000001','site');
insert into public.reserves values ('pin','00000000-0000-0000-0000-000000000001','site','p','initial');
insert into public.reserves values ('orphan','00000000-0000-0000-0000-000000000001',null,'p','initial');
insert into public.reserves values ('elsewhere','00000000-0000-0000-0000-000000000001','other',null,'initial');
insert into public.reserves values ('foreign','00000000-0000-0000-0000-000000000002','site',null,'initial');
create function public.test_legacy_rpc() returns void language sql security definer set search_path='' as
  $$update public.reserves set title='legacy' where id='pin'$$;
begin;
update private.plan_v3_fence set org='00000000-0000-0000-0000-000000000001', site='site';
do $$ begin
  if private.plan_v3_locked('00000000-0000-0000-0000-000000000001','site') is not true then
    raise exception 'no live fence'; end if;
  if private.plan_v3_admit('00000000-0000-0000-0000-000000000001','site','foreign',repeat('c',32)) is not null then
    raise exception 'foreign permit'; end if;
end $$;
set local role authenticated;
select set_config('buildtrack.writer','true',true);
do $$
declare q text;
begin
  foreach q in array array[
    $q$insert into public.reserves values ('bad','00000000-0000-0000-0000-000000000001','site',null,'x')$q$,
    $q$insert into public.reserves values ('no_org',null,null,'p','x')$q$,
    $q$delete from public.reserves where id='pin'$q$,
    $q$update public.reserves set organization_id=null,chantier_id=null,plan_id=null where id='pin'$q$,
    $q$update public.reserves set chantier_id='site' where id='elsewhere'$q$,
    $q$update public.reserves set plan_id='p' where id='elsewhere'$q$,
    $q$update public.reserves set plan_id=null where id='orphan'$q$,
    $q$update public.reserves set title='batch'$q$,
    $q$insert into public.reserves(id,title) values('pin','conflict') on conflict(id) do update set title=excluded.title$q$,
    $q$select public.test_legacy_rpc()$q$,
    $q$truncate public.reserves$q$
  ] loop
    begin
      execute q;
      raise exception 'Accepted legacy SQL %',q;
    exception when sqlstate '55000' then
      if sqlerrm<>'PLAN_V3_FENCED' then raise; end if;
    end;
  end loop;
  begin
    insert into private.plan_v3_receipts(nonce,org,site) values (repeat('a',32),'00000000-0000-0000-0000-000000000001','site');
    raise exception 'forged receipt';
  exception when insufficient_privilege then null;
  end;
  if exists(select from public.reserves where title<>'initial') then raise exception 'partial success'; end if;
  update public.reserves set title='permitted' where id in ('foreign','elsewhere');
  if (select count(*) from public.reserves where title='permitted')<>2 then raise exception 'overreach'; end if;
end $$;
set local role service_role;
do $$ begin
  perform public.test_legacy_rpc();
  raise exception 'legacy privileged RPC accepted';
exception when sqlstate '55000' then null;
end $$;
reset role;
do $$
declare q text;
begin
  foreach q in array array[
    $q$update public.site_plans set chantier_id='elsewhere' where id='p'$q$,
    $q$insert into public.chantiers values('site','00000000-0000-0000-0000-000000000001')$q$,
    $q$insert into public.site_plan_progress values('00000000-0000-0000-0000-000000000001','p')$q$,
    $q$insert into public.inspection_projects values('00000000-0000-0000-0000-000000000001','site')$q$,
    $q$insert into private.plan_reviews values('00000000-0000-0000-0000-000000000001','site','p')$q$,
    $q$insert into private.plan_room_references values('00000000-0000-0000-0000-000000000001','site','p')$q$,
    $q$insert into private.plan_preparation values('00000000-0000-0000-0000-000000000001','site','p')$q$
  ] loop
    begin
      execute q;
      raise exception 'Accepted related SQL %',q;
    exception when sqlstate '55000' then
      if sqlerrm<>'PLAN_V3_FENCED' then raise; end if;
    end;
  end loop;
end $$;
select private.plan_v3_admit(org,site,'pin',repeat('b',32)) from private.plan_v3_fence;
set local role authenticated;
update public.reserves set title='coordinated' where id='pin';
commit;
do $$ begin
  if (select title from public.reserves where id='pin')<>'coordinated' then raise exception 'write failed'; end if;
  begin
    perform public.test_legacy_rpc();
    raise exception 'receipt reused';
  exception when sqlstate '55000' then null;
  end;
  begin
    perform private.plan_v3_admit(org,site,'pin',repeat('b',32)) from private.plan_v3_fence;
    raise exception 'nonce reused';
  exception when unique_violation then null;
  end;
end $$;
update private.plan_v3_fence set org=null,site=null;
