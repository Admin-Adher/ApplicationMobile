-- One read-only snapshot with the shadow controller installed and pg_net
-- still present, either side of handoff. Run on the primary.
-- Missing tables, restricted visibility or a failed query invalidate the
-- check. No row contents, endpoint, credential, job id or command leaves SQL.
--
-- Counts cannot certify a handoff. Running network requests may already be
-- outside the queue. Dynamic SQL, external callers and provider retries are
-- not discoverable from catalog references. Independently validate the
-- replacement and rollback, exclude writers and repeat under operator control.
-- relay_state_matches describes only the current SQL machinery. Check the
-- separate backlog, response and dependency counts even when it is true.
-- A recent SQL tick does not prove a signed receipt or uninterrupted service.
with members as (
  select d.classid,d.objid,e.extname
  from pg_catalog.pg_depend d join pg_catalog.pg_extension e on e.oid=d.refobjid
  where d.refclassid='pg_extension'::regclass and d.deptype='e' and d.objsubid=0
), catalogs as (
  select count(*)=8 and bool_and(c.relkind='r' and not row_security_active(c.oid)
    and (x.ext is null or m.extname is not distinct from x.ext)) as catalogs_visible
  from (values
    ('cron.job'::regclass,'pg_cron'),('cron.job_run_details'::regclass,'pg_cron'),
    ('net.http_request_queue'::regclass,'pg_net'),('net._http_response'::regclass,'pg_net'),
    ('private.plan_preparation'::regclass,null),('private.plan_transport_groups'::regclass,null),
    ('private.plan_v3_ingress_jobs'::regclass,null),('private.plan_wakeup_control'::regclass,null)
  ) x(rel,ext) join pg_catalog.pg_class c on c.oid=x.rel
  left join members m on m.classid='pg_class'::regclass and m.objid=x.rel
), legacy as (
  select jobid,active,database=current_database() and schedule='30 seconds'
    and command='select private.dispatch_plan_preparation()' as expected
  from cron.job where jobname='bt-plan-preparation-v1'
), pattern as (
  select '\mnet\M"?[[:space:]]*\.|\mpg_net\M|dispatch_plan_preparation|server_plan_wakeups|api/cron/plan-(prepare|wakeups)' as re
), scheduler as (
  select current_setting('cron.log_run',true) is not distinct from 'on' as cron_logging,
    (select count(*)=1 and count(*) filter(where expected and active)=1 from legacy) as legacy_timer_active,
    (select count(*)=1 and count(*) filter(where expected and active is false)=1 from legacy) as legacy_timer_retired,
    (select count(*) from cron.job j where j.active is not false
      and (j.command is null or j.command ~* re)
      and not exists(select from legacy l where l.jobid=j.jobid and l.expected and l.active)) as other_timers,
    (select count(*) from cron.job_run_details r where (r.status is null or r.status not in ('succeeded','failed'))
      and (r.jobid in (select jobid from legacy) or r.command is null or r.command ~* re)) as unfinished_runs,
    (select count(*) from pg_catalog.pg_locks where locktype='advisory'
      and database=(select oid from pg_catalog.pg_database where datname=current_database())
      and classid=0 and objid=340317409 and objsubid=1) as dispatcher_locks
  from pattern
), routines as (
  -- Check the dispatcher defaults and bodies, plus the same allocator and
  -- guard definitions required by plan_wakeup_retired. Do not execute them.
  select x.dispatch,x.fn like '%wakeup%' as relay,
    (p.prokind='f' and l.lanname='plpgsql' and p.provolatile='v'
      and p.prosecdef=x.definer and p.proconfig is not distinct from array['search_path=""']
      and p.prorettype=x.result and not p.proretset and p.provariadic=0
      and (case when x.dispatch then p.pronargdefaults=1 and
        pg_catalog.pg_get_expr(p.proargdefaults,0) is not distinct from '2' else p.pronargdefaults=0 end)
      and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=x.digest) is true as matches
  from (values
    ('private.dispatch_plan_preparation(integer)',true,false,'integer'::regtype,'2bef5354f2e729c804b66a697faa22ec2b412fa54f62d8dca3f2e786071e9bd2'),
    ('private.dispatch_plan_preparation_v1(integer)',true,false,'integer'::regtype,'b4bc477f0f9281edbf737fae73c3836c2d426a96ac1e1e90649252ba55904b73'),
    ('private.refresh_plan_preparation()',false,false,'void'::regtype,'0840c521447489b899efcf72adbbfb8eb3d2d81022ace3a6495bf0a35453f45c'),
    ('private.next_plan_transport_ticket(boolean)',false,false,'uuid'::regtype,'a3723416d7aecbd0a27a8bd8c28569f77c051f74f09dc18467963f66cf6ff9cb'),
    ('private.plan_v3_ingress_queue()',false,true,'trigger'::regtype,'d427554486a7a5a320c1c3fd8da3f5ab207cc082f7cd87da1916f44ed930dc93'),
    ('private.plan_wakeup_retired(bigint)',false,false,'void'::regtype,'5ec76e5ef87356408ce6ea487b2859a24a85afaf96424d6dafaee32f1d72d9db'),
    ('private.plan_wakeup_switch()',false,false,'trigger'::regtype,'5395e1b092a5c2e02cf1c3305137a4ac817592a9f8581fbbecb1e880d218ab3b'),
    ('public.server_plan_wakeups(bigint,text)',false,true,'jsonb'::regtype,'96ff1c3983f6f5eae8645d42abb52ac4a2fded0db69b1ac89b66cc0c932a2c5c')
  ) x(fn,dispatch,definer,result,digest)
  join pg_catalog.pg_proc p on p.oid=to_regprocedure(x.fn)
  join pg_catalog.pg_language l on l.oid=p.prolang
), dispatchers as (
  select count(*) as n from pg_catalog.pg_proc where pronamespace='private'::regnamespace
    and proname in ('dispatch_plan_preparation','dispatch_plan_preparation_v1')
), signatures as (
  select (select n=2 from dispatchers) and count(*) filter(where not relay and matches)=5 as functions_match,
    (select n=0 from dispatchers) as dispatchers_absent,
    count(*) filter(where not dispatch and not relay and matches)=3 as allocators_match,
    count(*) filter(where relay and matches)=3 as relay_functions_match
  from routines
), relay as (
  select count(*)=1 and count(*) filter(where singleton and mode='active'
      and retired_job_id in (select jobid from legacy where expected and active is false))=1 as relay_active_on_legacy_job,
    count(*)=1 and count(*) filter(where mode='active' and last_tick between
      floor(extract(epoch from statement_timestamp())/30)::bigint-1 and
      floor(extract(epoch from statement_timestamp())/30)::bigint)=1 as relay_tick_recent,
    (select count(*)=1 and bool_and(
        has_function_privilege('service_role',p.oid,'EXECUTE')
        and not has_function_privilege('anon',p.oid,'EXECUTE')
        and not has_function_privilege('authenticated',p.oid,'EXECUTE')
        and not exists(select from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
          where a.grantee<>p.proowner and (a.grantee<>'service_role'::regrole or a.is_grantable)))
      from pg_catalog.pg_proc p where p.pronamespace='public'::regnamespace
        and p.proname='server_plan_wakeups') as relay_rpc_restricted,
    (select count(*)=2 from pg_catalog.pg_trigger t
     join (values('bt_wakeup_switch',27),('bt_wakeup_keep',34)) x(label,kind)
       on t.tgname=x.label and t.tgtype=x.kind
     where t.tgrelid='private.plan_wakeup_control'::regclass
       and t.tgenabled='A' and t.tgqual is null and t.tgattr=''::int2vector and not t.tgdeferrable
       and t.tgfoid=to_regprocedure('private.plan_wakeup_switch()')) as relay_guards_match
  from private.plan_wakeup_control
), guards as (
  select count(*)=4 as queue_guards_match from pg_catalog.pg_trigger t
  join (values('bt_v3_ingress_rows',29),('bt_v3_ingress_truncate',34)) x(label,kind)
    on t.tgname=x.label and t.tgtype=x.kind
  where t.tgrelid in ('private.plan_preparation'::regclass,'private.plan_transport_groups'::regclass)
    and t.tgenabled='A' and t.tgqual is null and t.tgattr=''::int2vector and not t.tgdeferrable
    and t.tgfoid=to_regprocedure('private.plan_v3_ingress_queue()')
), work as (
  select count(*) filter(where ticket is not null) as outstanding_tickets,
    count(*) filter(where lease is not null) as outstanding_leases,
    count(*) filter(where deadline>statement_timestamp()) as live_deadlines,
    (select count(*) from private.plan_v3_ingress_jobs) as open_claims,
    (select count(*) from net.http_request_queue) as queued_requests,
    (select count(*) from net._http_response) as stored_responses,
    (select count(*) from net._http_response where created<statement_timestamp()-interval '6 hours') as responses_over_6h
  from (select ticket,lease,deadline from private.plan_preparation
        union all select ticket,lease,deadline from private.plan_transport_groups) q
), dependencies as (
  -- Catalog dependencies and a separate conservative scan for references
  -- in routine bodies that PostgreSQL does not track (including PL/pgSQL).
  -- A composite type's relation and a member table's column default
  -- belong to the extension as well. Report these separately, never
  -- discount an unrelated view, trigger or DEPENDS ON EXTENSION object.
  select distinct d.classid,d.objid,exists(
    select from pg_catalog.pg_depend part
    join members parent on parent.extname='pg_net' and parent.classid=part.refclassid
      and parent.objid=part.refobjid
    where part.classid=d.classid and part.objid=d.objid and (
      (part.deptype='i' and d.classid='pg_class'::regclass and part.refclassid='pg_type'::regclass
        and exists(select from pg_catalog.pg_class c where c.oid=d.objid and c.relkind='c' and c.reltype=part.refobjid))
      or (part.deptype='a' and d.classid='pg_attrdef'::regclass and part.refclassid='pg_class'::regclass
        and exists(select from pg_catalog.pg_attrdef a where a.oid=d.objid and a.adrelid=part.refobjid
          and a.adnum=part.refobjsubid))
    )) as component
  from pg_catalog.pg_depend d
    join (select classid,objid from members where extname='pg_net'
          union all select 'pg_extension'::regclass,oid from pg_catalog.pg_extension where extname='pg_net') target
      on target.classid=d.refclassid and target.objid=d.refobjid
    where d.deptype in ('n','x') and not exists(select from members own
      where own.extname='pg_net' and own.classid=d.classid and own.objid=d.objid)
), references_to_net as (
  select (select count(*) from dependencies where component) as extension_components,
    (select count(*) from dependencies where not component) as external_dependents,
    (select count(*) from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
      where n.nspname not in ('pg_catalog','information_schema')
        and not exists(select from members own where own.extname='pg_net'
          and own.classid='pg_proc'::regclass and own.objid=p.oid)
        and not (n.nspname='private' and p.proname in ('dispatch_plan_preparation','dispatch_plan_preparation_v1'))
        and p.prosrc ~* (select re from pattern)) as other_routine_references,
    (select count(*) from pg_catalog.pg_trigger t where not t.tgisinternal
      and t.tgfoid=to_regprocedure('supabase_functions.http_request()')) as webhook_triggers
), schemas as (
  -- Effective PUBLIC grants inherited by a new login, even with NOINHERIT.
  -- Count relation and column grants even without schema usage, as the
  -- account projections do. A later real login still needs a full ACL audit.
  select n.oid,n.nspname,
    exists(select from aclexplode(n.nspacl) a where a.grantee=0 and a.privilege_type='USAGE') as usable,
    exists(select from aclexplode(n.nspacl) a where a.grantee=0 and a.privilege_type='CREATE') as writable
  from pg_catalog.pg_namespace n where n.nspname not in ('pg_catalog','pg_toast','information_schema')
    and n.nspname !~ '^pg_(toast_)?temp_[0-9]+$'
), exposures as (
  select n.nspname,c.oid,'pg_class'::regclass as kind from schemas n
    join pg_catalog.pg_class c on c.relnamespace=n.oid where c.relkind in ('S','r','p','v','m','f')
    and (exists(select from aclexplode(c.relacl) a where a.grantee=0) or
      exists(select from pg_catalog.pg_attribute k cross join lateral aclexplode(k.attacl) a
        where k.attrelid=c.oid and not k.attisdropped and a.grantee=0))
  union all
  select n.nspname,p.oid,'pg_proc'::regclass from schemas n join pg_catalog.pg_proc p on p.pronamespace=n.oid
    where n.usable and exists(select from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee=0)
  union all
  select nspname,oid,'pg_namespace'::regclass from schemas where writable or (nspname='private' and usable)
), grants as (
  -- The public routine count includes the three possible reviewed exceptions.
  select count(*) filter(where nspname='net') as public_net_objects,
    count(*) filter(where nspname='cron') as public_cron_objects,
    count(*) filter(where m.extname='pg_stat_statements') as public_stats_objects,
    count(*) filter(where nspname='public' and kind='pg_proc'::regclass) as public_api_routines,
    count(*) filter(where nspname not in ('net','cron') and m.extname is distinct from 'pg_stat_statements'
      and not (nspname='public' and kind='pg_proc'::regclass)) as other_public_objects,
    exists(select from pg_catalog.pg_database d cross join lateral aclexplode(d.datacl) a
      where d.datname=current_database() and a.grantee=0 and a.privilege_type='CREATE') as public_database_create
  from exposures x left join members m on m.classid=x.kind and m.objid=x.oid
)
select not pg_is_in_recovery() as on_primary,
  current_setting('session_replication_role')='origin' as origin_session,
  catalogs.*,scheduler.*,signatures.*,guards.*,work.*,references_to_net.*,grants.*,relay.*,
  (not pg_is_in_recovery() and current_setting('session_replication_role')='origin'
    and catalogs_visible and cron_logging and legacy_timer_retired and other_timers=0
    and unfinished_runs=0 and dispatcher_locks=0 and dispatchers_absent and allocators_match
    and queue_guards_match and relay_functions_match and relay_guards_match and relay_rpc_restricted
    and relay_active_on_legacy_job and relay_tick_recent) is true as relay_state_matches
from catalogs,scheduler,signatures,guards,work,references_to_net,grants,relay;
