-- Disposable PostgreSQL 17 test database only. Never run on a tenant.
do $$ begin
  if current_database()<>'bt_v3_test' or current_user<>'postgres' or
    current_setting('server_version_num')::integer / 10000 <> 17 or
    to_regprocedure('private.fixture_refresh_index()') is null or
    exists(select from private.plan_v3_fence where org is not null)
  then raise exception 'Disposable inactive fixture required'; end if;
end $$;
create table public.notification_preferences(user_id uuid primary key,push_enabled boolean);
create table public.push_tokens(user_id uuid,enabled boolean);
create table public.web_push_subscriptions(user_id uuid);
insert into public.notification_preferences values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',true);
