import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createJournalPhotoRegistry} from './plan-journal-photo-v3.mjs';
import {buildPlanJournalManifest,createPlanJournalReader} from './plan-journal-projection-v3.mjs';
const sha=x=>createHash('sha256').update(x,'utf8').digest('hex');
const uid=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');
const org=uid(1),actor=uid(2),site='site',plan='drawing',reserve='reserve',asset=uid(3);
const account='a'.repeat(32),bucket='private-pictures',plans='private-drawings',key='test/cover.jpg';
const q={org,actor,site,reserve,ref:'btmedia://'+asset};
const scope={org,site,epoch:uid(4),revision:'0',generation:uid(5)};
const etag='f'.repeat(32),modified='Fri, 01 Jan 2021 00:00:00 GMT',bytes=2048;
const digest=sha(['eu1',org,asset,'r2','photos',sha(key),'ready','','','','',''].join('\n'));
const rows=[[sha(key),digest,bytes,etag,false]];
const registry=(list=rows,patch={})=>createJournalPhotoRegistry({
  rows:list,scopePin:sha(JSON.stringify(list)),account,bucket,plans,...patch});
const source={
  projection:{
    visible:{org,actor,site:{id:site},plan:{id:plan},pins:[{id:reserve,plan_id:plan}]},
    service:{project:site,plan,authority:{user_id:actor,organization_id:org,role:'admin',membership_status:'active'},
      control:{enabled:true,documents_private:true,photos_private:true}},
  },
  reserve:{id:reserve,organization_id:org,chantier_id:site,plan_id:plan,archived_at:null,deleted_at:null,
    photo_uri:q.ref,photos:[{uri:q.ref}]},
  asset:{id:asset,organization_id:org,provider:'r2',bucket:'photos',object_key:key,status:'ready',deleted_at:null,
    legacy_url:'https://test.invalid/legacy.jpg'},
  link:{resource_type:'reserves',resource_id:reserve,asset_id:asset,organization_id:org,slot:'photo_uri'},
  head:{ok:true,account,bucket,key,bytes,etag,modified,format:'image/jpeg'},
};
function input(x=source){
  return {actor,projections:new Map([[plan,x.projection]]),
    reserves:{kind:'reserves',org,owner:actor,count:1,items:[[reserve,'1/2/(3,4)',x.reserve]]},
    inventory:{assets:[x.asset],links:[x.link],expected:{assets:1,links:1,photos:1}},
    heads:new Map([[key,x.head]])};
}
const grant=()=>({gen:scope.generation,plan,asset,objectKey:key,etag,size:bytes,format:'image/jpeg',modified,until:Date.now()+10000});
const closed={message:'PLAN_JOURNAL_CLOSED'};
function fixture(){
  const reg=registry(),view=reg.view(scope,input());
  const {head,manifest}=buildPlanJournalManifest(scope,[view]);
  const candidate={generation:scope.generation,revision:scope.revision,manifest,payload:view.payload};
  const calls=[],control={head};
  const pool={async query({values}){
    const challenge=values[2];calls.push(challenge);
    return {command:'SELECT',rowCount:1,rows:[{proof:{...control.head,challenge,observedAt:Date.now()}}]};
  }};
  const reader=createPlanJournalReader({minimum:head,pool});
  const read=(patch={},query=q,load=()=>({candidate,grant:{...grant(),...patch}}),generation=scope.generation)=>
    reg.verify(reader,query,load,new AbortController().signal,generation);
  return {reg,view,head,manifest,candidate,calls,control,reader,read};
}
test('checks a private photo with two independent primary observations on both sides of the object read',async()=>{
  const {calls,read,manifest,candidate}=fixture();
  const current=grant();
  const load=(input,signal)=>{
    assert.deepEqual(input,q);assert.equal(signal.aborted,false);
    return {candidate,grant:current};
  };
  assert.deepEqual(await read({},q,load),current);
  assert.deepEqual(await read({},q,load),current);
  assert.equal(new Set(calls).size,4);
  for(const raw of [asset,q.ref,key,reserve,actor])assert(!manifest.includes(raw));
});
test('a standard plan and a photo use disjoint entries in the same manifest',()=>{
  const {view}=fixture();
  const normal={query:{org,actor,site,plan,compare:false},payload:JSON.stringify(source.projection)};
  assert.equal(JSON.parse(buildPlanJournalManifest(scope,[normal,view]).manifest)[6].length,2);
  assert.throws(()=>buildPlanJournalManifest(scope,[view,view]),closed);
  assert.throws(()=>buildPlanJournalManifest(scope,[{...view,query:{...q,photos:true,plan}}]),closed);
  assert.throws(()=>buildPlanJournalManifest({...scope,generation:uid(6)},[view]),closed);
});
test('requires a current private photo index, never just a matching key',()=>{
  assert.throws(()=>registry(rows,{scopePin:'0'.repeat(64)}),closed);
  assert.throws(()=>registry([...rows,...rows]),closed);
  assert.throws(()=>registry(rows,{bucket:plans}),closed);
  for(const [index,value] of [[0,sha('other')],[1,sha('other')],[2,bytes+1],[3,'e'.repeat(32)],[4,true]]){
    const changed=structuredClone(rows);changed[0][index]=value;
    assert.throws(()=>registry(changed).view(scope,input()),closed);
  }
});
test('unassigned, ambiguous, stale or unrelated reserve, plan, slot and account cannot be certified',()=>{
  const reg=registry();
  for(const change of [
    x=>x.projection.visible.actor=uid(9),x=>x.projection.visible.pins=[],
    x=>x.projection.visible.pins.push(x.projection.visible.pins[0]),x=>x.projection.service.authority.role='observer',
    x=>x.projection.service.authority.membership_status='disabled',x=>x.projection.service.control.photos_private=false,
    x=>x.reserve.organization_id=uid(9),x=>x.reserve.plan_id=null,x=>x.reserve.archived_at='now',
    x=>x.reserve.deleted_at='now',x=>x.reserve.photo_uri='other',x=>x.link.slot='photos:2',
    x=>x.link.resource_id='other',x=>x.link.asset_id=uid(9),x=>x.link.resource_type='messages',
    x=>x.asset.deleted_at='now',x=>x.asset.provider='supabase',x=>x.asset.status='legacy',x=>x.asset.bucket='documents',
    x=>x.asset.object_key='test/../other.jpg',x=>x.head.ok=false,x=>x.head.account='c'.repeat(32),
    x=>x.head.bucket=plans,x=>x.head.key='other',x=>x.head.format='application/octet-stream',
    x=>x.head.contentEncoding='gzip',x=>x.head.bytes++,x=>x.head.etag='d'.repeat(32),
  ]){
    const x=structuredClone(source);change(x);
    assert.throws(()=>reg.view(scope,input(x)),closed);
  }
});
test('legacy URI and raw key aliases are individually bound to the exact registered slot',()=>{
  const reg=registry(),keys=new Set();
  for(const ref of [q.ref,source.asset.legacy_url,key,'/photos/'+key]){
    const x=structuredClone(source);x.reserve.photo_uri=null;x.reserve.photos[0].uri=ref;x.link.slot='photos:1';
    const item=reg.view(scope,input(x));
    keys.add(JSON.parse(item.payload).entries[0][0]);
  }
  assert.equal(keys.size,4);
  for(const ref of ['file:///private.jpg','content://item',source.asset.legacy_url+'?token=x','https://other.invalid/img.jpg']){
    const x=structuredClone(source);x.reserve.photo_uri=ref;
    assert.throws(()=>reg.view(scope,input(x)),closed);
  }
});
test('requires the current metadata, grant, report generation and target independently',async()=>{
  const {read,candidate,reader}=fixture();
  for(const patch of [{gen:uid(8)},{plan:'other'},{asset:uid(8)},{objectKey:'other'},
    {etag:'d'.repeat(32)},{modified:'Fri, 01 Jan 2021 00:00:01 GMT'},{size:bytes+1},
    {format:'image/png'},{until:Date.now()-1},{url:'not allowed'}])await assert.rejects(read(patch),closed);
  for(const patch of [{actor:uid(8)},{ref:'other'},{reserve:'other'},{site:'other'},{org:uid(8)}])
    await assert.rejects(read({},{...q,...patch}),closed);
  await assert.rejects(read({},q,undefined,uid(8)),closed);
  const other=registry(rows,{account:'b'.repeat(32)});
  await assert.rejects(other.verify(reader,q,()=>({candidate,grant:grant()}),new AbortController().signal),closed);
});
test('rejects altered candidate bytes, supersession, old approvals and disconnects',async()=>{
  const {read,candidate,control,reg,reader}=fixture();
  await assert.rejects(read({},q,()=>({candidate:{...candidate,payload:candidate.payload+' '},grant:grant()})),closed);
  await assert.rejects(read({},q,()=>{
    control.head={...control.head,revision:'1',generation:uid(7)};
    return {candidate,grant:grant()};
  }),closed);
  await assert.rejects(read(),closed);
  await assert.rejects(reg.verify(reader,q,()=>assert.fail(),AbortSignal.abort()),closed);
});
test('rejects deltas, incomplete or stale coverage and mismatched recipient lists',()=>{
  const reg=registry();
  for(const change of [x=>x.reserves.owner=uid(8),x=>x.reserves.org=uid(8),x=>x.reserves.items[0][2]=null,
    x=>x.reserves.count=0,x=>x.inventory.expected.photos=2,x=>x.inventory.links=[],
    x=>x.inventory.expected.assets=3,x=>x.heads.clear(),x=>x.projections.clear()]){
    const x=structuredClone(input());change(x);
    assert.throws(()=>reg.view(scope,x),closed);
  }
});
test('855 references per actor use nine outer entries for nine actors without omitting individual proofs',()=>{
  const reg=registry(),views=[];
  for(let i=10;i<19;i++){
    const x=structuredClone(input()),who=uid(i),proj=x.projections.get(plan);
    x.reserves.owner=x.actor=proj.service.authority.user_id=proj.visible.actor=who;
    x.reserves.items=Array.from({length:855},(_,j)=>['r'+j,'1/2/(3,4)',{...source.reserve,id:'r'+j}]);
    x.reserves.count=x.inventory.expected.photos=x.inventory.expected.links=855;
    x.inventory.links=x.reserves.items.map(([id])=>({...source.link,resource_id:id}));
    proj.visible.pins=x.reserves.items.map(([id])=>({id,plan_id:plan}));
    const view=reg.view(scope,x);
    assert.equal(JSON.parse(view.payload).entries.length,855);
    assert(Buffer.byteLength(view.payload)<120000);
    views.push(view);
  }
  assert.equal(JSON.parse(buildPlanJournalManifest(scope,views).manifest)[6].length,9);
});

