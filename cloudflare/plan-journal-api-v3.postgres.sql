-- Isolate the journal from legacy PUBLIC grants on the private schema.
-- Install in a transaction under a closed gate. Grant each login USAGE on
-- this schema and EXECUTE on its own signature only. No role is created
-- or enrolled here. The underlying functions verify session_user and role.
set local lock_timeout='400ms';
do $$ begin
  perform from private.plan_v3_fence where singleton and org is null and drain_org is null for update nowait;
  if not found or exists(select from private.plan_v3_journal_scopes)
    then raise exception 'PLAN_JOURNAL_BUSY' using errcode='55000'; end if;
end $$;
create schema plan_journal_api_v3;
revoke all on schema plan_journal_api_v3 from public,anon,authenticated,service_role;

create function plan_journal_api_v3.plan_v3_journal_read(uuid,text,text)
returns jsonb language sql volatile security definer set search_path='' as $$
  select private.plan_v3_journal_read($1,$2,$3)
$$;
create function plan_journal_api_v3.plan_v3_journal_authorize(uuid,text,uuid,text,uuid,text,text,bigint,text)
returns jsonb language sql volatile security definer set search_path='' as $$
  select private.plan_v3_journal_authorize($1,$2,$3,$4,$5,$6,$7,$8,$9)
$$;
create function plan_journal_api_v3.plan_v3_journal_project(uuid,text,uuid,text,uuid,text,text,bigint,text,uuid,text)
returns jsonb language sql volatile security definer set search_path='' as $$
  select private.plan_v3_journal_project($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
$$;

revoke all on all functions in schema plan_journal_api_v3 from public,anon,authenticated,service_role;
