-- psql -v ON_ERROR_STOP=1 -f supabase/tests/plan_v3_inventory_links.sql
-- Run only after scripts/plan-v3-postgres/d1-fence.mjs in its disposable database.
\set ON_ERROR_STOP on
do $$ begin
  if current_database()<>'bt_v3_test' or current_user<>'postgres'
    or current_setting('server_version_num')::integer / 10000 <> 17
    or to_regprocedure('private.fixture_refresh_index()') is null
    or to_regprocedure('private.plan_v3_keep_inventory_link()') is not null
    or not exists(select from private.plan_v3_fence where singleton and org is null and drain_org is null)
    or not exists(select from private.plan_v3_authority where singleton and org is null)
  then raise exception 'Disposable inactive fixture required'; end if;
end $$;
begin;
alter table public.inventory_products add column chantier_id text, add column designation text;
create temporary table stock_fixture as
  select v.item,case when v.item='external' then gen_random_uuid() else p.organization_id end as org,
    p.chantier_id as site,gen_random_uuid() as asset
  from public.site_plans p cross join (values('held'),('second'),('external'),('unverified')) v(item)
  where p.id='p';
insert into public.tenant_media_objects(id,organization_id,provider,bucket,object_key,status)
  select asset,org,case when item='unverified' then 'supabase' else 'r2' end,
    'photos',asset::text,'ready' from stock_fixture;
insert into public.inventory_products(id,organization_id,chantier_id,photo_url,stock)
  select item,org,site,'btmedia://'||asset,0 from stock_fixture;
update public.tenant_media_links set audit_tag='preserved' where asset_id in (select asset from stock_fixture);
create temporary table stock_original as
  select l.asset_id,l.ctid as link_tid,to_jsonb(l) as link_row,m.ctid as media_tid,to_jsonb(m) as media_row
  from public.tenant_media_links l join public.tenant_media_objects m on m.id=l.asset_id
  join stock_fixture s on s.asset=m.id where s.item in ('held','second');
commit;

-- Reproduce the original failure on the real sync function, then roll back.
begin;
update private.plan_v3_fence set org=s.org,site=s.site from stock_fixture s where s.item='held';
select private.plan_v3_authority_switch(org,site,true,replace(gen_random_uuid()::text,'-',''))
  from private.plan_v3_fence;
do $$ begin
  update public.inventory_products set stock=stock+1 where id='held';
  raise exception 'Expected the original relink failure';
exception when sqlstate '55000' then
  if sqlerrm<>'PLAN_V3_AUTHORITY_FENCED' then raise; end if;
end $$;
rollback;

begin;
\ir ../migrations/20261229112000_plan_v3_inventory_links.sql
do $$
declare role_name text;
begin
  foreach role_name in array array['anon','authenticated','service_role'] loop
    if has_function_privilege(role_name,'private.plan_v3_inventory_identity()','EXECUTE')
      or has_function_privilege(role_name,'private.plan_v3_keep_inventory_link()','EXECUTE')
    then raise exception 'Inventory trigger privilege leaked'; end if;
  end loop;
end $$;
commit;
begin;
update public.inventory_products set stock=stock+1 where id='held';
do $$ begin
  if not exists(select from public.tenant_media_links where resource_id='held' and audit_tag='original')
  then raise exception 'Inactive relink changed'; end if;
end $$;
rollback;

begin;
update private.plan_v3_fence set org=s.org,site=s.site from stock_fixture s where s.item='held';
select private.plan_v3_authority_switch(org,site,true,replace(gen_random_uuid()::text,'-',''))
  from private.plan_v3_fence;
commit;
begin;
update public.inventory_products set stock=stock+1 where id='held';
select private.plan_v3_d1_switch(org,site,gen_random_uuid(),true,replace(gen_random_uuid()::text,'-',''))
  from private.plan_v3_fence;
commit;
begin;
update public.inventory_products set stock=stock+2,photo_url=coalesce(photo_url,'unused')
  where id in ('held','second','external');
update public.inventory_products set designation='updated' where id='second';
do $$
declare stmt text;
begin
  if (select count(*) from public.inventory_products where (id='held' and stock=3)
        or (id='second' and stock=2 and designation='updated') or (id='external' and stock=2))<>3
    or not exists(select from public.tenant_media_links where resource_id='external' and audit_tag='original')
    or (select count(*) from stock_original s
      join public.tenant_media_links l on l.asset_id=s.asset_id and l.ctid=s.link_tid and to_jsonb(l)=s.link_row
      join public.tenant_media_objects m on m.id=s.asset_id and m.ctid=s.media_tid and to_jsonb(m)=s.media_row)<>2
  then raise exception 'Stock, link, media or audit data mismatch'; end if;
  foreach stmt in array array[
    $q$update public.inventory_products set photo_url=null where id='held'$q$,
    $q$update public.inventory_products set photo_url=(select photo_url from public.inventory_products where id='second') where id='held'$q$,
    $q$update public.inventory_products set designation=photo_url where id='held'$q$,
    $q$update public.inventory_products set id='moved',photo_url=null where id='held'$q$,
    $q$update public.inventory_products set organization_id=gen_random_uuid(),photo_url=null where id='held'$q$,
    $q$update public.inventory_products set chantier_id='elsewhere' where id='held'$q$,
    $q$update public.inventory_products set stock=stock+1 where id='unverified'$q$,
    $q$delete from public.inventory_products where id='held'$q$,
    $q$delete from public.tenant_media_links where resource_id='held'$q$,
    $q$update public.tenant_media_links set slot='other' where resource_id='held'$q$,
    $q$update public.tenant_media_objects set status='delete_pending' where id=(select asset from stock_fixture where item='held')$q$
  ] loop
    begin
      execute stmt;
      raise exception 'Protected inventory mutation accepted';
    exception when sqlstate '55000' then
      if sqlerrm not in ('PLAN_V3_INVENTORY_IDENTITY','PLAN_V3_AUTHORITY_FENCED') then raise; end if;
    end;
  end loop;
  if not (select private.plan_v3_d1_locked(org,site,d1_baseline) from private.plan_v3_authority)
  then raise exception 'D1 lock lost'; end if;
end $$;
commit;
begin;
select private.plan_v3_d1_switch(org,site,d1_baseline,false,replace(gen_random_uuid()::text,'-',''))
  from private.plan_v3_authority;
commit;
begin;
select private.plan_v3_authority_switch(org,site,false,replace(gen_random_uuid()::text,'-',''))
  from private.plan_v3_fence;
update private.plan_v3_fence set org=null,site=null;
commit;
begin;
update public.inventory_products set photo_url=null where id='held';
do $$ begin
  if exists(select from public.tenant_media_links where resource_id='held')
    or not exists(select from public.tenant_media_objects m join stock_fixture s on m.id=s.asset
      where s.item='held' and m.status='delete_pending')
  then raise exception 'Normal unlink did not resume'; end if;
end $$;
rollback;
