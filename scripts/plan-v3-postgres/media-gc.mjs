// Runs only inside the disposable d1-fence fixture, after business images.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';

const sql=file=>readFileSync(new URL('../../supabase/migrations/'+file,import.meta.url),'utf8');
const registry=sql('20260810193713_add_private_tenant_media_registry.sql');
const migration=sql('20261229082000_plan_v3_media_gc.sql');
const rpc='public.server_claim_media_gc_candidates';
const start=registry.indexOf('create or replace function '+rpc);
const end=registry.indexOf('revoke all on function',start);
const acl=registry.split('\n').filter(line=>/^(grant|revoke) /.test(line) && line.includes(rpc+'('));
assert.ok(start>=0 && end>start && acl.length===2);

export async function checkMediaGC({a,b,org,arm,drain,authority,toggle,race,rollback}) {
  const fixture=await a.query(`select current_database()='bt_v3_test' and current_user='postgres'
    and current_setting('server_version_num')::integer / 10000 = 17
    and to_regprocedure('private.fixture_refresh_index()') is not null
    and to_regprocedure('${rpc}(integer)') is null
    and exists(select from private.plan_v3_fence where singleton and org is null and drain_org is null)
    and exists(select from private.plan_v3_authority where singleton and org is null) as inactive`);
  assert.equal(fixture.rows[0].inactive,true);
  const definition=async()=> (await a.query(`
    select oid,proacl,proowner,prosecdef,proconfig,provolatile,
      pg_get_function_arguments(oid),pg_get_function_result(oid)
    from pg_proc where oid='${rpc}(integer)'::regprocedure`)).rows[0];
  // Use the original service function and ACL as the reference implementation.
  await a.query(registry.slice(start,end)+acl.join('\n'));
  const before=await definition();
  const other=randomUUID();
  await a.query(`
    insert into public.tenant_media_objects
      (id,organization_id,provider,bucket,object_key,status,created_at,updated_at,completed_at)
    select gen_random_uuid(),tenant,'r2','photos',key,state,stamp,stamp,stamp from (
      values ($1::uuid,'held-old','pending',now()-interval '10 days'),
        ($1,'held-ready','ready',now()-interval '9 days'),
        ($1,'held-retry','delete_pending',now()-interval '8 days'),
        ($2::uuid,'linked','ready',now()-interval '7 days'),
        ($2,'expired','pending',now()-interval '6 days'),
        ($2,'unlinked','ready',now()-interval '5 days'),
        ($2,'retry','delete_pending',now()-interval '2 hours'),
        ($2,'upload','pending',now()-interval '23 hours'),
        ($2,'recent','ready',now()-interval '23 hours'),
        ($2,'backoff','delete_pending',now()-interval '30 minutes')
    ) t(tenant,key,state,stamp);
  `,[org,other]);
  await a.query(`insert into public.tenant_media_links(organization_id,asset_id,resource_type,resource_id,slot)
    select organization_id,id,'messages','gc','auto' from public.tenant_media_objects where object_key='linked'`);
  const claim=async(c,limit)=>{
    await c.query('begin');
    try {
      await c.query('set local role service_role');
      const {rows}=await c.query(limit===undefined ? `select * from ${rpc}()` : `select * from ${rpc}($1)`,
        limit===undefined ? [] : [limit]);
      return rows.sort((x,y)=>x.object_key.localeCompare(y.object_key));
    } finally {await c.query('rollback');}
  };
  const keys=rows=>rows.map(row=>row.object_key);
  const legacy=await claim(a);
  assert.deepEqual(keys(legacy),['expired','held-old','held-ready','held-retry','retry','unlinked']);
  assert.deepEqual(keys(await claim(a,0)),['held-old']);
  await a.query('begin;\n'+migration+'\ncommit;');
  assert.deepEqual(await definition(),before);
  assert.deepEqual(await claim(a),legacy);
  const otherOnly=legacy.filter(row=>!row.object_key.startsWith('held-'));
  // A claim waiting on an aborted drain can still see the full legacy set.
  await race(drain,async c=>{assert.deepEqual(await claim(c),legacy);return true;},'ROLLBACK');
  await race(drain,async c=>{assert.deepEqual(keys(await claim(c,1)),['expired']);return true;});
  await rollback(()=>assert.rejects(a.query(migration),{code:'55000'}));
  assert.deepEqual(await claim(a,null),otherOnly);
  await a.query('update private.plan_v3_fence set drain_org=null,drain_site=null where singleton');
  await a.query('begin isolation level repeatable read');
  try {
    await a.query('select * from private.plan_v3_fence');
    await arm(b);
    await assert.rejects(a.query(`select * from ${rpc}()`),{code:'40001'});
  } finally {await a.query('rollback');}
  assert.deepEqual(await claim(a),otherOnly);
  await authority(a,true);
  assert.deepEqual(await claim(a),otherOnly);
  await toggle(a,true);
  await rollback(async()=>{
    // The first eligible unrelated object is already held by another collector.
    await a.query("select id from public.tenant_media_objects where object_key='expired' for update");
    assert.deepEqual(keys(await claim(b,1)),['unlinked']);
  });
  await rollback(async()=>{
    assert.deepEqual(keys((await a.query(`select * from ${rpc}() order by object_key`)).rows),keys(otherOnly));
    const changed=await a.query(`select object_key from public.tenant_media_objects
      where updated_at=now() and status='delete_pending' order by object_key`);
    assert.deepEqual(keys(changed.rows),keys(otherOnly));
  });
  await toggle(a,false);
  await authority(a,false);
  await a.query('update private.plan_v3_fence set org=null,site=null where singleton');
  assert.deepEqual(await claim(a),legacy);
  console.log('Media GC service ACL, mixed batches, drain, D1, lock contention and rollback passed.');
}