import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {preparePlanPhotos,bindPhotoSeed} from './plan-photo-import-v3.mjs';

const supabaseOrigin='https://fixture.supabase.co';
function replica(){
  const x=structuredClone(input()),list=structuredClone(rows);
  x.reserves.items[0][2].plan_id=null;
  x.projections.get(plan).visible.pins=[];
  for(let i=1;i<=2;i++){
    const sourceKey='legacy/photo '+i+'.jpg',targetKey='supabase/photos/'+sourceKey;
    const url=supabaseOrigin+'/storage/v1/object/public/photos/'+sourceKey.replace(' ','%20');
    const id=uid(20+i),r='r'+i;
    const record={...source.reserve,id:r,photo_uri:url,photos:[{uri:url}]};
    x.reserves.items.push([r,'1/2/(3,4)',record]);
    x.projections.get(plan).visible.pins.push({id:r,plan_id:plan});
    x.inventory.assets.push({...source.asset,id,provider:'supabase',status:'legacy',
      object_key:sourceKey,legacy_url:url});
    for(const slot of ['photo_uri','photos','photos:1'])
      x.inventory.links.push({...source.link,slot,resource_id:r,asset_id:id});
    x.heads.set(targetKey,{...source.head,key:targetKey});
    const proof=sha(['eu1',org,id,'supabase','photos',sha(sourceKey),'legacy','','','','',''].join('\n'));
    list.push([sha(targetKey),proof,bytes,etag,false]);
  }
  x.reserves.count=3;
  x.inventory.expected={photos:3,assets:3,links:7,unassigned:1,supabase:2};
  return {x,list,reg:registry(list,{supabaseOrigin})};
}
const pilot={enabled:true,dataStore:'d1',syncLists:true,requirePhotoRegistry:true,org,site,baseline:scope.epoch};

