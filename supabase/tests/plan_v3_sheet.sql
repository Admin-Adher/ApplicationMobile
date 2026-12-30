-- Run last against the disposable fixture, after creation and the JS writer.
\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'bt_v3_test' or current_user<>'postgres'
    or to_regprocedure('public.test_legacy_rpc()') is null
    or exists(select from private.plan_v3_fence where org is not null)
    or exists(select from private.plan_v3_authority where org is not null)
  then raise exception 'Disposable inactive pilot required'; end if;
end $$;

begin;
alter table public.site_plans add column annotations jsonb default '[]',
  add column uri text default 'btmedia://cccccccc-cccc-cccc-cccc-cccccccccccc',
  add column file_type text default 'pdf',add column replaced_by_plan_id text,
  add column is_latest_revision boolean;
alter table public.site_plan_progress add column document jsonb;
alter table public.tenant_media_objects add column provider text default 'r2',
  add column legacy_url text, add column deleted_at timestamptz;
alter table public.tenant_media_links add column audit_tag text default 'original',
  add unique(asset_id,resource_type,resource_id,slot);
insert into public.site_plans(id,organization_id,chantier_id)
  select v.id,p.organization_id,p.chantier_id from public.site_plans p
  cross join (values('p2'),('superseded'),('old-revision'),('wrong-file'),('no-link'),('hidden')) v(id)
  where p.id='p';
update public.site_plans set is_latest_revision=false where id='old-revision';
update public.site_plans set replaced_by_plan_id='p' where id='superseded';
update public.site_plans set uri='btmedia://aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' where id='wrong-file';
update public.site_plans set uri='btmedia://ffffffff-ffff-ffff-ffff-ffffffffffff' where id='hidden';
insert into public.tenant_media_objects(organization_id,id,status,object_key)
  values ('00000000-0000-0000-0000-000000000001','ffffffff-ffff-ffff-ffff-ffffffffffff','delete_pending','hidden.pdf');
insert into public.tenant_media_links(organization_id,asset_id,resource_type,resource_id,slot)
  select organization_id,case when id='hidden' then 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid
    else 'cccccccc-cccc-cccc-cccc-cccccccccccc'::uuid end,'site_plans',id,'auto'
  from public.site_plans where id not in ('p','no-link');
-- Minimal test classifiers and a synthetic redundant media-index refresh.
create function private.media_refs_in_json(v jsonb) returns setof uuid language sql as $$
  select id from public.tenant_media_objects where strpos(v::text,'btmedia://'||id::text)>0
$$;
create function private.media_text_values_in_json(v jsonb) returns setof text language sql as $$
  select v::text
$$;
create function private.media_url_parts(v text,out provider text,out bucket text,out object_key text)
returns record language sql as $$
  select case when v like '%https://%' then 'r2' end,null::text,null::text
$$;
create function private.fixture_refresh_index() returns trigger language plpgsql as $$
begin
  delete from public.tenant_media_links where resource_type='site_plans' and resource_id=new.id;
  insert into public.tenant_media_links(organization_id,asset_id,resource_type,resource_id,slot,audit_tag)
    values(new.organization_id,'cccccccc-cccc-cccc-cccc-cccccccccccc','site_plans',new.id,'auto','rewritten')
    on conflict(asset_id,resource_type,resource_id,slot) do nothing;
  return null;
end $$;
create trigger fixture_refresh_index after update on public.site_plans
  for each row execute function private.fixture_refresh_index();
\ir ../migrations/20261227103000_plan_v3_sheet.sql

do $$
declare r text;
begin
  foreach r in array array['anon','authenticated','service_role'] loop
    if has_function_privilege(r,'private.plan_v3_admit_sheet(uuid,text,text,text)','EXECUTE')
      or has_function_privilege(r,'private.plan_v3_sheet_scope()','EXECUTE')
      or has_function_privilege(r,'private.plan_v3_keep_sheet_link()','EXECUTE')
      or has_function_privilege(r,'private.plan_v3_sheet_relations()','EXECUTE')
    then raise exception 'Sheet permission leaked'; end if;
  end loop;
  begin
    perform private.plan_v3_admit_sheet('00000000-0000-0000-0000-000000000001','site','p',repeat('11',16));
    raise exception 'Inactive guards';
  exception when sqlstate '55000' then null;
  end;
