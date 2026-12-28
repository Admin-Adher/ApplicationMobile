import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {Buffer} from 'node:buffer';
import test from 'node:test';
import assert from 'node:assert/strict';
import {preparePlanPhotos,seedPlanPhotos} from './plan-photo-import-v3.mjs';
import {copyLegacyPlanPhotos} from './plan-photo-copy-v3.mjs';
import {image,head} from './plan-photo-fixture.mjs';

// This scale test isolates the real registry schema and importer, with
// synthetic prerequisite tables. plan-photo-v3.node.mjs covers the complete
// coordinator, account, publisher, mutation and revocation lifecycle.
function database(t,{org,site,baseline},plans,rows){
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE bt_generations (gen TEXT PRIMARY KEY,org,site,state,valid_until);
    CREATE TABLE bt_plan_writers (org,site,nonce,status,d1_baseline,d1_seed);
    CREATE TABLE bt_journal_commits (org,site,nonce,sealed,revision);
    CREATE TABLE bt_sheet_commits (org,site,sealed,revision);
    CREATE TABLE bt_catalog (gen,plan,PRIMARY KEY(gen,plan));
    CREATE TABLE bt_journal_log (org,site,revision,kind,ref,body,PRIMARY KEY(org,site,revision,kind,ref));`);
  sql.exec(readFileSync(new URL('./plan-photo-v3.sql',import.meta.url),'utf8'));
  const insert=(s,...args)=>sql.prepare(s).run(...args);
  insert("INSERT INTO bt_generations VALUES (?,?,?,'blocked',?)",baseline,org,site,Date.now()+60000);
  insert("INSERT INTO bt_plan_writers VALUES (?,?,1,'released',?,1)",org,site,baseline);
  insert('INSERT INTO bt_journal_commits VALUES (?,?,1,1,0)',org,site);
  insert('INSERT INTO bt_sheet_commits VALUES (?,?,1,0)',org,site);
  for(const plan of plans)insert('INSERT INTO bt_catalog VALUES (?,?)',baseline,plan);
  for(const row of rows)insert("INSERT INTO bt_journal_log VALUES (?,?,0,'reserves',?,?)",org,site,row.id,JSON.stringify(row));
  let chunks=0;
  const db={
    withSession(mode){assert.equal(mode,'first-primary');return db;},
    prepare(text){return {bind(...args){
      if(text.startsWith('INSERT INTO bt_photo_items')){
        chunks++;
        assert.ok(Buffer.byteLength(args[1])<=98304);
      }
      return {run:()=>({success:true,meta:insert(text,...args)}),all:()=>({success:true,results:sql.prepare(text).all(...args)})};
    }};},
    async batch(statements){
      sql.exec('BEGIN');
      try{const results=statements.map(x=>x.run());sql.exec('COMMIT');return results;}
      catch(error){sql.exec('ROLLBACK');throw error;}
    },
  };
  return {sql,db,chunks:()=>chunks};
}

test('942 synthetic rows, 892 on 35 plans, one independent, three private copies and three local files',async t=>{
  const org=randomUUID(),site='site',baseline=randomUUID(),plans=Array.from({length:35},(_,i)=>'plan-'+i);
  const pilot={org,site,baseline,enabled:true,syncLists:true,dataStore:'d1'};
  const rows=Array.from({length:942},(_,i)=>({id:randomUUID(),organization_id:org,chantier_id:site,plan_id:plans[i%35],
    photo_uri:null,photos:[],deleted_at:null,archived_at:i<893?null:'2026-01-03'}));
  rows[892].plan_id=null;
  const assets=[],links=[],objects=[],origin='https://fixture.supabase.co';
  function add(row,ready,supabase){
    const id=randomUUID(),key='archive/'+randomUUID()+'.jpg';
    const uri=ready?'btmedia://'+id:(supabase?origin+'/storage/v1/object/public/photos/':'https://photos.invalid/')+key;
    assets.push({id,organization_id:org,provider:supabase?'supabase':'r2',bucket:'photos',object_key:key,
      status:ready?'ready':'legacy',deleted_at:null,legacy_url:ready?null:uri,etag:ready?head.etag:null,
      actual_size:ready?head.size:null,content_type:ready?head.contentType:null});
    row.photos.push({id:randomUUID(),uri});
    row.photo_uri??=uri;
    const link={organization_id:org,resource_type:'reserves',resource_id:row.id,asset_id:id};
    links.push({...link,slot:'photos:'+row.photos.length});
    if(assets.length<=266)links.push({...link,slot:row.photos.length>1?'auto':assets.length%2?'photos':'photo_uri'});
    if(supabase)objects.push({id:randomUUID(),version:randomUUID(),bucket_id:'photos',name:key,
      metadata:{size:image.length,eTag:head.etag,mimetype:'image/jpeg'}});
  }
  for(let i=0;i<771;i++)add(rows[i<5?0:i],i<118,i>=769);
  assert.equal(links.length,1037);
  for(let i=0;i<43;i++)add(rows[892+i],i<4,i===42);
  for(let i=771;i<774;i++)rows[i].photo_uri='file:///unavailable/'+i;
  const registry={assets,links,expected:{photos:775,assets:814,links:1080}};
  const preflight=()=>preparePlanPhotos(pilot,rows,plans,registry);
  assert.throws(preflight,/PHOTO_OBJECT/);
  const stored=new Set();
  const response=()=>new Response(image,{headers:{etag:'"one"','content-type':head.contentType,'last-modified':head.lastModified}});
  const io={read:async()=>response(),get:async()=>response(),
    createOnly:async key=>{assert.ok(!stored.has(key));stored.add(key);return 200;},
    head:async key=>stored.has(key)?head:{ok:false,status:404}};
  const copied=await copyLegacyPlanPhotos({io,origin,expected:3,mode:'copy-legacy-photos',pilot},rows,registry,objects);
  assert.equal(copied.receipts.length,3);
  assert.equal(stored.size,3);
  assert.throws(()=>preparePlanPhotos(pilot,rows,plans,copied.registry),/PHOTO_REFERENCE/);
  // A separate synthetic complete source includes three independently
  // registered replacements. No copying or guessing a published file URI.
  for(let i=771;i<774;i++){rows[i].photo_uri=null;add(rows[i],true,false);}
  const complete={assets:[...copied.registry.assets,...assets.slice(814)],links,expected:{photos:775,assets:817,links:1083}};
  const {db,sql,chunks}=database(t,pilot,plans,rows);
  const seen=new Set(),typed=new Set(complete.assets.filter(a=>a.content_type).map(a=>a.object_key));
  const bucket={head:async key=>{
    assert.ok(!seen.has(key));seen.add(key);
    return typed.has(key)?head:{...head,contentType:undefined};
  }};
  assert.deepEqual(await seedPlanPhotos({db,pilot,bucket},rows,complete),{photos:775,assets:775});
  assert.ok(chunks()>1);
  assert.equal(seen.size,775);
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_photo_items').get().n,774);
  assert.deepEqual(sql.prepare('SELECT reserve FROM bt_unassigned_photos').all().map(r=>r.reserve),[rows[892].id]);
  assert.equal(sql.prepare("SELECT count(*) n FROM bt_photo_items WHERE format='application/octet-stream'").get().n,651);
  assert.equal(sql.prepare('SELECT sealed FROM bt_photo_sets').get().sealed,1);
});
