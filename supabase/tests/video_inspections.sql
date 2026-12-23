-- Disposable PostgreSQL 17 only. All identities and physical rows are synthetic.
-- createdb inspection_tests
-- psql -X -v ON_ERROR_STOP=1 -d inspection_tests -f supabase/tests/video_inspections.sql
\set ON_ERROR_STOP on
begin;
do $bootstrap$
begin
  if current_database() <> 'inspection_tests' or to_regclass('public.reserves') is not null then
    raise exception 'An empty disposable inspection_tests database is required';
  end if;
  if not exists (select from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
end
$bootstrap$;

create schema auth;
create schema storage;
create schema private;
grant usage on schema auth,storage,private to authenticated;
grant usage on schema storage to anon;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
create function public.auth_user_org() returns uuid language sql stable as $$
  select nullif(current_setting('test.org',true),'')::uuid
$$;
create function public.auth_user_role() returns text language sql stable as $$
  select current_setting('test.role',true)
$$;
create function public.auth_user_has_permission(text) returns boolean language sql stable as $$
  select $1='canCreate' and current_setting('test.can_create',true)='yes'
$$;
create function public.auth_has_active_membership(uuid) returns boolean language sql stable as $$
  select $1=public.auth_user_org() and auth.uid() is not null and current_setting('test.active',true)='yes'
$$;
create function public.chantier_visible_to_current_user(uuid,jsonb) returns boolean language sql stable as $$
  select $1=public.auth_user_org()
$$;
create table storage.buckets (
  id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]
);
create table storage.objects (bucket_id text, name text, metadata jsonb);
alter table storage.objects enable row level security;
-- An unrelated policy must not make captured videos public.
create policy fixture_allow_all on storage.objects for all to authenticated,anon using(true) with check(true);
grant select,insert,update,delete on storage.objects to authenticated,anon;
create table public.chantiers(id text primary key,organization_id uuid,company_ids jsonb,unique(organization_id,id));
create table public.site_plans(
  id text primary key, organization_id uuid, chantier_id text, building text, level text, building_id text, level_id text,
  uri text, file_type text, revision_code text, revision_number integer, is_latest_revision boolean default true,
  parent_plan_id text, unique(organization_id,id)
);
create table public.companies(id text primary key,organization_id uuid,name text,unique(organization_id,id));
create table public.lots(id text primary key,organization_id uuid,chantier_id text,code text,company_id text,unique(organization_id,id));
create table public.profiles(id uuid primary key,name text);
create table public.tenant_media_objects(
  id uuid primary key, organization_id uuid, owner_user_id uuid, status text, content_type text,
  actual_size bigint, deleted_at timestamptz, bucket text default 'photos', provider text default 'supabase'
);
create table public.reserves(
  id text primary key, title text, description text, building text, zone text, level text, company text,
  companies jsonb, priority text, status text, created_at text, deadline text, comments jsonb, history jsonb,
  plan_x integer, plan_y integer, photo_uri text, responsable_nom text, chantier_id text, plan_id text,
  lot_id text, kind text, visite_id text, linked_task_id text, photos jsonb, photo_annotations jsonb,
  enterprise_signature text, enterprise_signataire text, enterprise_acknowledged_at text, closed_at text,
  closed_by text, company_signatures jsonb, organization_id uuid, archived_at timestamptz,
  archived_by text, deleted_at timestamptz, deleted_by text, building_id text, level_id text,
  unique(organization_id,id)
);
create table public.photos(
  id text primary key, comment text, location text, taken_at text, taken_by text, color_code text,
  uri text, reserve_id text, organization_id uuid
);
grant select on public.profiles,public.site_plans,public.chantiers,public.companies,public.lots to authenticated;
grant select,insert,update on public.reserves,public.photos to authenticated;
alter table public.companies enable row level security;
create policy visible_company on public.companies for select to authenticated using (id <> 'hidden');
alter table public.site_plans enable row level security;
create policy visible_plan on public.site_plans for select to authenticated using (organization_id=public.auth_user_org());
alter table public.reserves enable row level security;
create policy fixture_reserves on public.reserves for all to authenticated
  using (organization_id=public.auth_user_org()) with check (organization_id=public.auth_user_org());
alter table public.photos enable row level security;
create policy fixture_photos on public.photos for all to authenticated
  using (organization_id=public.auth_user_org())
  with check (organization_id=public.auth_user_org() and current_setting('test.photo',true)='yes');