end $$;
update private.plan_v3_fence set org='00000000-0000-0000-0000-000000000001',site='site';
select private.plan_v3_authority_switch(org,site,true,repeat('12',16)) from private.plan_v3_fence;
commit;

begin;
alter table public.site_plans disable trigger bt_v3_sheet_scope;
do $$ begin
  perform private.plan_v3_admit_sheet('00000000-0000-0000-0000-000000000001','site','p',repeat('13',16));
  raise exception 'Missing trigger';
exception when sqlstate '55000' then null;
end $$;
rollback;
do $$
declare o uuid:='00000000-0000-0000-0000-000000000001'; p text;
begin
  foreach p in array array['removed','missing-file','out-of-site','out-of-org','no-link','unknown',
                           'superseded','old-revision','wrong-file','hidden'] loop
    if private.plan_v3_admit_sheet(o,'site',p,repeat('13',16)) is not null
      then raise exception 'Invisible sheet % accepted',p; end if;
  end loop;
  begin
    perform private.plan_v3_admit_sheet(o,'site','p',repeat('6',32));
    raise exception 'Creation nonce reused';
  exception when unique_violation then null;
  end;
  begin
    update public.site_plans set annotations='[1]' where id='p';
    raise exception 'Legacy annotation';
  exception when sqlstate '55000' then null;
  end;
end $$;

do $$
declare o uuid:='00000000-0000-0000-0000-000000000001'; q text;
begin
  if private.plan_v3_admit_sheet(o,'site','p',repeat('13',16)) is distinct from repeat('13',16)
    then raise exception 'Admission refused'; end if;
  update public.site_plans set annotations='[{"x":1,"y":2}]' where id='p';
  insert into public.site_plan_progress(organization_id,plan_id,document) values(o,'p','{}');
  update public.site_plan_progress set document='{"progress":25}' where plan_id='p';
  foreach q in array array[
    $q$update public.site_plans set annotations='[]' where id='p2'$q$,
    $q$update public.site_plans set annotations='["https://fixture.invalid/upload"]' where id='p'$q$,
    $q$update public.site_plans set annotations='["btmedia://cccccccc-cccc-cccc-cccc-cccccccccccc"]' where id='p'$q$,
    $q$update public.site_plans set chantier_id='elsewhere' where id='p'$q$,
    $q$update public.site_plans set organization_id=null where id='p'$q$,
    $q$update public.site_plans set file_deleted_at=now() where id='p'$q$,
    $q$delete from public.site_plans where id='p'$q$,
    $q$update public.site_plan_progress set plan_id='p2' where plan_id='p'$q$,
    $q$update public.site_plan_progress set organization_id=null where plan_id='p'$q$,
    $q$insert into public.site_plan_progress(organization_id,plan_id) select organization_id,'p2' from public.site_plans where id='p'$q$,
    $q$delete from public.site_plan_progress where plan_id='p'$q$,
    $q$update public.reserves set title='not allowed' where id='pin'$q$,
    $q$update public.organization_memberships set status='suspended'$q$,
    $q$delete from public.tenant_media_links where resource_id='p'$q$,
    $q$update public.tenant_media_objects set status='deleted'$q$
  ] loop
    begin
      execute q;
      raise exception 'Sheet scope escaped %',q;
    exception when sqlstate '55000' then null;
    end;
  end loop;
end $$;
do $$ begin
  if (select count(*) from public.tenant_media_links where resource_id='p' and audit_tag='original')<>1
    or (select annotations from public.site_plans where id='p') is distinct from '[{"x":1,"y":2}]'::jsonb
    or (select document from public.site_plan_progress where plan_id='p') is distinct from '{"progress":25}'::jsonb
    or not exists(select from private.plan_v3_receipts where nonce=repeat('13',16) and intent='sheet' and sheet_plan='p')
  then raise exception 'Incorrect sheet commit'; end if;
  begin
    perform private.plan_v3_admit_sheet('00000000-0000-0000-0000-000000000001','site','p2',repeat('13',16));
    raise exception 'Nonce replay';
  exception when unique_violation then null;
  end;
  begin
    update public.site_plan_progress set document='{}' where plan_id='p';
    raise exception 'Prior permit reused';
  exception when sqlstate '55000' then null;
  end;
end $$;
select private.plan_v3_authority_switch(org,site,false,repeat('14',16)) from private.plan_v3_fence;
update private.plan_v3_fence set org=null,site=null;
