import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {fixture,org,site,plan} from './plan-d1-fixture.mjs';
import {registry,url,head,key} from './plan-photo-fixture.mjs';
import {metadata} from './plan-photo-types-v3.mjs';
import {prepareDeferredCovers} from './plan-photo-deferred-v3.mjs';
import {bindPhotoSeed} from './plan-photo-import-v3.mjs';
import {importD1Journals} from './plan-d1-writer-v3.mjs';

const uri='file:///data/user/0/com.buildtrack.app/files/photos/reserve_v2_0000000000000_abcde.jpg';
const approval={reserve:'one',plan,version:1,uri};
const photos=()=>{const r=registry();r.expected.photos++;return r;};
const proofs=new Map([[key,metadata(head)]]);
const install=sql=>{
  for(const name of ['photo','photo-deferred'])
    sql.exec(readFileSync(new URL('./plan-'+name+'-v3.sql',import.meta.url),'utf8'));
};
const configurePhotoRows=([row])=>{
  row.photo_uri=uri;
  row.photo_annotations=null;
  row.photos[0].kind='resolution';
};
const snapshot=inventory=>({reserves:inventory.reserves.reserves,plans:inventory.sheets.plans});
const prepare=(pilot,data,expiry=Date.now()+60000)=>
  prepareDeferredCovers(pilot,data,photos(),[approval],expiry,proofs).seed;
const bucket={head:async k=>k===key?head:null};

test('a pinned local cover is private and recoverable, preserving the original and the resolution gallery',async t=>{
  let original;
  const {list,open,sql,opts}=await fixture(t,({opts,inventory,sql})=>{
    install(sql);
    original=structuredClone(inventory);
    const data=snapshot(inventory);
    assert.throws(()=>bindPhotoSeed(opts.pilot,data,photos(),Date.now()+60000,proofs),/PHOTO_REFERENCE/);
    const media=photos();
    const result=prepareDeferredCovers(opts.pilot,data,media,[approval],Date.now()+60000,proofs);
    assert.equal(result.deferredCovers,1);
    assert.deepEqual(media,photos());
    assert.equal(sql.prepare('SELECT count(*) n FROM bt_deferred_covers').get().n,0);
    opts.deferredCovers=result.seed;
  },{photoRef:url,configurePhotoRows,afterImport:async({opts,inventory})=>{
    const seed=()=>opts.deferredCovers({...opts,bucket},inventory.reserves.reserves);
    assert.deepEqual(await seed(),{photos:1,assets:1});
    await assert.rejects(seed(),/PHOTO_SCOPE/);
    assert.deepEqual(inventory,original);
  }});
  const retained=sql.prepare('SELECT entries,total FROM bt_deferred_covers WHERE baseline=? AND org=? AND site=?')
    .get(opts.pilot.baseline,org,site);
  assert.deepEqual(JSON.parse(retained.entries),[approval]);
  assert.equal(retained.total,2);
  assert.deepEqual(list('reserves')[0][2],{...original.reserves.reserves[0],photo_uri:null});
  assert.equal(JSON.stringify(await open()).includes(uri),false);
  assert.deepEqual(sql.prepare('SELECT ref FROM bt_photo_items').all().map(r=>r.ref),[url]);
  const frozen=sql.prepare("SELECT rows_json FROM bt_sync_pages WHERE gen=? AND kind='reserves'").get(opts.pilot.baseline);
  assert.equal(JSON.parse(frozen.rows_json)[0][2].photo_uri,uri);
  assert.throws(()=>sql.exec('DELETE FROM bt_deferred_covers'),/immutable/);
  assert.throws(()=>sql.exec('UPDATE bt_deferred_covers SET entries=entries'),/immutable/);
  assert.throws(()=>sql.exec('INSERT OR REPLACE INTO bt_deferred_covers SELECT * FROM bt_deferred_covers'),/invalid/);
});