-- The actual reserve/photo transaction, retry wrapper and immutable numbering
-- migration are reused. Only unrelated legacy triggers are placeholders.
\ir ../migrations/20260609133000_complete_anti_loss_guardrails.sql
alter function public.create_reserve_with_photos(jsonb,jsonb) rename to create_reserve_with_photos_unconditional_v1;
\ir ../migrations/20260724105141_make_reserve_create_retry_insert_only.sql
create function private.noop() returns trigger language plpgsql as $$ begin return new; end $$;
create trigger trg_bump_reserve_version before update on public.reserves for each row execute function private.noop();
create trigger sync_media_resource_links after insert or update on public.reserves for each row execute function private.noop();

set local "request.jwt.claim.sub"='00000000-0000-4000-8000-000000000001';
set local "test.org"='10000000-0000-4000-8000-000000000001';
set local "test.role"='conducteur';
set local "test.can_create"='yes';
set local "test.active"='yes';
set local "test.photo"='yes';
insert into public.profiles values(auth.uid(),'Test');
insert into public.chantiers values ('A',public.auth_user_org(),'["one","two"]'),('B',public.auth_user_org(),'[]');
insert into public.site_plans(id,organization_id,chantier_id,building,level,building_id,level_id,uri,file_type,revision_code,revision_number)
  values ('p',public.auth_user_org(),'A','B1','RDC','b1','l1','private','pdf','D',4);
insert into public.companies values
  ('one',public.auth_user_org(),'Aire'),('two',public.auth_user_org(),'Courant'),('other',public.auth_user_org(),'Offsite'),
  ('hidden',public.auth_user_org(),'Restricted'),('foreign','10000000-0000-4000-8000-000000000002','Foreign');
insert into public.lots values
  ('hvac',public.auth_user_org(),'A','CVC','one'),('electric',public.auth_user_org(),'A','CFO','two'),
  ('other',public.auth_user_org(),'B','CVC','two');
insert into public.reserves(id,organization_id,chantier_id,plan_id,status,created_at)
  values('prior',public.auth_user_org(),'A','p','closed','2026-01-01');
\ir ../migrations/20261221154854_permanent_reserve_plan_numbers.sql
\ir ../migrations/20261221163631_video_inspections.sql
\ir ../migrations/20261222193000_inspection_ai_allowance.sql
\ir ../migrations/20261222215800_inspection_ai_budget.sql

-- Preserve usage and unsettled reservations across a live cap change.
savepoint live_upgrade;
do $before$
begin
  perform public.inspection_ai_budget('read',p_account_total=>7850,p_measured_at=>clock_timestamp());
  perform public.inspection_ai_budget('reserve',gen_random_uuid(),110);
end
$before$;
\ir ../migrations/20261223191800_ai_daily_allowance.sql
do $after$
declare report jsonb;
begin
  report:=public.inspection_ai_budget('read',p_neurons=>350);
  if not report @> '{"used":7850,"remaining":2040,"blocked":false,"limit":10000}' then
    raise exception 'Lost usage or pending hold during upgrade %',report;
  end if;
end
$after$;
rollback to live_upgrade;
\ir ../migrations/20261223191800_ai_daily_allowance.sql
savepoint test_neurons;
do $permissions$
declare signature text := 'public.inspection_ai_budget(text,uuid,numeric,numeric,timestamptz)';
begin
  if has_function_privilege('authenticated',signature,'EXECUTE')
    or has_function_privilege('anon',signature,'EXECUTE')
    or not has_function_privilege('service_role',signature,'EXECUTE')
    or has_table_privilege('authenticated','private.inspection_ai_days','SELECT')
    or has_table_privilege('anon','private.inspection_ai_holds','SELECT')
    or has_table_privilege('service_role','private.inspection_ai_holds','UPDATE')
    then raise exception 'Unexpected inspection budget access'; end if;
end
$permissions$;
set local role service_role;
do $meter$
declare
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  report jsonb;
  measured timestamptz;
