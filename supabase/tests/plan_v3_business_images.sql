-- Disposable fixture after plan_v3_retention, assembled by business-images.mjs.
do $$ begin
  if current_database()<>'bt_v3_test' or current_user<>'postgres'
    or current_setting('server_version_num')::integer / 10000 <> 17
    or to_regprocedure('private.fixture_refresh_index()') is null
    or exists(select from private.plan_v3_fence where org is not null)
    or exists(select from private.plan_v3_authority where org is not null)
  then raise exception 'Disposable inactive fixture required'; end if;
end $$;
begin;
alter table public.tenant_media_objects add column owner_user_id uuid, add column actual_size bigint,
  add column expected_size bigint, add column original_filename text,add column content_type text,
  add column bucket text,add column etag text,add column updated_at timestamptz default now(),
  add column created_at timestamptz default now(),add column completed_at timestamptz;
alter table public.tenant_media_links add column created_by uuid;
create table public.messages(id text primary key,organization_id uuid,sender_id uuid,attachment_uri text);
create table public.inventory_products(id text primary key,organization_id uuid,photo_url text,stock int);
insert into auth.sessions(id,user_id) values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') on conflict do nothing;
create or replace function auth.uid() returns uuid language sql stable as $$
  select (current_setting('request.jwt.claims',true)::jsonb->>'sub')::uuid
$$;
-- INSERT LEGACY FUNCTIONS
create trigger sync_media_resource_links after insert or update or delete on public.messages
  for each row execute function private.sync_media_resource_links();
create trigger sync_media_resource_links after insert or update or delete on public.inventory_products
  for each row execute function private.sync_media_resource_links();
