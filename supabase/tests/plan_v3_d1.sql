-- PostgreSQL 17 only, after the sheet fixture in the isolated CI database.
\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'bt_v3_test' or current_user<>'postgres'
     or current_setting('server_version_num')::integer / 10000 <> 17
     or to_regprocedure('public.test_legacy_rpc()') is null
     or to_regprocedure('private.fixture_refresh_index()') is null
     or exists(select from private.plan_v3_fence where org is not null)
     or exists(select from private.plan_v3_authority where org is not null)
  then raise exception 'Disposable inactive fixture required'; end if;
end $$;
begin;
\ir ../migrations/20261227104000_plan_v3_d1.sql
commit;

do $$
declare r text;
begin
  foreach r in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(r,'private.plan_v3_authority','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      or has_column_privilege(r,'private.plan_v3_authority','d1_baseline','SELECT,INSERT,UPDATE')
      or has_function_privilege(r,'private.plan_v3_d1_receipt()','EXECUTE')
      or has_function_privilege(r,'private.plan_v3_d1_locked(uuid,text,uuid)','EXECUTE')
      or has_function_privilege(r,'private.plan_v3_d1_switch(uuid,text,uuid,boolean,text)','EXECUTE')
      or has_function_privilege(r,'private.plan_v3_guard()','EXECUTE')
      or has_function_privilege(r,'private.plan_v3_authority_guard()','EXECUTE')
    then raise exception 'D1 gate permission leaked'; end if;
  end loop;
end $$;
