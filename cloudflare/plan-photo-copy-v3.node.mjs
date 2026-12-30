import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {copyLegacyPlanPhotos} from './plan-photo-copy-v3.mjs';
import {preparePlanPhotos} from './plan-photo-import-v3.mjs';
import {registry,image,head} from './plan-photo-fixture.mjs';
import {org,site,plan} from './plan-d1-fixture.mjs';

const origin='https://fixture.supabase.co',key='old/photo 1.jpg';
const url=origin+'/storage/v1/object/public/photos/'+encodeURI(key);
const pilot={enabled:true,dataStore:'d1',syncLists:true,org,site,baseline:randomUUID()};
function response(data,etag){
  return new Response(data,{headers:{etag:'"'+etag+'"','content-type':head.contentType,
    'last-modified':head.lastModified,'content-length':String(image.length)}});
}
function setup(){
  const data=registry();
  Object.assign(data.assets[0],{provider:'supabase',object_key:key,legacy_url:url});
  const rows=[{id:'one',organization_id:org,chantier_id:site,plan_id:plan,deleted_at:null,
    photo_uri:url,photos:[{uri:url}]}];
  const objects=[{id:randomUUID(),version:randomUUID(),bucket_id:'photos',name:key,
    metadata:{eTag:'"source"',size:image.length,mimetype:'image/jpeg'}}];
  const copies=new Map(),events=[];
  const io={
    async read(host,source){assert.equal(host,origin);assert.equal(source.key,key);
      events.push('source');return response(image,'source');},
    async head(k){events.push('head');return copies.has(k)?head:{ok:false,status:404};},
    async createOnly(k,bytes,type){events.push('put');assert.equal(type,'image/jpeg');
      if(copies.has(k))return 412;copies.set(k,bytes);return 200;},
    async get(k,etag){events.push('get');assert.equal(etag,head.etag);return response(copies.get(k),etag);},
  };
  const run=(opts={})=>copyLegacyPlanPhotos({origin,pilot,expected:1,io,mode:'copy-legacy-photos',...opts},rows,data,objects);
  return {rows,objects,data,io,events,run,copies};
}

test('copy once with no in-place change, verify on every retry, keep the same reference and exact slots',async()=>{
  const {run,events,data,rows,copies}=setup(),old=structuredClone(data);
  const a=await run(),b=await run();
  assert.deepEqual(a,b);
  assert.deepEqual(events,['source','head','put','head','get','source','head','get']);
  assert.deepEqual(data,old);
  assert.equal(copies.size,1);
  assert.deepEqual(a.registry.links,data.links);
  const [entry]=preparePlanPhotos(pilot,rows,[plan],a.registry);
  assert.equal(entry.asset.provider,'r2');
  assert.equal(entry.asset.id,data.assets[0].id);
  assert.equal(entry.ref,url);
  assert.equal(entry.asset.object_key,'photos/plan-v3/'+org+'/'+entry.asset.id+'/'+a.receipts[0].sha256+'.jpg');
  assert.equal(entry.asset.etag,head.etag);
});
test('archive copies grant no access and do not hide inaccessible local photos from the importer',async()=>{
  const {run,rows}=setup();
  rows[0].archived_at='2026-01-03';
  const {registry}=await run();
  registry.expected.photos=0;
  assert.deepEqual(preparePlanPhotos(pilot,rows,[plan],registry),[]);
  rows[0].archived_at=null;
  rows[0].photos.push({uri:'file:///tmp/other'});
  assert.throws(()=>preparePlanPhotos(pilot,rows,[plan],registry),/PHOTO_REFERENCE/);
});
test('reject scope, link, path, registry and source metadata drift before any I/O',async()=>{
  for(const mutate of [
    x=>{x.rows[0].organization_id=randomUUID();},x=>{x.rows[0].deleted_at='yesterday';},
    x=>{x.data.links[0].slot='photos:2';},x=>{x.data.assets[0].legacy_url=url+'?secret=x';},
    x=>{x.data.assets[0].object_key='../other';},x=>{x.data.assets[0].etag='another';},
    x=>{x.objects[0].metadata.size=5000000;},x=>{x.objects[0].metadata.mimetype='text/html';},
    x=>{x.objects[0].version=null;},x=>{x.objects[0].bucket_id='documents';},
  ]){
    const fixture=setup();mutate(fixture);
    await assert.rejects(fixture.run());
    assert.deepEqual(fixture.events,[]);
  }
  const {run,events}=setup();
  await assert.rejects(run({mode:'disabled'}),/DISABLED/);
  await assert.rejects(run({origin:'https://other.supabase.co'}));
  await assert.rejects(run({expected:2}));
  await assert.rejects(run({signal:AbortSignal.abort()}));
  assert.deepEqual(events,[]);
});
test('never overwrite, never accept a stale ETag or unequal bytes, fail closed on ambiguous PUT',async()=>{
  const {run,io,events}=setup();
  const read=io.read,headFn=io.head;
  io.read=async()=>response(image,'other');
  await assert.rejects(run(),/PHOTO_COPY_HEADERS/);
  io.read=async()=>response(new Uint8Array(60),'source');
  await assert.rejects(run(),/PHOTO_COPY_SIZE/);
  io.read=read;
  io.head=async()=>({ok:false,status:503});
  await assert.rejects(run(),/PHOTO_COPY_HEAD/);
  assert.deepEqual(events,['source']);
  const wrong=image.slice();wrong[6]++;
  io.head=async()=>head;
  io.get=async()=>response(wrong,head.etag);
  await assert.rejects(run(),/PHOTO_COPY_DIGEST/);
  assert.ok(!events.includes('put'));
  io.head=headFn;
  io.createOnly=async()=>503;
  await assert.rejects(run(),/PHOTO_COPY_PUT/);
});
