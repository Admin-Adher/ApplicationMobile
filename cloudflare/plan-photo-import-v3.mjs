// Operator tool only. Use one fenced export of the complete reserve inventory,
// tenant_media_objects and direct tenant_media_links. Never accept these inputs
// from a public handler. Use a trusted adapter to headR2Object.
import {isDeepStrictEqual as same} from 'node:util';
import {Buffer} from 'node:buffer';
import {id,uuid,ref,safeKey,metadata} from './plan-photo-types-v3.mjs';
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
function refs(row) {
  const values=new Map();
  function add(value,slot) {
    if(value==null||value==='')return;
    check(ref(value)&&!(/^[a-z][a-z0-9+.-]*:/i.test(value)&&!/^https:\/\/|^btmedia:\/\//.test(value)),'PHOTO_REFERENCE');
    const slots=values.get(value)??new Set(['auto']);
    if(slot!=='photo_uri')slots.add('photos');
    slots.add(slot);
    values.set(value,slots);
  }
  add(row.photo_uri,'photo_uri');
  const photos=row.photos??[];
  check(Array.isArray(photos));
  photos.forEach((photo,i)=>{
    check(photo&&typeof photo==='object'&&ref(photo.uri),'PHOTO_REFERENCE');
    add(photo.uri,'photos:'+(i+1));
  });
  return values;
}

export function preparePlanPhotos(pilot,rows,activePlans,{assets,links,expected}) {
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
  for(const r of rows) {
    if(r.deleted_at!=null||r.archived_at!=null||!eligible.has(r.plan_id))continue;
    for(const [value,slots] of refs(r)) {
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
  check(out.length===expected.photos,'PHOTO_COUNT');
  return out;
}

export async function seedPlanPhotos({db,pilot,bucket},rows,inventory) {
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
    check(head&&(a.etag==null||etag(a.etag)===head.etag)&&
      (a.actual_size==null||Number(a.actual_size)===head.bytes)&&
      (!a.content_type||a.content_type.toLowerCase()===head.format),'PHOTO_HEAD');
    pinned.set(a.id,head);
  }));
  const statement=(sql,...args)=>session.prepare(sql).bind(...args);
  const batch=[statement('INSERT INTO bt_photo_sets(baseline,org,site,expected) VALUES(?,?,?,?)',baseline,org,site,photos.length)];
  let chunk=[],bytes=2;
  function flush() {
    if(!chunk.length)return;
    batch.push(statement(`INSERT INTO bt_photo_items
      SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),
        json_extract(value,'$[3]'),json_extract(value,'$[4]'),json_extract(value,'$[5]'),
        json_extract(value,'$[6]'),json_extract(value,'$[7]'),json_extract(value,'$[8]')
      FROM json_each(?)`,baseline,'['+chunk.join(',')+']'));
    chunk=[];bytes=2;
  }
  for(const p of photos){
    const h=pinned.get(p.asset.id);
    const encoded=JSON.stringify([p.reserve,p.plan,p.ref,p.asset.id,p.asset.object_key,h.etag,h.modified,h.bytes,h.format]);
    const size=Buffer.byteLength(encoded)+1;
    if(bytes+size>98304)flush();
    check(size<98302);
    chunk.push(encoded);bytes+=size;
  }
  flush();
  batch.push(statement('UPDATE bt_photo_sets SET sealed=1 WHERE baseline=? AND org=? AND site=?',baseline,org,site));
  const result=await session.batch(batch);
  check(result.length===batch.length&&result.every(x=>x.success)&&result.at(-1).meta?.changes===1,'PHOTO_UNKNOWN');
  return {photos:photos.length,assets:pinned.size};
}