test('rejects stale approvals, foreign scopes, substitute media, annotation loss and incomplete links',()=>{
  const pilot={org,site,baseline:randomUUID(),enabled:true,requirePhotoRegistry:true,dataStore:'d1',syncLists:true};
  const row={id:'one',plan_id:plan,organization_id:org,chantier_id:site,version:1,archived_at:null,deleted_at:null,
    photo_uri:uri,photo_annotations:[],photos:[{uri:url}]};
  const check=(patch={},approvals=[approval],inventory=photos(),verified=proofs)=>
    prepareDeferredCovers(pilot,{plans:[{id:plan}],reserves:[{...row,...patch}]},
      inventory,approvals,Date.now()+60000,verified);
  assert.equal(check().deferredCovers,1);
  for(const patch of [{plan_id:null},{plan_id:'unknown'},{organization_id:randomUUID()},{chantier_id:'other'},
      {archived_at:'archived'},{deleted_at:'deleted'},{version:2},{photo_annotations:[{x:1}]},
      {photo_annotations:undefined},{photos:[{uri:url},{uri,kind:'defect'}]},
      {photos:[{uri:url},{uri,kind:'resolution'}]},{comments:[{attachments:[{uri}]}]},
      {comments:[{attachments:[{uri:'content://test'}]}]}])
    assert.throws(()=>check(patch),/PHOTO_/);
  for(const approvals of [[],[approval,approval],...[{plan:'other'},{reserve:'other'},{version:2},
      {uri:uri.replace('abcde','other')},{slot:'photos'}].map(p=>[{...approval,...p}])])
    assert.throws(()=>check({},approvals),/PHOTO_DEFERRED/);
  for(const path of [url,'content://test',uri+'?a=1',uri.replace('photos','attachments')])
    assert.throws(()=>check({photo_uri:path},[{...approval,uri:path}]),/PHOTO_/);
  assert.throws(()=>check({},[approval],registry()),/PHOTO_COUNT/);
  assert.throws(()=>check({},[approval],photos(),new Map()),/PHOTO_HEAD/);
  assert.throws(()=>prepare(pilot,{plans:[{id:plan}],reserves:[row]},Date.now()),/PHOTO_EXPIRED/);
});

test('a direct operator call cannot widen the maximum scope of a private grant',()=>{
  const pilot={org,site,baseline:randomUUID(),enabled:true,requirePhotoRegistry:true,dataStore:'d1',syncLists:true};
  function prepareBatch(count){
    const approvals=Array.from({length:count},(_,i)=>({...approval,reserve:'test-'+i,uri:uri.replace('abcde','test'+i)}));
    const reserves=approvals.map(({reserve,uri})=>({id:reserve,plan_id:plan,organization_id:org,chantier_id:site,
      version:1,archived_at:null,deleted_at:null,photo_uri:uri,photo_annotations:null,photos:[]}));
    const empty={assets:[],links:[],expected:{assets:0,links:0,photos:count}};
    return prepareDeferredCovers(pilot,{plans:[{id:plan}],reserves},empty,approvals,Date.now()+60000,new Map());
  }
  assert.equal(prepareBatch(3).deferredCovers,3);
  assert.throws(()=>prepareBatch(4),/PHOTO_DEFERRED/);
});

test('writer rejects a stale or fabricated capability before acquiring a generation',async t=>{
  const stop=Error('end preflight');
  await assert.rejects(fixture(t,async({opts,inventory,sql})=>{
    const seed=prepare(opts.pilot,snapshot(inventory));
    const attempt=deferredCovers=>importD1Journals({...opts,deferredCovers},inventory);
    await assert.rejects(attempt(seed),/no such table/);
    install(sql);
    await assert.rejects(attempt(seed),/PHOTO_SCOPE/);
    await assert.rejects(attempt(async()=>[]),/PHOTO_SCOPE/);
    const foreign=prepare({...opts.pilot,baseline:randomUUID()},snapshot(inventory));
    await assert.rejects(attempt(foreign),/PHOTO_SCOPE/);
    const other=structuredClone(snapshot(inventory));
    other.reserves[0].photo_annotations=[];
    await assert.rejects(attempt(prepare(opts.pilot,other)),/PHOTO_ROWS/);
    const changed=structuredClone(inventory);
    changed.reserves.reserves[0].version++;
    const fresh=prepare(opts.pilot,snapshot(inventory));
    await assert.rejects(importD1Journals({...opts,deferredCovers:fresh},changed),/INVENTORY/);
    const now=Date.now();
    const expiring=prepare(opts.pilot,snapshot(inventory),now+30000);
    t.mock.method(Date,'now',()=>now+30001);
    await assert.rejects(attempt(expiring),/PHOTO_EXPIRED/);
    assert.equal(sql.prepare('SELECT state FROM bt_generations').get().state,'active');
    assert.equal(sql.prepare('SELECT count(*) n FROM bt_plan_writers').get().n,0);
    throw stop;
  },{photoRef:url,configurePhotoRows}),stop);
});