begin
  report := public.inspection_ai_budget('read');
  if not report @> '{"ok":true,"used":0,"limit":10000,"remaining":10000,"blocked":false,"estimated":true,"measuredAt":null}' then
    raise exception 'Unexpected starting ledger %', report; end if;
  measured := clock_timestamp();
  report := public.inspection_ai_budget('read',p_account_total => 44.08,p_measured_at => measured);
  if not report @> '{"used":44.08,"remaining":9955.92,"estimated":false}'
    or (report->>'measuredAt')::timestamptz is distinct from measured then
    raise exception 'Failed to seed prior consumption %', report; end if;
  report := public.inspection_ai_budget('reserve',a,120);
  if not report @> '{"ok":true,"remaining":9835.92,"used":44.08,"estimated":true}' then raise exception 'Hold lost %', report; end if;
  report := public.inspection_ai_budget('reserve',a,119);
  if not report @> '{"ok":false,"remaining":9835.92}' then raise exception 'Repeated reservation %', report; end if;
  report := public.inspection_ai_budget('read',p_neurons => 9835.93);
  if not report @> '{"ok":true,"blocked":true}' then raise exception 'Oversized read %', report; end if;
  report := public.inspection_ai_budget('reserve',b,9835.93);
  if not report @> '{"ok":false,"blocked":true,"remaining":9835.92}' then raise exception 'Overspent %', report; end if;
  report := public.inspection_ai_budget('reserve',b,9835.92);
  if not report @> '{"ok":true,"blocked":true,"remaining":0}' then raise exception 'Exact last allowance %', report; end if;
  begin
    perform public.inspection_ai_budget('settle',a,null);
    raise exception 'Missing meter released a hold';
  exception when invalid_parameter_value then null;
  end;
  report := public.inspection_ai_budget('read');
  if not report @> '{"remaining":0,"blocked":true}' then raise exception 'Lost open holds %', report; end if;
  report := public.inspection_ai_budget('settle',a,18.24);
  if not report @> '{"ok":true,"remaining":101.76,"used":62.32,"estimated":true}' then
    raise exception 'Unexpected settlement %', report; end if;
  if (report->>'measuredAt')::timestamptz is null or (report->>'measuredAt')::timestamptz <= measured then
    raise exception 'Settlement did not advance measurement time %', report; end if;
  measured := (report->>'measuredAt')::timestamptz;
  report := public.inspection_ai_budget('settle',a,18.24);
  if not report @> '{"ok":true,"remaining":101.76}' or (report->>'measuredAt')::timestamptz is distinct from measured
    then raise exception 'Settlement replay %', report; end if;
  report := public.inspection_ai_budget('settle',a,0);
  if not report @> '{"ok":false,"remaining":101.76}' then raise exception 'Mismatched replay %', report; end if;
  report := public.inspection_ai_budget('settle',gen_random_uuid(),4);
  if not report @> '{"ok":false,"remaining":101.76}' then raise exception 'Unknown charge %', report; end if;
  report := public.inspection_ai_budget('read',p_account_total=>9000,p_measured_at=>clock_timestamp()-interval '16 minutes');
  if not report @> '{"used":62.32,"remaining":101.76}' then raise exception 'Stale reading applied %', report; end if;
  report := public.inspection_ai_budget('read',p_account_total=>8,p_measured_at=>clock_timestamp());
  if not report @> '{"used":62.32,"remaining":101.76}' then raise exception 'Lower reading hid local usage %', report; end if;
  measured := clock_timestamp();
  report := public.inspection_ai_budget('read',p_account_total=>62.32,p_measured_at=>measured);
  if not report @> '{"used":62.32,"remaining":83.52,"estimated":true}'
    or (report->>'measuredAt')::timestamptz is distinct from measured then raise exception 'Settlement or in-flight hold lost at reconciliation %', report; end if;
  report := public.inspection_ai_budget('settle',b,9980);
  if not report @> '{"used":10042.32,"blocked":true,"remaining":0,"estimated":false}' then raise exception 'Overrun hidden %', report; end if;
  begin
    perform public.inspection_ai_budget('reserve',gen_random_uuid(),'NaN');
    raise exception 'Invalid amount accepted';
  exception when invalid_parameter_value then null;
  end;
end
$meter$;
reset role;
rollback to test_neurons;

-- Synthetic prior-day calls including one crossing 00:00 UTC.
insert into private.inspection_ai_holds(reservation,started_at,reserved,consumed,settled_at) values
  (gen_random_uuid(),date_trunc('day',clock_timestamp(),'UTC')-interval '6 minutes',1000,null,null),
  (gen_random_uuid(),date_trunc('day',clock_timestamp(),'UTC')-interval '4 minutes',200,70,
     date_trunc('day',clock_timestamp(),'UTC')-interval '1 minute'),
  ('41000000-0000-4000-8000-000000000001',date_trunc('day',clock_timestamp(),'UTC')-interval '20 seconds',110,null,null);
