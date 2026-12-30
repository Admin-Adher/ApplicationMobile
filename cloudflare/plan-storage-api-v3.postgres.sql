-- Install atomically after the storage source on a closed deployment.
-- No schema usage on private, login or grant is issued by this file.
create schema plan_storage_api_v3;
revoke all on schema plan_storage_api_v3 from public,anon,authenticated,service_role;
create function plan_storage_api_v3.plan_storage_source_v3(uuid,text,uuid,text,bigint)
returns jsonb language sql volatile security definer set search_path='' as $$
  select private.plan_storage_source_v3($1,$2,$3,$4,$5)
$$;
revoke all on function plan_storage_api_v3.plan_storage_source_v3(uuid,text,uuid,text,bigint)
  from public,anon,authenticated,service_role;
