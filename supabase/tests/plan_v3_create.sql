-- Only after the fence, concurrency and authority fixtures on PostgreSQL 17.
\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'bt_v3_test' or current_user<>'postgres'
     or to_regprocedure('public.test_legacy_rpc()') is null
     or exists(select from private.plan_v3_fence where org is not null)
     or exists(select from private.plan_v3_authority where org is not null)
  then raise exception 'Disposable, inactive fixture required'; end if;
end $$;

begin;
alter table public.chantiers add column deleted_at timestamptz;
alter table public.site_plans add column deleted_at timestamptz,add column file_deleted_at timestamptz;
insert into public.chantiers values ('site','00000000-0000-0000-0000-000000000001',null);
insert into public.site_plans values
  ('removed','00000000-0000-0000-0000-000000000001','site',now(),null),
  ('missing-file','00000000-0000-0000-0000-000000000001','site',null,now()),
  ('out-of-site','00000000-0000-0000-0000-000000000001','other',null,null),
  ('out-of-org','fc0ff1ce-aabb-4cab-8000-0123456789ab','site',null,null);
create policy test_create on public.reserves for insert to authenticated
  with check (organization_id='00000000-0000-0000-0000-000000000001' and chantier_id='site' and id='created');
\ir ../migrations/20261227102000_plan_v3_create.sql
do $$
declare r text;
begin
  foreach r in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(r,'private.plan_v3_creations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      or has_function_privilege(r,'private.plan_v3_admit_create(uuid,text,text,text,text,uuid,text,text)','EXECUTE')
      or has_function_privilege(r,'private.plan_v3_created()','EXECUTE')
    then raise exception 'Private create capabilities leaked'; end if;
  end loop;
  begin
    perform private.plan_v3_admit_create('00000000-0000-0000-0000-000000000001','site','created','p',
      repeat('6',32),'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','op',repeat('a',64));
    raise exception 'Inactive gates';
  exception when sqlstate '55000' then null;
  end;
end $$;
update private.plan_v3_fence set org='00000000-0000-0000-0000-000000000001',site='site';
select private.plan_v3_authority_switch(org,site,true,repeat('5',32)) from private.plan_v3_fence;
commit;

do $$
declare
  o uuid:='00000000-0000-0000-0000-000000000001';
  actor uuid:='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'; plan text;
begin
  foreach plan in array array['removed','missing-file','out-of-site','out-of-org','unknown'] loop
    if private.plan_v3_admit_create(o,'site','created',plan,repeat('6',32),actor,'op',repeat('a',64))
       is distinct from 'conflict' then raise exception 'Unexpected plan acceptance %',plan; end if;
  end loop;
  if private.plan_v3_admit_create(o,'site','pin','p',repeat('6',32),actor,'op',repeat('a',64))
     is distinct from 'conflict' then raise exception 'Existing ID overwritten'; end if;
  begin
    perform private.plan_v3_admit_create(o,'site','created','p',repeat('6',32),actor,'op','malformed');
    raise exception 'Missing digest validation';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform private.plan_v3_admit_create(o,'site','created','p',repeat('6',32),actor,'op',repeat('a',64));
    set constraints private.bt_v3_creation_commit immediate;
    raise exception 'Orphan receipt accepted';
  exception when check_violation then
    if sqlerrm<>'PLAN_V3_CREATE_INCOMPLETE' then raise; end if;
  end;
end $$;

-- The authenticated insert may still be rejected. Saving a permit alone
-- must not consume either key. Match the rollback in executeMutation.
begin;
savepoint before_reserve_change;
select private.plan_v3_admit_create(org,site,'denied','p',repeat('6',32),
  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','op',repeat('a',64)) from private.plan_v3_fence;
set local role authenticated;
do $$ begin
  insert into public.reserves values ('denied','00000000-0000-0000-0000-000000000001','site','p','denied');
  raise exception 'RLS bypass';
exception when insufficient_privilege then null;
end $$;
rollback to savepoint before_reserve_change;
commit;

begin;
do $$
declare n text;
begin
  select private.plan_v3_admit_create(org,site,'created','p',repeat('6',32),
    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','op',repeat('a',64)) into n from private.plan_v3_fence;
  if n is distinct from repeat('6',32) then raise exception 'Missing receipt'; end if;
end $$;
set local role authenticated;
insert into public.reserves values ('created','00000000-0000-0000-0000-000000000001','site','p','original');
commit;

do $$
declare
  o uuid:='00000000-0000-0000-0000-000000000001';
  a uuid:='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'; n text:=repeat('7',32); h text:=repeat('a',64);
begin
  if private.plan_v3_admit_create(o,'site','created','p',n,a,'op',h) is distinct from 'replay'
     or private.plan_v3_admit_create(o,'site','other','p',n,a,'op',h) is distinct from 'duplicate_operation_mismatch'
     or private.plan_v3_admit_create(o,'site','created','other',n,a,'op',h) is distinct from 'duplicate_operation_mismatch'
     or private.plan_v3_admit_create(o,'site','created','p',n,o,'op',h) is distinct from 'duplicate_operation_mismatch'
     or private.plan_v3_admit_create(o,'site','created','p',n,a,'op',repeat('c',64)) is distinct from 'duplicate_operation_mismatch'
     or private.plan_v3_admit_create(o,'site','created','p',n,a,'new-op',h) is distinct from 'conflict'
  then raise exception 'Replay binding'; end if;
  if exists(select from private.plan_v3_receipts where nonce=n)
     or (select count(*) from private.plan_v3_creations)<>1
     or (select title from public.reserves where id='created') is distinct from 'original'
  then raise exception 'Replay mutated state'; end if;
  begin
    update public.reserves set title='overwritten' where id='created';
    raise exception 'Replay reissued a permit';
  exception when sqlstate '55000' then null;
  end;
  begin
    perform private.plan_v3_admit_create(o,'site','different','p',repeat('6',32),a,'new-op',h);
    raise exception 'Nonce reused across operations';
  exception when unique_violation then null;
  end;
end $$;

-- Exercise a deleted chantier with a separate transaction nonce.
begin;
select private.plan_v3_admit(org,site,'pin',repeat('8',32)) from private.plan_v3_fence;
update public.chantiers set deleted_at=now() where id='site';
commit;
do $$ begin
  if private.plan_v3_admit_create('00000000-0000-0000-0000-000000000001','site','other','p',repeat('9',32),
    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','another',repeat('b',64)) is distinct from 'conflict'
  then raise exception 'Deleted chantier'; end if;
end $$;
select private.plan_v3_authority_switch(org,site,false,repeat('f',32)) from private.plan_v3_fence;
update private.plan_v3_fence set org=null,site=null;
update public.chantiers set deleted_at=null;
