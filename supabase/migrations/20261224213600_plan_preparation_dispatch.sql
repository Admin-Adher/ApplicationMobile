-- Only the database queues work. No user ID, source URI, storage key,
-- bearer token or private data in HTTP. A single-use ticket can only wake
-- the registered worker for a preselected PDF. Its response is empty.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create function private.dispatch_plan_preparation(p_capacity int default 2)
returns int language plpgsql security invoker set search_path='' as $$
declare sent integer:=0; room integer; t uuid;
begin
  if not pg_try_advisory_xact_lock(340317409) then return 0; end if;
  perform private.refresh_plan_preparation();
  select least(greatest(coalesce(p_capacity,0),0),3)-count(*)::int into room
    from private.plan_preparation where deadline>now();
  if room<=0 then return 0; end if;
  -- New imports come first. An expired ticket/lease is safe to retry.
  for t in
    with candidates as (
      select org,site,plan from private.plan_preparation where payload is null
        and (deadline is null or deadline<=now()) and retry_at<=now()
      order by attempts, retry_at desc, plan limit room for update skip locked
    )
    update private.plan_preparation j set ticket=gen_random_uuid(),lease=null,
      deadline=now()+interval '100 seconds'
      from candidates c where (j.org,j.site,j.plan)=(c.org,c.site,c.plan)
      returning j.ticket
  loop
    perform net.http_post(
      url:='https://buildtrack-mobile.vercel.app/api/cron/plan-prepare',
      body:=jsonb_build_object('ticket',t),timeout_milliseconds:=110000);
    sent:=sent+1;
  end loop;
  return sent;
end $$;
revoke all on function private.dispatch_plan_preparation(int) from public,anon,authenticated,service_role;
-- Do not run deployment hooks while the worker is still building. The
-- timer only sends requests if an eligible live plan lacks its base page.
select cron.schedule('bt-plan-preparation-v1','30 seconds',
  'select private.dispatch_plan_preparation()');
