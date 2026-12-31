-- Isolated PostgreSQL CI fixture ONLY. Never run on a live environment.
-- Uses synthetic identities, does not mint tokens, and never opens a file.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';
set local search_path = '';
do $test$
declare
  actor_a uuid := gen_random_uuid();
  actor_b uuid := gen_random_uuid();
  sid_a uuid := gen_random_uuid();
  sid_b uuid := gen_random_uuid();
  claims jsonb;
  sample jsonb;
  invalid jsonb;
  baseline text;
  result jsonb;
begin
  if exists(select from auth.users) or exists(select from auth.sessions)
    then raise exception 'Requires an empty disposable authentication schema'; end if;
  insert into auth.users(id,aud,role,email_confirmed_at,is_anonymous)
    values (actor_a,'authenticated','authenticated',now(),false),
           (actor_b,'authenticated','authenticated',now(),false);
  insert into auth.sessions(id,user_id) values(sid_a,actor_a),(sid_b,actor_b);
  claims:=jsonb_build_object('aud','authenticated','role','authenticated','is_anonymous',false,
    'exp',floor(extract(epoch from clock_timestamp()))::bigint+3600,'sub',actor_a,'session_id',sid_a);
  perform set_config('request.jwt.claim.sub','',true);
  perform set_config('request.jwt.claims',claims::text,true);
  execute 'set local role authenticated';
  sample:=public.plan_reader_stamp_v1();
  if sample->>'actor' is distinct from actor_a::text or coalesce(sample->>'stamp','') !~ '^[a-f0-9]{64}$'
     or sample is distinct from public.plan_reader_stamp_v1()
    then raise exception 'Valid authenticated reader failed'; end if;
  for invalid in select x from (values
      (claims-'session_id'),(claims-'exp'),(claims-'role'),(claims-'aud'),
      (claims||'{"role":"service_role"}'::jsonb),(claims||'{"exp":1}'::jsonb),
      (claims||'{"is_anonymous":true}'::jsonb),(claims||'{"client_id":"test"}'::jsonb),
      (claims||jsonb_build_object('session_id',sid_b)),
      (claims||jsonb_build_object('sub',actor_b))
    ) as bad(x) loop
    perform set_config('request.jwt.claims',invalid::text,true);
    if public.plan_reader_stamp_v1() is not null then raise exception 'Invalid session accepted'; end if;
  end loop;
  perform set_config('request.jwt.claims',
    (claims||jsonb_build_object('session_id',sid_b,'sub',actor_b))::text,true);
  result:=public.plan_reader_stamp_v1();
  if result->>'actor' is distinct from actor_b::text or result->>'stamp'=sample->>'stamp'
    then raise exception 'Actor binding failed'; end if;
  execute 'reset role';
  perform set_config('request.jwt.claims',claims::text,true);
  update auth.users set banned_until=now()+interval '1 hour' where id=actor_a;
  execute 'set local role authenticated';
  if public.plan_reader_stamp_v1() is not null then raise exception 'Banned account accepted'; end if;
  execute 'reset role';
  update auth.users set banned_until=null where id=actor_a;
  update auth.sessions set not_after=now()-interval '1 hour' where id=sid_a;
  execute 'set local role authenticated';
  if public.plan_reader_stamp_v1() is not null then raise exception 'Expired session accepted'; end if;
  execute 'reset role';
  delete from auth.sessions where id=sid_a;
  execute 'set local role authenticated';
  if public.plan_reader_stamp_v1() is not null then raise exception 'Revoked session accepted'; end if;
  execute 'reset role';

  baseline:=private.plan_reader_epoch_v1();
  alter table public.site_plans disable trigger bt_reader_rows_v1;
  if private.plan_reader_epoch_v1() is not null then raise exception 'Disabled hook accepted'; end if;
  alter table public.site_plans enable always trigger bt_reader_rows_v1;
  if baseline is not distinct from private.plan_reader_epoch_v1()
    then raise exception 'Re-enabled hook did not invalidate'; end if;
  baseline:=private.plan_reader_epoch_v1();
  create policy bt_test_reader_drift on public.site_plans as restrictive for select to authenticated using (false);
  if baseline is not distinct from private.plan_reader_epoch_v1()
    then raise exception 'Policy drift did not invalidate'; end if;
end
$test$;
rollback;