test('checks exactly two legacy copies, preserves the R2-only default and never grants the independent photo',async()=>{
  const {x,reg}=replica(),original=structuredClone(x);
  const records=x.reserves.items.map(item=>item[2]);
  assert.throws(()=>preparePlanPhotos(pilot,records,[plan],x.inventory),/PHOTO_OBJECT/);
  const {inventory,verifiedPhotos,retained}=reg.prepare(scope,{...x,records,activePlans:[plan]});
  assert.equal(verifiedPhotos.size,3);assert.equal(retained,1);
  assert.deepEqual(x,original);
  const view=reg.view(scope,x),doc=buildPlanJournalManifest(scope,[view]);
  assert.equal(JSON.parse(view.payload).entries.length,2);
  assert.doesNotMatch(view.payload,/supabase|legacy|fixture|photo /);
  const reader=createPlanJournalReader({minimum:doc.head,pool:{async query({values}){
    return {command:'SELECT',rowCount:1,rows:[{proof:{...doc.head,challenge:values[2],observedAt:Date.now()}}]};
  }}});
  const candidate={generation:scope.generation,revision:'0',manifest:doc.manifest,payload:view.payload};
  const signal=new AbortController().signal;
  for(let i=1;i<=2;i++){
    const asset=inventory.assets[i],objectKey=asset.object_key;
    const query={...q,reserve:records[i].id,ref:records[i].photo_uri};
    const load=k=>()=>({candidate,grant:{...grant(),objectKey:k,asset:asset.id}});
    assert.equal(objectKey,'supabase/photos/legacy/photo '+i+'.jpg');
    assert.equal((await reg.verify(reader,query,load(objectKey),signal)).objectKey,objectKey);
    await assert.rejects(reg.verify(reader,query,load(x.inventory.assets[i].object_key),signal),closed);
  }
  await assert.rejects(reg.verify(reader,q,()=>({candidate,grant:grant()}),signal),closed);
});