-- INSERT MIGRATION
commit;
-- next transaction
do $$
declare r text;
begin
  foreach r in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(r,'private.plan_v3_business_scope','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      or has_table_privilege(r,'private.plan_v3_business_images','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      or has_function_privilege(r,'private.plan_v3_business_allowed(text,text,jsonb,jsonb)','EXECUTE')
      or has_function_privilege(r,'private.plan_v3_keep_business_link()','EXECUTE')
      or has_function_privilege(r,'private.plan_v3_business_reference(private.plan_v3_business_images,text)','EXECUTE')
      or has_function_privilege(r,'public.server_business_image_v3(uuid,text,uuid,uuid,bigint,text,text,uuid,text)','EXECUTE')
         is distinct from (r='service_role')
    then raise exception 'Role drift %',r; end if;
  end loop;
end $$;
update private.plan_v3_fence set org='00000000-0000-0000-0000-000000000001',site='site' where singleton;
-- next transaction
select private.plan_v3_authority_switch(org,site,true,repeat('cc10',8)) from private.plan_v3_fence;
-- next transaction
select private.plan_v3_d1_switch(org,site,'00000000-0000-0000-0000-000000000123',true,repeat('cc11',8))
  from private.plan_v3_fence;
-- next transaction
select set_config('request.jwt.claims',
  '{"sub":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa","session_id":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"}',false);
do $$ begin
  perform public.server_business_image_v3(org,site,auth.uid(),'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    15,'messages','image/jpeg') from private.plan_v3_authority;
  raise exception 'Implicit activation';
exception when sqlstate '55000' then
  if sqlerrm<>'BUSINESS_IMAGE_SCOPE' then raise; end if;
end $$;
insert into private.plan_v3_business_scope(org,site,baseline,activation)
  select org,site,d1_baseline,xmin from private.plan_v3_authority where singleton;
do $$
declare t text; a private.plan_v3_authority%rowtype;
begin
  select * into strict a from private.plan_v3_authority;
  foreach t in array array['site_plans','reserves','photos','documents','inspection_projects'] loop
    begin
      perform public.server_business_image_v3(a.org,a.site,auth.uid(),'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        15,t,'image/jpeg');
      raise exception 'Unsafe destination %',t;
    exception when check_violation then null; end;
  end loop;
  begin
    perform public.server_business_image_v3(a.org,a.site,auth.uid(),gen_random_uuid(),15,'messages','image/jpeg');
    raise exception 'Unverified session';
  exception when sqlstate '55000' then null; end;
  begin
    perform public.server_business_image_v3(a.org,a.site,auth.uid(),'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      15,'messages','application/pdf');
    raise exception 'PDF in image flow';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.server_begin_media_upload(auth.uid(),'photo','business-v3-'||gen_random_uuid(),'image/jpeg',15,'r2');
    raise exception 'Legacy reservation';
  exception when sqlstate '55000' then null; end;
end $$;
-- next transaction
select public.server_business_image_v3(org,site,auth.uid(),'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  15,'messages','image/jpeg') from private.plan_v3_authority;
-- next transaction
select public.server_business_image_v3(org,site,auth.uid(),'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  15,'inventory_products','image/jpeg') from private.plan_v3_authority;
do $$
declare i private.plan_v3_business_images%rowtype;
begin
  select * into strict i from private.plan_v3_business_images where destination='messages';
  begin
    perform public.server_complete_media_upload(i.actor,i.asset,15,'etag');
    raise exception 'Legacy completion';
  exception when sqlstate '55000' then null; end;
  begin
    update public.tenant_media_objects set object_key='demo.pdf' where id=i.asset;
    raise exception 'Rekey';
  exception when sqlstate '55000' then null; end;
  begin
    perform public.server_business_image_v3(i.org,i.site,i.actor,i.session_id,1,p_asset=>i.asset,p_etag=>'etag');
    raise exception 'Size mismatch';
  exception when sqlstate '55000' or invalid_parameter_value then null; end;
  begin
    update auth.sessions set not_after=now()-interval '1 minute';
    perform public.server_business_image_v3(i.org,i.site,i.actor,i.session_id,15,p_asset=>i.asset,p_etag=>'etag');
    raise exception 'Expired session';
  exception when sqlstate '55000' then null; end;
end $$;
-- next transaction
select public.server_business_image_v3(org,site,actor,session_id,15,p_asset=>asset,p_etag=>'etag')
  from private.plan_v3_business_images;
-- next transaction
select public.server_business_image_v3(org,site,actor,session_id,15,p_asset=>asset,p_etag=>'etag')
  from private.plan_v3_business_images;
do $$
declare i private.plan_v3_business_images%rowtype; t text;
begin
  select * into strict i from private.plan_v3_business_images where destination='messages';
  foreach t in array array['site_plans','reserves','photos','documents','messages'] loop
    begin
      insert into public.tenant_media_links(organization_id,asset_id,resource_type,resource_id,slot,created_by)
        values(i.org,i.asset,t,'p','auto',i.actor);
      raise exception 'Forged link to %',t;
    exception when sqlstate '55000' then null; end;
  end loop;
  begin
    insert into public.inventory_products values ('wrong',i.org,'btmedia://'||i.asset,1);
    raise exception 'Cross-domain reuse';
  exception when sqlstate '55000' then null; end;
  begin
    insert into public.messages values ('wrong',i.org,gen_random_uuid(),'btmedia://'||i.asset);
    raise exception 'Wrong sender';
  exception when sqlstate '55000' then null; end;
  begin
    perform set_config('request.jwt.claims',jsonb_build_object('sub',i.actor,'session_id',gen_random_uuid())::text,true);
    insert into public.messages values ('wrong',i.org,i.actor,'btmedia://'||i.asset);
    raise exception 'Wrong session';
  exception when sqlstate '55000' then null; end;
  begin
    insert into public.messages values ('wrong',i.org,i.actor,'btmedia://cccccccc-cccc-cccc-cccc-cccccccccccc');
    raise exception 'Legacy plan asset sharing';
  exception when sqlstate '55000' then null; end;
end $$;
-- next transaction
insert into public.messages select 'message',org,actor,'btmedia://'||asset
  from private.plan_v3_business_images where destination='messages';
insert into public.inventory_products select 'product',org,'btmedia://'||asset,0
  from private.plan_v3_business_images where destination='inventory_products';
update public.inventory_products set stock=stock+1;
do $$
declare i private.plan_v3_business_images%rowtype;
begin
  select * into strict i from private.plan_v3_business_images where destination='messages';
  begin
    insert into public.messages values ('reuse',i.org,i.actor,'btmedia://'||i.asset);
    raise exception 'Second reference';
  exception when sqlstate '55000' then null; end;
  begin
    update public.tenant_media_links set resource_type='reserves' where asset_id=i.asset;
    raise exception 'Moved link';
  exception when sqlstate '55000' then null; end;
  begin
    update public.tenant_media_objects set status='delete_pending' where id=i.asset;
    raise exception 'Garbage collection';
  exception when sqlstate '55000' then null; end;
  begin
    update public.tenant_media_objects set status='delete_pending' where id='cccccccc-cccc-cccc-cccc-cccccccccccc';
    raise exception 'Plan garbage collection';
  exception when sqlstate '55000' then null; end;
  if (select count(*) from private.plan_v3_business_images x join public.tenant_media_links l
      on l.asset_id=x.asset and l.resource_id=x.linked_id and x.destination=l.resource_type)<>2
    or private.plan_v3_d1_locked(i.org,i.site,i.baseline) is not true
  then raise exception 'Lost links or altered fence'; end if;
end $$;
-- next transaction
select private.plan_v3_d1_switch(org,site,d1_baseline,false,repeat('cc12',8)) from private.plan_v3_authority;
-- next transaction
select private.plan_v3_d1_switch(org,site,'00000000-0000-0000-0000-000000000123',true,repeat('cc14',8))
  from private.plan_v3_fence;
do $$ begin
  perform public.server_business_image_v3(org,site,auth.uid(),'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    15,'messages','image/jpeg') from private.plan_v3_authority;
  raise exception 'Stale opt-in';
exception when sqlstate '55000' then
  if sqlerrm<>'BUSINESS_IMAGE_SCOPE' then raise; end if;
end $$;
-- next transaction
select private.plan_v3_d1_switch(org,site,d1_baseline,false,repeat('cc15',8)) from private.plan_v3_authority;
-- next transaction
select private.plan_v3_authority_switch(org,site,false,repeat('cc13',8)) from private.plan_v3_fence;
update private.plan_v3_fence set site=null,org=null;
select * from public.server_begin_media_upload(auth.uid(),'photo','legacy.jpg','image/jpeg',15,'r2');