set local role service_role;
do $midnight$
declare report jsonb;
begin
  report := public.inspection_ai_budget('read');
  if not report @> '{"used":0,"remaining":9890}' then raise exception 'Rollover lost in-flight work %', report; end if;
  report := public.inspection_ai_budget('settle','41000000-0000-4000-8000-000000000001',21.57);
  if not report @> '{"used":21.57,"remaining":9978.43,"estimated":false}' or report->>'measuredAt' is null
    then raise exception 'Cross-day settlement %', report; end if;
end
$midnight$;
reset role;
rollback to test_neurons;
-- Settled usage is no longer counted twice when a snapshot ages, but an
-- unresolved reservation must still be held against the available balance.
do $overlap$
declare
  ts timestamptz := clock_timestamp();
  report jsonb;
begin
  if ts - date_trunc('day', ts, 'UTC') >= interval '10 minutes' then
    insert into private.inspection_ai_days(utc_day, account_total, measured_at, external_floor)
      values ((ts at time zone 'UTC')::date, 30, ts - interval '7 minutes', 10);
    insert into private.inspection_ai_holds(reservation,started_at,reserved,consumed,settled_at) values
      (gen_random_uuid(),ts - interval '9 minutes',110,20,ts - interval '8 minutes'),
      (gen_random_uuid(),ts - interval '6 minutes',110,null,null);
    report := public.inspection_ai_budget('read');
    if not report @> '{"used":30,"remaining":9860,"estimated":true}' then
      raise exception 'Overlap was not bounded or open hold vanished %', report; end if;
  end if;
end
$overlap$;
rollback to test_neurons;
release savepoint test_neurons;


insert into storage.objects values ('inspection-videos','private/clip','{}'),('other','unrelated','{}');
do $boundaries$
begin
  if not exists (select from storage.buckets where id='inspection-videos' and public=false and file_size_limit=41943040)
    or has_table_privilege('authenticated','public.video_inspections','SELECT')
    or has_table_privilege('authenticated','public.inspection_projects','UPDATE')
    or has_table_privilege('authenticated','public.inspection_responsibilities','INSERT')
    or has_function_privilege('anon','public.commit_video_inspection(uuid,integer,jsonb)','EXECUTE')
    or has_function_privilege('authenticated','public.inspection_ai_remaining(uuid)','EXECUTE')
    or has_function_privilege('anon','public.inspection_ai_remaining(uuid)','EXECUTE')
    or has_function_privilege('authenticated','public.claim_inspection_quota(uuid,text,integer)','EXECUTE')
    or has_function_privilege('service_role','public.commit_video_inspection(uuid,integer,jsonb)','EXECUTE')
    then raise exception 'Unexpected inspection grants'; end if;
end
$boundaries$;
set local role authenticated;
do $opt_in$
begin
  if public.can_create_video_inspection('p') then raise exception 'Missing opt-in'; end if;
  if (select count(*) from storage.objects) <> 1 or exists (select from storage.objects where bucket_id='inspection-videos')
    then raise exception 'Incorrect storage isolation'; end if;
  begin
    insert into storage.objects values ('inspection-videos','unauthorized','{}');
    raise exception 'Direct upload accepted';
  exception when insufficient_privilege then null;
  end;
end
$opt_in$;
reset role;
set local role service_role;
do $quota$
declare org uuid := '10000000-0000-4000-8000-000000000001';
begin
  if public.inspection_ai_remaining(org) <> 3 then raise exception 'Unexpected initial balance'; end if;
  if not public.claim_inspection_quota(org,'start',1) then raise exception 'First quota denied'; end if;
  if public.claim_inspection_quota(org,'start',1) then raise exception 'Quota overrun'; end if;
  for i in 1..3 loop
    if not public.claim_inspection_quota(org,'analyze',3) then raise exception 'Analysis denied too soon'; end if;
  end loop;
  if public.inspection_ai_remaining(org) <> 0 or public.inspection_ai_remaining(gen_random_uuid()) <> 3 then
    raise exception 'Invalid analysis balance across organizations';
  end if;
  if public.claim_inspection_quota(org,'analyze',3) then raise exception 'Daily quota exceeded'; end if;