test('rejects unknown origins, source/target swaps, unverified copies, conflicting aliases and unaccounted retention',()=>{
  const {x,list,reg}=replica();
  for(const origin of [undefined,'https://other.supabase.co','https://fixture.supabase.co.evil.invalid']){
    assert.throws(()=>registry(list,{supabaseOrigin:origin}).view(scope,x),closed);
  }
  for(const change of [
    y=>delete y.inventory.expected.unassigned,y=>delete y.inventory.expected.supabase,
    y=>y.inventory.expected.supabase=1,y=>y.inventory.assets[1].status='ready',
    y=>y.inventory.assets[1].object_key=y.inventory.assets[2].object_key,
    y=>y.inventory.assets[1].etag='e'.repeat(32),y=>y.inventory.assets[1].actual_size=1,
    y=>y.inventory.assets[1].legacy_url=y.inventory.assets[2].legacy_url,
    y=>y.inventory.links[2].slot='photos:2',y=>y.reserves.items[1][2].plan_id=null,
    y=>y.reserves.items[1][2].photo_uri=null,
    y=>y.reserves.items[1][2].photos[0].uri='supabase/photos/legacy/photo 1.jpg',
    y=>y.heads.delete('supabase/photos/legacy/photo 1.jpg'),
    y=>y.heads.get('supabase/photos/legacy/photo 1.jpg').key='legacy/photo 1.jpg',
    y=>y.heads.get('supabase/photos/legacy/photo 1.jpg').etag='b'.repeat(32),
    y=>y.heads.delete(key),
  ]){
    const y=structuredClone(x);change(y);
    assert.throws(()=>reg.view(scope,y),closed);
  }
  const changed=structuredClone(list);changed[1][1]=sha('other');
  assert.throws(()=>registry(changed,{supabaseOrigin}).view(scope,x),closed);
});