for(const mode of ['row','readback','expiry','head','late loss','total']){
  test('drift at the photo seal keeps both journals blocked — '+mode,async t=>{
    const stop=Error('end negative case');
    const expiry=Date.now()+60000;
    await assert.rejects(fixture(t,({opts,inventory,sql})=>{
      install(sql);
      opts.deferredCovers=prepare(opts.pilot,snapshot(inventory),expiry);
    },{photoRef:url,configurePhotoRows,afterImport:async({opts,inventory,sql})=>{
      const rows=structuredClone(inventory.reserves.reserves);
      if(mode==='row')rows[0].version++;
      if(mode==='readback'){
        // Simulate an out-of-band restore with a missing private register.
        sql.exec('DROP TRIGGER bt_deferred_no_delete; DELETE FROM bt_deferred_covers');
      }
      if(mode==='total'){
        const batch=opts.db.batch;
        opts.db.batch=statements=>{
          // Drift between the last operator check and the SQL transaction.
          sql.exec('DROP TRIGGER bt_deferred_keep; UPDATE bt_deferred_covers SET total=total+1');
          return batch(statements);
        };
      }
      const storage={head:async k=>{
        if(mode==='expiry')t.mock.method(Date,'now',()=>expiry);
        if(mode==='head')return {...head,etag:'changed'};
        if(mode==='late loss')sql.exec('DROP TRIGGER bt_deferred_no_delete; DELETE FROM bt_deferred_covers');
        return bucket.head(k);
      }};
      const expected={row:/PHOTO_ROWS/,readback:/PHOTO_DEFERRED/,expiry:/PHOTO_EXPIRED/,
        head:/PHOTO_HEAD/,'late loss':/PHOTO_DEFERRED/,total:/deferred cover seal mismatch/};
      await assert.rejects(opts.deferredCovers({...opts,bucket:storage},rows),expected[mode]);
      assert.equal(sql.prepare('SELECT state FROM bt_generations').get().state,'blocked');
      assert.equal(sql.prepare('SELECT count(*) n FROM bt_photo_sets').get().n,0);
      assert.equal(sql.prepare('SELECT count(*) n FROM bt_photo_items').get().n,0);
      throw stop;
    }}),stop);
  });
}

test('multiple distinct approvals coexist with a retained independent photo',async t=>{
  const second={...approval,reserve:'other',uri:uri.replace('abcde','zzzzz')};
  const media=photos();
  media.links.push({...media.links[0],resource_id:'independent'});
  media.expected.links++;
  media.expected.photos+=2;
  const {list,sql}=await fixture(t,({opts,inventory,sql})=>{
    install(sql);
    const data=snapshot(inventory);
    const args=[opts.pilot,data,media];
    assert.throws(()=>prepareDeferredCovers(...args,[approval],Date.now()+60000,proofs),/PHOTO_DEFERRED/);
    assert.throws(()=>prepareDeferredCovers(...args,[approval,approval],Date.now()+60000,proofs),/PHOTO_DEFERRED/);
    opts.deferredCovers=prepareDeferredCovers(...args,[approval,second],Date.now()+60000,proofs).seed;
  },{photoRef:url,configurePhotoRows(rows,pins){
    configurePhotoRows(rows);
    pins.push({...pins[0],id:second.reserve,plan_number:2});
    rows.push({...rows[0],id:second.reserve,plan_number:2,photo_uri:second.uri,photos:[]});
    rows.push({...rows[0],id:'independent',plan_id:null,plan_number:null,plan_x:null,plan_y:null,photo_uri:url,photos:null});
  },afterImport:async({opts,inventory})=>{
    const result=await opts.deferredCovers({...opts,bucket},inventory.reserves.reserves);
    assert.deepEqual(result,{photos:2,assets:1});
  }});
  assert.equal(list('reserves').length,3);
  assert.equal(sql.prepare('SELECT ref FROM bt_unassigned_photos').get().ref,url);
  assert.equal(sql.prepare('SELECT expected FROM bt_photo_sets WHERE sealed=1').get().expected,1);
  assert.equal(sql.prepare('SELECT total FROM bt_deferred_covers').get().total,4);
});