end
$quota$;
reset role;
do $windows$
begin
  if not exists (select from private.inspection_quota where action='analyze' and used=3
      and window_start=date_trunc('day',statement_timestamp(),'UTC'))
    or not exists (select from private.inspection_quota where action='start' and used=1
      and window_start=date_trunc('hour',statement_timestamp(),'UTC')) then
    raise exception 'Incorrect UTC quota windows';
  end if;
  update private.inspection_quota set window_start=window_start - interval '24 hours';
  if public.inspection_ai_remaining(public.auth_user_org()) <> 3 then raise exception 'Prior day counted'; end if;
  if not public.claim_inspection_quota(public.auth_user_org(),'analyze',3)
    or not public.claim_inspection_quota(public.auth_user_org(),'start',1) then
    raise exception 'Expired quota not renewed';
  end if;
  if (select count(*) from private.inspection_quota where used=1)<>2 then raise exception 'Bad renewal count'; end if;
end
$windows$;
insert into public.inspection_projects(organization_id,chantier_id,enabled) values(public.auth_user_org(),'A',true);
insert into public.tenant_media_objects(id,organization_id,owner_user_id,status,content_type,actual_size)
  values ('a0000000-0000-4000-8000-000000000001',public.auth_user_org(),auth.uid(),'ready','image/jpeg',1800),
         ('a0000000-0000-4000-8000-000000000002',public.auth_user_org(),auth.uid(),'ready','image/jpeg',2000);
insert into public.video_inspections(id,organization_id,owner_id,chantier_id,plan_id,revision,status,start_data,frames,items)
  values('b0000000-0000-4000-8000-000000000001',public.auth_user_org(),auth.uid(),'A','p','D','review',
  '{"id":"b0000000-0000-4000-8000-000000000001","planId":"p","revision":"D","duration":36,"size":150000,"mime":"video/mp4","language":"fr","zones":[{"at":0,"x":1,"y":1,"label":"Local A"}],"allowAI":false}',
  '{"c0000000-0000-4000-8000-000000000001":"btmedia://a0000000-0000-4000-8000-000000000001","c0000000-0000-4000-8000-000000000002":"btmedia://a0000000-0000-4000-8000-000000000002"}',
  '[{"title":"Initial draft"}]');
create function public.fixture_items() returns jsonb language sql immutable as $$
  select '[
    {"id":"c0000000-0000-4000-8000-000000000001","at":1.5,"x":2.4,"y":90.8,"zone":"Local A",
     "title":"Gaine","description":"Fixation manquante","priority":"medium","action":"Corriger",
     "companyId":"one","lotId":"hvac","selected":true,"confirmed":true,"deadline":"2027-01-01",
     "photoRef":"btmedia://a0000000-0000-4000-8000-000000000001"},
    {"id":"c0000000-0000-4000-8000-000000000002","at":34,"x":100,"y":0,"zone":"Local B",
     "title":"Boîte","description":"Couvercle absent","priority":"high","companyId":"two","lotId":"electric",
     "selected":true,"confirmed":true,"photoRef":"btmedia://a0000000-0000-4000-8000-000000000002"}
  ]'::jsonb
$$;
create function public.expect_video_rejection(expected text,items jsonb default public.fixture_items(),version integer default 1)
returns void language plpgsql security invoker as $$
begin
  begin
    perform public.commit_video_inspection('b0000000-0000-4000-8000-000000000001',version,items);
  exception when others then
    if sqlstate = expected then return; end if;
    raise;
  end;
  raise exception 'Expected a rejection with SQLSTATE %',expected;
end
$$;

set local role authenticated;
do $$ begin
  if public.can_create_video_inspection('p') is not true then raise exception 'Opt-in not effective'; end if;
