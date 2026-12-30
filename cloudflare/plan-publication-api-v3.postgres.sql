-- The fixed security-definer wrapper preserves the primary's session_user.
-- No login, directory entry, approval or permission is created here.
create schema plan_publication_api_v3;
revoke all on schema plan_publication_api_v3 from public,anon,authenticated,service_role;
create function plan_publication_api_v3.plan_v3_publication_directory(uuid,text,uuid,text)
returns table(org uuid,site text,baseline uuid,nonce text,actor uuid,actor_name text,
  role text,company_id text,role_version bigint,permissions_override jsonb,permissions jsonb,approved_until_ms bigint)
language sql volatile security definer set search_path='' as $$
  select * from private.plan_v3_publication_directory($1,$2,$3,$4)
$$;
revoke all on function plan_publication_api_v3.plan_v3_publication_directory(uuid,text,uuid,text)
  from public,anon,authenticated,service_role;