function database(t,{org,site,baseline},plans,rows){
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE bt_generations (gen TEXT PRIMARY KEY,org,site,state,valid_until,expected_plans);
    CREATE TABLE bt_plan_writers (org,site,nonce,status,d1_baseline,d1_seed);
    CREATE TABLE bt_journal_commits (org,site,nonce,sealed,revision);
    CREATE TABLE bt_sheet_commits (org,site,sealed,revision);
    CREATE TABLE bt_catalog (gen,plan,meta,selection,PRIMARY KEY(gen,plan));
    CREATE TABLE bt_journal_log (org,site,revision,kind,ref,body,PRIMARY KEY(org,site,revision,kind,ref));`);
  sql.exec(readFileSync(new URL('./plan-photo-v3.sql',import.meta.url),'utf8'));
  const insert=(s,...args)=>sql.prepare(s).run(...args);
  insert("INSERT INTO bt_generations VALUES (?,?,?,'blocked',?,1)",baseline,org,site,Date.now()+60000);
  insert("INSERT INTO bt_plan_writers VALUES (?,?,1,'released',?,1)",org,site,baseline);
  insert('INSERT INTO bt_journal_commits VALUES (?,?,1,1,0)',org,site);
  insert('INSERT INTO bt_sheet_commits VALUES (?,?,1,0)',org,site);
  for(const p of plans)insert('INSERT INTO bt_catalog VALUES (?,?,?,?)',baseline,p.id,JSON.stringify(p),JSON.stringify(p));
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

test('existing D1 seed rechecks the exact EU keys and separates the independent photo under one seal',async t=>{
  const {x,reg}=replica(),records=x.reserves.items.map(item=>item[2]);
  const {inventory,verifiedPhotos}=reg.prepare(scope,{...x,records,activePlans:[plan]});
  const plans=[{id:plan,file_type:'pdf',uri:'btmedia://'+uid(99)}];
  const {sql,db}=database(t,pilot,plans,records);
  const snapshot={reserves:records,plans};
  const seed=()=>bindPhotoSeed(pilot,snapshot,inventory,Date.now()+60000,verifiedPhotos);
  const calls=[];
  const opts={db,pilot,verifyExternalFence:async claim=>({...claim,legacyRoutesFenced:true,sourceWritesFenced:true,
    mediaWritersFenced:true,membershipsFenced:true,reviewsFenced:true,ddlFenced:true,validUntil:Date.now()+60000}),
    bucket:{async head(key){
      calls.push(key);
      const h=x.heads.get(key);
      return {ok:true,etag:h.etag,size:h.bytes,contentType:h.format,lastModified:h.modified};
    }}};
  const wrong={...opts,bucket:{head:async key=>({...await opts.bucket.head(key),lastModified:'Fri, 01 Jan 2021 00:00:01 GMT'})}};
  await assert.rejects(seed()(wrong,records),/PHOTO_HEAD/);
  assert.equal(sql.prepare('SELECT count(*) n FROM bt_photo_sets').get().n,0);
  calls.length=0;
  assert.deepEqual(await seed()(opts,records),{photos:3,assets:3});
  assert.deepEqual(calls.sort(),[...verifiedPhotos.keys()].sort());
  assert.deepEqual(sql.prepare('SELECT object_key FROM bt_photo_items ORDER BY reserve').all().map(row=>row.object_key),
    ['supabase/photos/legacy/photo 1.jpg','supabase/photos/legacy/photo 2.jpg']);
  assert.deepEqual(sql.prepare('SELECT object_key FROM bt_unassigned_photos').all().map(row=>row.object_key),[key]);
  assert.equal(sql.prepare('SELECT expected FROM bt_photo_sets WHERE sealed=1').get().expected,2);
  await assert.rejects(seed()(opts,records),/photo baseline mismatch/);
});