end $$;
set local "request.jwt.claim.sub"='00000000-0000-4000-8000-000000000002';
select public.expect_video_rejection('42501');
set local "request.jwt.claim.sub"='00000000-0000-4000-8000-000000000001';
set local "test.org"='10000000-0000-4000-8000-000000000002';
select public.expect_video_rejection('42501');
set local "test.org"='10000000-0000-4000-8000-000000000001';
set local "test.role"='sous_traitant';
select public.expect_video_rejection('42501');
set local "test.role"='conducteur';
set local "test.can_create"='no';
select public.expect_video_rejection('42501');
set local "test.can_create"='yes';
set local "test.active"='no';
select public.expect_video_rejection('42501');
set local "test.active"='yes';
select public.expect_video_rejection('P0001',public.fixture_items(),2);
select public.expect_video_rejection('22023','[]');
select public.expect_video_rejection('22023',public.fixture_items()||public.fixture_items());
select public.expect_video_rejection('22023',jsonb_set(public.fixture_items(),'{0,confirmed}','false'));
select public.expect_video_rejection('22023',jsonb_set(public.fixture_items(),'{0,at}','36.1'));
select public.expect_video_rejection('22023',jsonb_set(public.fixture_items(),'{0,x}','101'));
select public.expect_video_rejection('22023',jsonb_set(public.fixture_items(),'{0,photoRef}',public.fixture_items()#>'{1,photoRef}'));
select public.expect_video_rejection('42501',jsonb_set(public.fixture_items(),'{1,lotId}','"other"'));
select public.expect_video_rejection('42501',jsonb_set(public.fixture_items(),'{1,companyId}','"other"'));
select public.expect_video_rejection('42501',jsonb_set(public.fixture_items(),'{1,companyId}','"foreign"'));
-- A failing gallery RLS check must roll back even the reserve insert and number.
set local "test.photo"='no';
select public.expect_video_rejection('42501');
set local "test.photo"='yes';
reset role;

-- The extra company was denied above. Explicitly allow a manual choice
-- without changing the project's companies or bypassing tenant and row checks.
savepoint manual_assignment;
update public.inspection_projects set manual_company_ids=array['other','foreign','hidden'] where chantier_id='A';
set local role authenticated;
select public.expect_video_rejection('42501',jsonb_set(public.fixture_items(),'{1,companyId}','"foreign"'));
select public.expect_video_rejection('42501',jsonb_set(public.fixture_items(),'{1,companyId}','"hidden"'));
select public.expect_video_rejection('22023',jsonb_set(public.fixture_items(),'{1,companyId}','""'));
select public.commit_video_inspection('b0000000-0000-4000-8000-000000000001',1,
  jsonb_set(public.fixture_items(),'{1,companyId}','"other"'));
do $$ begin
  if not exists (select from public.reserves where company='Offsite' and plan_number=3)
    or not exists (select from public.chantiers where id='A' and company_ids='["one","two"]'::jsonb)
    then raise exception 'Manual choice failed or altered project visibility'; end if;
end $$;
reset role;
rollback to savepoint manual_assignment;
release savepoint manual_assignment;

update public.site_plans set revision_code='E' where id='p';
set local role authenticated;
select public.expect_video_rejection('P0001');
reset role;
update public.site_plans set revision_code='D',uri='replacement' where id='p';
set local role authenticated;
select public.expect_video_rejection('P0001');
reset role;
update public.site_plans set uri='private' where id='p';
update public.tenant_media_objects set status='pending';
set local role authenticated;
select public.expect_video_rejection('42501');
reset role;
update public.tenant_media_objects set status='ready',bucket='documents';
set local role authenticated;
select public.expect_video_rejection('42501');
reset role;
update public.tenant_media_objects set bucket='photos',provider='r2';
set local role authenticated;
select public.expect_video_rejection('42501');
reset role;
update public.tenant_media_objects set provider='supabase';
update public.video_inspections set expires_at=now()-interval '1 minute';
set local role authenticated;
select public.expect_video_rejection('P0001');
reset role;
update public.video_inspections set expires_at=now()+interval '30 days';
update public.inspection_projects set enabled=false;
set local role authenticated;
select public.expect_video_rejection('P0001');
reset role;
update public.inspection_projects set enabled=true;
do $$ begin
  if (select count(*) from public.reserves)<>1 or exists (select from public.photos)
    or exists (select from private.video_inspection_receipts) then raise exception 'Failed batch leaked rows'; end if;
end $$;

do $immutability$
begin
  begin
    update public.video_inspections set start_data=jsonb_set(start_data,'{duration}','4');
    raise exception 'Changed capture duration';
  exception when check_violation then null; end;
  if not exists (select from public.video_inspections where source_ref='private') then
    raise exception 'Source not captured';
  end if;
  begin
    update public.video_inspections set source_ref='replacement';
    raise exception 'Source was mutable';
  exception when check_violation then null; end;
  update public.video_inspections set start_data=jsonb_set(start_data,'{allowAI}','true');
end
$immutability$;
set local role authenticated;
do $commit$
declare
  result jsonb;
  replay jsonb;
begin
  result:=public.commit_video_inspection('b0000000-0000-4000-8000-000000000001',1,public.fixture_items());
  replay:=public.commit_video_inspection('b0000000-0000-4000-8000-000000000001',1,public.fixture_items());
  if result->'replayed' is distinct from 'false'::jsonb or replay->'replayed' is distinct from 'true'::jsonb
    or result->'created' is distinct from replay->'created' or jsonb_array_length(result->'created')<>2
    or result#>>'{created,0,number}' is distinct from '2' or result#>>'{created,1,number}' is distinct from '3' then
      raise exception 'Bad receipt or replay: %',result;
  end if;
end
$commit$;
reset role;
do $results$
begin
  if (select count(*) from public.reserves)<>3 or (select count(*) from public.photos)<>2
    or not exists(select from public.reserves where id='prior' and plan_number=1)
    or not exists(select from public.reserves where plan_number=2 and company='Aire' and companies='["Aire"]'
      and plan_x=2 and plan_y=91 and history#>>'{0,videoAt}'='1.5' and history#>>'{0,planRevision}'='D')
    or not exists(select from public.reserves where plan_number=3 and company='Courant' and plan_x=100 and plan_y=0)
    or not exists(select from public.video_inspections where status='committed' and version=2 and jsonb_array_length(created_reserves)=2)
    or not exists(select from private.video_inspection_receipts where previous_items#>>'{0,title}'='Initial draft' and confirmed_items=public.fixture_items())
    then raise exception 'Incomplete or duplicate batch'; end if;
  begin
    delete from public.video_inspections;
    raise exception 'Committed inspection deleted';
  exception when check_violation then null; end;
  update public.video_inspections set video_deleted_at=now();
end
$results$;
-- Optional plan overlays are read through a server-only RPC. Neither a
-- replaced asset, a different level, nor another tenant may reuse them.
alter table public.tenant_media_objects add column if not exists legacy_url text;
alter table public.tenant_media_objects add column if not exists object_key text;
alter table public.site_plans add column if not exists replaced_by_plan_id text;
\ir ../migrations/20261223193000_plan_room_references.sql
savepoint room_overlay;
insert into public.site_plans(id,organization_id,chantier_id,building,level,uri,file_type)
  values ('source',public.auth_user_org(),'A','B1','RDC','btmedia://30000000-0000-4000-8000-000000000022','pdf');
insert into public.tenant_media_objects(id,organization_id,status,legacy_url)
  values ('30000000-0000-4000-8000-000000000011',public.auth_user_org(),'legacy','private'),
         ('30000000-0000-4000-8000-000000000022',public.auth_user_org(),'ready',null);
insert into private.plan_room_references values(public.auth_user_org(),'A','p',
  '30000000-0000-4000-8000-000000000011',1,'source','30000000-0000-4000-8000-000000000022','[{}]');
do $overlay$
declare asset text := '30000000-0000-4000-8000-000000000011';
begin
  if has_table_privilege('authenticated','private.plan_room_references','select')
    or has_function_privilege('authenticated','public.plan_room_candidates(uuid,text,text,text,int)','execute')
    or has_function_privilege('anon','public.plan_room_candidates(uuid,text,text,text,int)','execute')
    or not has_function_privilege('service_role','public.plan_room_candidates(uuid,text,text,text,int)','execute')
    then raise exception 'room reference privileges'; end if;
  if (select count(*) from public.plan_room_candidates(public.auth_user_org(),'A','p',asset,1))<>1
    or exists(select from public.plan_room_candidates(public.auth_user_org(),'A','p',asset,2))
    or exists(select from public.plan_room_candidates(public.auth_user_org(),'A','p','changed',1))
    or exists(select from public.plan_room_candidates(public.auth_user_org(),'B','p',asset,1))
    or exists(select from public.plan_room_candidates(gen_random_uuid(),'A','p',asset,1))
    then raise exception 'overlay scope'; end if;
  update public.site_plans set level='other' where id='source';
  if exists(select from public.plan_room_candidates(public.auth_user_org(),'A','p',asset,1))
    then raise exception 'source level'; end if;
  update public.site_plans set level='RDC',uri='replacement' where id='source';
  if exists(select from public.plan_room_candidates(public.auth_user_org(),'A','p',asset,1))
    then raise exception 'stale reference'; end if;
end
$overlay$;
rollback to room_overlay;
rollback;
\echo 'Video inspection checks passed'
