-- Run after epoch.sql as the migration owner. Source data is neither read
-- nor changed. The only business-shaped writes target transaction-local temp
-- tables; the same version writes as their real counterparts are rolled back.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';
set local search_path = '';
create temporary table memberships_fixture(id integer, status text) on commit drop;
create temporary table profiles(
  id uuid, organization_id uuid, role text, company_id text,
  permissions_override jsonb, last_read_by_channel jsonb
) on commit drop;
create trigger fixture_rows after insert or update or delete on pg_temp.memberships_fixture
  for each row execute function private.plan_reader_changed_v1();
create trigger fixture_clear after truncate on pg_temp.memberships_fixture
  for each statement execute function private.plan_reader_changed_v1();
create trigger profile_rows after insert or update or delete on pg_temp.profiles
  for each row execute function private.plan_reader_changed_v1();

do $test$
declare
  a text;
  b text;
  src regclass;
begin
  if not has_function_privilege('authenticated','public.plan_reader_stamp_v1()','execute')
      or has_function_privilege('anon','public.plan_reader_stamp_v1()','execute')
      or has_function_privilege('service_role','public.plan_reader_stamp_v1()','execute')
      or exists (
        select from (values ('anon'),('authenticated'),('service_role')) as r(who)
        where has_function_privilege(r.who::name,'private.plan_reader_epoch_v1()','execute')
           or has_function_privilege(r.who::name,'private.plan_reader_changed_v1()','execute')
           or has_function_privilege(r.who::name,'private.plan_reader_sources_v1()','execute')
           or has_table_privilege(r.who::name,'private.plan_reader_versions_v1','select,insert,update,delete,truncate')
      ) then raise exception 'Unexpected reader ACL'; end if;
  if public.plan_reader_stamp_v1() is not null then raise exception 'Unauthenticated stamp'; end if;
  if cardinality(private.plan_reader_sources_v1()) <> 15 then raise exception 'Incomplete coverage'; end if;
  foreach src in array private.plan_reader_sources_v1() loop
    if (select count(*) from pg_catalog.pg_trigger t
      where t.tgrelid=src and t.tgfoid='private.plan_reader_changed_v1()'::regprocedure
        and t.tgenabled='A' and t.tgqual is null and t.tgattr=''::int2vector
        and ((t.tgname='bt_reader_rows_v1' and t.tgtype=29)
          or (t.tgname='bt_reader_clear_v1' and t.tgtype=32)))<>2
      then raise exception 'Coverage missing for %',src; end if;
  end loop;
  a := private.plan_reader_epoch_v1();
  if a is null or a !~ '^[a-f0-9]{64}$' or a is distinct from private.plan_reader_epoch_v1()
    then raise exception 'Unexpected initial version'; end if;
  begin
    insert into pg_temp.memberships_fixture values(1,'active');
    b := private.plan_reader_epoch_v1();
    if b is null or b=a then raise exception 'INSERT not covered'; end if;
    update pg_temp.memberships_fixture set status='revoked' where id=1;
    a := private.plan_reader_epoch_v1();
    if a is null or a=b then raise exception 'UPDATE not covered'; end if;
    delete from pg_temp.memberships_fixture where id=1;
    b := private.plan_reader_epoch_v1();
    if b is null or b=a then raise exception 'DELETE not covered'; end if;
    truncate pg_temp.memberships_fixture;
    a := private.plan_reader_epoch_v1();
    if a is null or a=b then raise exception 'TRUNCATE not covered'; end if;
    raise exception 'roll back fixture' using errcode='PT001';
  exception when sqlstate 'PT001' then
    -- Variables retain their assigned values after a subtransaction abort.
    if private.plan_reader_epoch_v1() is not distinct from a
      then raise exception 'Aborted mutation persisted'; end if;
  end;
  insert into pg_temp.profiles(id,role) values(gen_random_uuid(),'conducteur');
  a := private.plan_reader_epoch_v1();
  update pg_temp.profiles set last_read_by_channel='{"synthetic":1}';
  if a is distinct from private.plan_reader_epoch_v1()
    then raise exception 'Unrelated UI change invalidated reader'; end if;
  update pg_temp.profiles set permissions_override='{"canEdit":false}';
  b := private.plan_reader_epoch_v1();
  if b is null or b=a then raise exception 'Permission edit not covered'; end if;
end
$test$;
rollback;
