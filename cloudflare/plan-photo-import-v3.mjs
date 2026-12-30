// Operator tool only. Use one fenced export of the complete reserve inventory,
// tenant_media_objects and direct tenant_media_links. Never accept these inputs
// from a public handler. Use a trusted adapter to headR2Object.
import {isDeepStrictEqual as same} from 'node:util';
import {Buffer} from 'node:buffer';
import {randomBytes} from 'node:crypto';
import {id,uuid,ref,safeKey,metadata,localFile} from './plan-photo-types-v3.mjs';
const check=(ok,code='PHOTO_INVENTORY')=>{if(!ok)throw Error(code);};
const required=(pilot)=>pilot?.enabled===true&&pilot.dataStore==='d1'&&pilot.syncLists===true&&
  uuid(pilot.org)&&id(pilot.site)&&uuid(pilot.baseline);
const linkSlot=slot=>['auto','photo_uri','photos'].includes(slot)||/^photos:[1-9]\d*$/.test(slot);
const etag=s=>typeof s==='string'?s.replace(/^"([^"]+)"$/,'$1'):undefined;
function matches(value,asset) {
  if(!ref(value))return false;
  if(value.startsWith('btmedia://'))return value==='btmedia://'+asset.id;
  if(value.startsWith('https://'))return value===asset.legacy_url;
  return !value.includes('://')&&value.replace(/^\/?photos\//,'')===asset.object_key;
}
function refs(row,diagnose=false) {
  const values=new Map();
  function add(value,slot) {
    if(value==null||value==='')return;
    if(localFile(value))check(diagnose&&value.length<=4096&&value.trim()===value&&
      !/[\\\x00-\x1f\x7f\ud800-\udfff]/u.test(value),'PHOTO_REFERENCE');
    else check(ref(value)&&!(/^[a-z][a-z0-9+.-]*:/i.test(value)&&
      !/^https:\/\/|^btmedia:\/\//.test(value)),'PHOTO_REFERENCE');
    const slots=values.get(value)??new Set(['auto']);
    if(slot!=='photo_uri')slots.add('photos');
    slots.add(slot);
    values.set(value,slots);
  }
  add(row.photo_uri,'photo_uri');
  const photos=row.photos??[];
  check(Array.isArray(photos));
  photos.forEach((photo,i)=>{
    check(photo&&typeof photo==='object'&&typeof photo.uri==='string'&&photo.uri,'PHOTO_REFERENCE');
    add(photo.uri,'photos:'+(i+1));
  });
  return values;
}

function activeRefs(row,active,diagnose=false) {
  if(row.deleted_at!=null||row.archived_at!=null){
    // The operator blocks handoff on device paths anywhere in the export.
    // Enforce the same condition on direct seeds and later publications.
    if(!diagnose)check(!localFile(row.photo_uri)&&
      !(Array.isArray(row.photos)&&row.photos.some(p=>localFile(p?.uri))),'PHOTO_REFERENCE');
    return new Map();
  }
  const values=refs(row,diagnose);
  // Only an explicit null denotes an independent reserve. A missing field
  // or an unknown drawing with active photos must never silently drop them.
  check(!values.size||row.plan_id===null||active.has(row.plan_id),'PHOTO_PLAN');
  return values;
}

function inspectLinks(pilot,rows,activePlans,{assets,links,expected},diagnose) {
  check(required(pilot)&&Array.isArray(rows)&&Array.isArray(activePlans)&&activePlans.length>0&&
    activePlans.every(id)&&new Set(activePlans).size===activePlans.length);
  check(Array.isArray(assets)&&assets.length===expected?.assets&&Array.isArray(links)&&links.length===expected.links);
  const registry=new Map(),reserves=new Map(),byOwner=new Map(),keys=new Map();
  for(const a of assets){
    check(uuid(a.id)&&a.organization_id===pilot.org&&!registry.has(a.id));
    if(a.provider==='r2'&&a.bucket==='photos'&&a.deleted_at===null&&['ready','legacy'].includes(a.status)){
      check(safeKey(a.object_key)&&!keys.has(a.object_key),'PHOTO_AMBIGUOUS');
      keys.set(a.object_key,a.id);
    }
    registry.set(a.id,a);
  }
  for(const row of rows) {
    check(id(row.id)&&!reserves.has(row.id)&&row.organization_id===pilot.org&&row.chantier_id===pilot.site);
    reserves.set(row.id,row);
  }
  for(const l of links) {
    check(l.organization_id===pilot.org&&l.resource_type==='reserves'&&reserves.has(l.resource_id)&&
      registry.has(l.asset_id)&&id(l.slot)&&linkSlot(l.slot));
    const list=byOwner.get(l.resource_id)??[];
    list.push(l);byOwner.set(l.resource_id,list);
  }
  const eligible=new Set(activePlans),out=[];
  let pending=0,pendingUnassigned=0;
  for(const r of rows) {
    for(const [value,slots] of activeRefs(r,eligible,diagnose)) {
      if(diagnose&&localFile(value)){
        pending++;
        if(r.plan_id===null)pendingUnassigned++;
        continue;
      }
      const found=new Map();
      for(const l of byOwner.get(r.id)??[]) {
        const a=registry.get(l.asset_id);
        if(slots.has(l.slot)&&matches(value,a))found.set(a.id,a);
      }
      check(found.size===1,'PHOTO_LINK');
      const [asset]=found.values();
      check(asset.provider==='r2'&&asset.bucket==='photos'&&asset.deleted_at===null&&
        ['ready','legacy'].includes(asset.status)&&keys.get(asset.object_key)===asset.id,'PHOTO_OBJECT');
      out.push({reserve:r.id,plan:r.plan_id,ref:value,asset});
    }
  }
  check(out.length+pending===expected.photos,'PHOTO_COUNT');
  return {out,pending,pendingUnassigned};
}

// Diagnostic counts never supply a subset to the importer. Missing local
// references still count towards the expected number of active links.
export function auditPlanPhotos(pilot,rows,activePlans,inventory,recovered) {
  const {out,pending,pendingUnassigned}=inspectLinks(pilot,rows,activePlans,inventory,true);
  const linked=new Set(out.map(p=>p.asset.id));
  const retained=out.filter(p=>p.plan===null);
  check(recovered.every(asset=>linked.has(asset)),'PHOTO_COPY_LINK');
  return {eligiblePairs:out.length,eligibleAssets:linked.size,pendingFiles:pending,
    unassignedPairs:retained.length,unassignedAssets:new Set(retained.map(p=>p.asset.id)).size,pendingUnassigned};
}

export function preparePlanPhotos(pilot,rows,activePlans,inventory) {
  return inspectLinks(pilot,rows,activePlans,inventory,false).out;
}

// Private operator handoff. Keep the recovered registry in memory only.
// The narrow operator projection must match the complete, independent
// revision-zero export. Neither the projection nor filtered rows may seed D1.
export function bindPhotoSeed(pilot,snapshot,registry,expiry,verifiedPhotos) {
  const {org,site,baseline}=pilot;
  const {reserves,plans}=structuredClone(snapshot);
  const inventory=structuredClone(registry);
  const live=()=>check(Number.isSafeInteger(expiry)&&Date.now()<expiry&&Date.now()>=expiry-3600000,'PHOTO_EXPIRED');
  live();
  check(required(pilot)&&pilot.requirePhotoRegistry===true,'DISABLED');
  // The legacy registry may have no tag, size or content type of its own.
  // Keep the operator's observed metadata private and bound to this run.
  const proofs=structuredClone(verifiedPhotos);
  check(proofs instanceof Map,'PHOTO_HEAD');
  for(const {asset} of preparePlanPhotos(pilot,reserves,plans.map(p=>p.id),inventory))
    check(proofs.get(asset.object_key),'PHOTO_HEAD');
  let consumed=false;
  return async ({db,pilot:target,bucket,verifyExternalFence},fullRows)=>{
    live();
    const scope=structuredClone(target),rows=structuredClone(fullRows);
    check(!consumed&&required(scope)&&scope.requirePhotoRegistry===true&&scope.org===org&&scope.site===site&&
      scope.baseline===baseline&&typeof verifyExternalFence==='function','PHOTO_SCOPE');
    const source=new Map(reserves.map(row=>[row.id,row]));
    check(Array.isArray(rows)&&rows.length===source.size,'PHOTO_ROWS');
    for(const row of rows){
      const projection=source.get(row.id);
      check(projection&&Object.keys(projection).every(k=>Object.hasOwn(row,k)&&same(projection[k],row[k])),'PHOTO_ROWS');
      source.delete(row.id);
    }
    consumed=true;
    async function fence(){
      live();
      const claim=Object.freeze({org,site,baseline,operation:'publish',nonce:randomBytes(16).toString('hex')});
      const proof=await verifyExternalFence(claim);
      check(proof&&Object.keys(claim).every(k=>claim[k]===proof[k])&&
        ['legacyRoutesFenced','sourceWritesFenced','mediaWritersFenced','membershipsFenced','reviewsFenced','ddlFenced']
          .every(k=>proof[k]===true)&&Number.isSafeInteger(proof.validUntil)&&proof.validUntil>Date.now(),'PHOTO_FENCE');
      live();
      return proof.validUntil;
    }
    const until=await fence();
    const catalog=await db.withSession('first-primary').prepare(`SELECT c.plan,c.meta,c.selection FROM bt_catalog c
      JOIN bt_generations g ON g.gen=c.gen WHERE c.gen=? AND g.org=? AND g.site=?
      AND g.state='blocked' AND g.valid_until>? AND g.expected_plans=?`)
      .bind(baseline,org,site,Date.now(),plans.length).all();
    const active=new Map(plans.map(p=>[p.id,p]));
    check(catalog.success&&catalog.results?.length===active.size,'PHOTO_PLANS');
    for(const entry of catalog.results){
      const plan=active.get(entry.plan),meta=JSON.parse(entry.meta),selection=JSON.parse(entry.selection);
      check(plan&&plan.id===meta.id&&plan.id===selection.id&&plan.file_type===meta.file_type&&
        plan.uri===selection.uri,'PHOTO_PLANS');
      active.delete(entry.plan);
    }
    return seedPlanPhotos({db,pilot:scope,bucket,proofs,beforePhotoSeal:async()=>{
      await fence();
      check(until>Date.now(),'PHOTO_FENCE');
    }},rows,inventory);
  };
}

// The original set is immutable. A later reserve deletion may remove
// access to one of its entries, but no new visible reference may be absent.
export async function assertPublishedPhotoCoverage(session,{org,site,baseline},rows,activePlans) {
  const set=await session.prepare('SELECT expected FROM bt_photo_sets WHERE baseline=? AND org=? AND site=? AND sealed=1')
    .bind(baseline,org,site).first();
  check(set&&Number.isSafeInteger(set.expected)&&set.expected>=0,'PHOTO_UNSEALED');
  const data=await session.prepare('SELECT reserve,plan,ref FROM bt_photo_items WHERE baseline=?').bind(baseline).all();
  check(data.success&&data.results?.length===set.expected,'PHOTO_COUNT');
  const key=(reserve,plan,value)=>JSON.stringify([reserve,plan,value]);
  // The pilot cannot edit photo references. A plan photo can stop being
  // visible only when the same reserve was explicitly archived or deleted.
  const inactive=new Set(rows.filter(r=>r.deleted_at!=null||r.archived_at!=null)
    .map(r=>JSON.stringify([r.id,r.plan_id])));
  const entries=new Set(data.results.filter(r=>!inactive.has(JSON.stringify([r.reserve,r.plan])))
    .map(r=>key(r.reserve,r.plan,r.ref)));
  // Independent reserves have no write path. Require exact agreement in
  // both directions, including after a rebuild of a previously sealed set.
  const retained=await session.prepare('SELECT reserve,ref FROM bt_unassigned_photos WHERE baseline=?')
    .bind(baseline).all();
  check(retained.success&&Array.isArray(retained.results),'PHOTO_COUNT');
  const remaining=new Set(retained.results.map(r=>key(r.reserve,null,r.ref)));
  check(remaining.size===retained.results.length,'PHOTO_COUNT');
  const active=new Set(activePlans);
  for(const row of rows){
    for(const value of activeRefs(row,active).keys()){
      const link=key(row.id,row.plan_id,value);
      check(row.plan_id===null?remaining.delete(link):entries.delete(link),'PHOTO_LINK');
    }
  }
  check(!entries.size&&!remaining.size,'PHOTO_COUNT');
}

export async function seedPlanPhotos({db,pilot,bucket,beforePhotoSeal,proofs},rows,inventory) {
  const scope=structuredClone(pilot),allRows=structuredClone(rows),data=structuredClone(inventory);
  check(required(scope)&&typeof db?.withSession==='function'&&typeof bucket?.head==='function','DISABLED');
  const {org,site,baseline}=scope;
  const session=db.withSession('first-primary');
  const get=async (sql,...args)=>{
    const r=await session.prepare(sql).bind(...args).all();
    check(r.success&&Array.isArray(r.results));
    return r.results;
  };
  const manifest=await get('SELECT plan FROM bt_catalog WHERE gen=?',baseline);
  const initial=await get("SELECT ref,body FROM bt_journal_log WHERE org=? AND site=? AND kind='reserves' AND revision=0",org,site);
  const old=new Map(initial.map(r=>[r.ref,JSON.parse(r.body)]));
  check(old.size===allRows.length&&allRows.every(r=>same(old.get(r.id),r)),'PHOTO_ROWS');
  const photos=preparePlanPhotos(scope,allRows,manifest.map(x=>x.plan),data);
  const pinned=new Map();
  const assets=[...new Map(photos.map(p=>[p.asset.id,p.asset])).values()];
  for(let i=0;i<assets.length;i+=4)await Promise.all(assets.slice(i,i+4).map(async a=>{
    const head=metadata(await bucket.head(a.object_key));
    check(head&&(proofs===undefined||same(head,proofs.get(a.object_key)))&&
      (a.etag==null||etag(a.etag)===head.etag)&&
      (a.actual_size==null||Number(a.actual_size)===head.bytes)&&
      (!a.content_type||a.content_type.toLowerCase()===head.format),'PHOTO_HEAD');
    pinned.set(a.id,head);
  }));
  const statement=(sql,...args)=>session.prepare(sql).bind(...args);
  const planned=photos.filter(p=>p.plan!==null),unassigned=photos.filter(p=>p.plan===null);
  const batch=[statement('INSERT INTO bt_photo_sets(baseline,org,site,expected) VALUES(?,?,?,?)',baseline,org,site,planned.length)];
  function append(items,insert) {
    let chunk=[],bytes=2;
    function flush() {
      if(!chunk.length)return;
      batch.push(statement(insert+`json_extract(value,'$[2]'),json_extract(value,'$[3]'),
        json_extract(value,'$[4]'),json_extract(value,'$[5]'),json_extract(value,'$[6]'),
        json_extract(value,'$[7]'),json_extract(value,'$[8]') FROM json_each(?)`,
        baseline,'['+chunk.join(',')+']'));
      chunk=[];bytes=2;
    }
    for(const p of items){
      const h=pinned.get(p.asset.id);
      const encoded=JSON.stringify([p.reserve,p.plan,p.ref,p.asset.id,p.asset.object_key,h.etag,h.modified,h.bytes,h.format]);
      const size=Buffer.byteLength(encoded)+1;
      if(bytes+size>98304)flush();
      check(size<98302);
      chunk.push(encoded);bytes+=size;
    }
    flush();
  }
  append(planned,"INSERT INTO bt_photo_items SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),");
  append(unassigned,"INSERT INTO bt_unassigned_photos SELECT ?,json_extract(value,'$[0]'),");
  batch.push(statement('UPDATE bt_photo_sets SET sealed=1 WHERE baseline=? AND org=? AND site=?',baseline,org,site));
  if(beforePhotoSeal)await beforePhotoSeal();
  const result=await session.batch(batch);
  check(result.length===batch.length&&result.every(x=>x.success)&&result.at(-1).meta?.changes===1,'PHOTO_UNKNOWN');
  return {photos:photos.length,assets:pinned.size};
}
