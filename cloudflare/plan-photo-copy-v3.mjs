// Offline only. The operator supplies a frozen registry and source inventory,
// plus a reader for that project and a create-only R2 adapter. No D1 writes.
// On error, no replacement registry is returned. A second run verifies and
// reuses prior copies. Never delete or overwrite a source or destination.
import {createHash} from 'node:crypto';
import {id,uuid,safeKey,ref,validTag,okSize,metadata} from './plan-photo-types-v3.mjs';

const check=(ok,message='PHOTO_COPY_INPUT')=>{if(!ok)throw Error(message);};
const tag=s=>typeof s==='string'?s.replace(/^"([^"]+)"$/,'$1'):undefined;
const digest=data=>createHash('sha256').update(data).digest('hex');
const formats=new Map([['image/jpeg','jpg'],['image/png','png'],['image/webp','webp']]);
function image(bytes,type){
  const prefix=Buffer.from(bytes.subarray(0,12)).toString('hex');
  return type==='image/jpeg'?prefix.startsWith('ffd8ff'):type==='image/png'?prefix.startsWith('89504e470d0a1a0a'):
    type==='image/webp'&&/^52494646.{8}57454250$/.test(prefix);
}
function linked(row,slot,value) {
  if(row?.deleted_at!=null)return false;
  if((slot==='photo_uri'||slot==='auto')&&row.photo_uri===value)return true;
  return Array.isArray(row.photos)&&row.photos.some((p,i)=>p?.uri===value&&
    (slot==='auto'||slot==='photos'||slot==='photos:'+(i+1)));
}
function sourcePath(url,origin,key){
  const prefix=origin+'/storage/v1/object/public/photos/';
  if(!ref(url)||!url.startsWith(prefix)||!safeKey(key))return false;
  try {
    const encoded=url.slice(prefix.length).split('/');
    return encoded.length===key.split('/').length&&encoded.map(decodeURIComponent).join('/')===key;
  }catch{return false;}
}

// Verify the owner, exact slot, stable storage version, public-path reference
// and private object metadata for every legacy candidate before doing any IO.
function candidates(pilot,rows,registry,objects,origin,expected) {
  check(pilot?.enabled===true&&pilot.dataStore==='d1'&&pilot.syncLists===true&&
    uuid(pilot.org)&&id(pilot.site)&&pilot.site!=='*'&&uuid(pilot.baseline),'DISABLED');
  check(/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(origin));
  const {assets,links}=registry;
  check(Array.isArray(rows)&&Array.isArray(assets)&&Array.isArray(links)&&Array.isArray(objects)&&
    assets.length===registry.expected?.assets&&links.length===registry.expected.links&&
    Number.isSafeInteger(expected)&&expected>0&&objects.length===expected);
  const reserves=new Map(),storage=new Map(),ids=new Set(),keys=new Set(),urls=new Set();
  for(const row of rows) {
    check(id(row.id)&&!reserves.has(row.id)&&row.organization_id===pilot.org&&row.chantier_id===pilot.site);
    reserves.set(row.id,row);
  }
  for(const object of objects){
    check(uuid(object.id)&&id(object.version)&&object.bucket_id==='photos'&&safeKey(object.name)&&
      !storage.has(object.name)&&!ids.has(object.id));
    storage.set(object.name,object);
    ids.add(object.id);
  }
  const byAsset=new Map();
  for(const a of assets){
    check(uuid(a.id)&&a.organization_id===pilot.org&&!byAsset.has(a.id));
    if(a.provider==='r2')keys.add(a.object_key);
    byAsset.set(a.id,[]);
  }
  for(const link of links){
    check(link.resource_type==='reserves'&&link.organization_id===pilot.org&&
      reserves.has(link.resource_id)&&byAsset.has(link.asset_id));
    byAsset.get(link.asset_id).push(link);
  }
  const legacy=assets.filter(a=>a.provider==='supabase');
  check(legacy.length===expected);
  const copies=[];
  for(const asset of legacy){
    const object=storage.get(asset.object_key),owners=byAsset.get(asset.id);
    check(asset.bucket==='photos'&&asset.status==='legacy'&&asset.deleted_at===null&&
      sourcePath(asset.legacy_url,origin,asset.object_key)&&object&&!urls.has(asset.legacy_url),'PHOTO_COPY_SOURCE');
    check(owners.length>0&&owners.every(l=>linked(reserves.get(l.resource_id),l.slot,asset.legacy_url)),'PHOTO_COPY_LINK');
    const size=object.metadata?.size,type=object.metadata?.mimetype,etag=tag(object.metadata?.eTag);
    check(okSize(size)&&formats.has(type)&&validTag(etag)&&
      (asset.etag==null||tag(asset.etag)===etag)&&(asset.actual_size==null||Number(asset.actual_size)===size)&&
      (asset.content_type==null||asset.content_type===type),'PHOTO_COPY_METADATA');
    copies.push({asset,source:{bucket:'photos',key:object.name,id:object.id,version:object.version,etag,size,type}});
    urls.add(asset.legacy_url);
    storage.delete(asset.object_key);
  }
  check(storage.size===0);
  return {copies,keys};
}

async function verifiedImage(response,{size,type,etag,modified},signal){
  const reader=response?.body?.getReader();
  check(reader,'PHOTO_COPY_BLOB');
  const cancel=()=>{void reader.cancel().catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  try {
    const h=response.headers;
    check(response.status===200&&!response.redirected&&!h.has('content-range')&&!h.has('content-encoding')&&
      (h.get('content-length')===null||h.get('content-length')===String(size))&&
      h.get('content-type')?.split(';')[0].trim().toLowerCase()===type&&tag(h.get('etag'))===etag&&
      (!modified||h.get('last-modified')===modified),'PHOTO_COPY_HEADERS');
    const data=new Uint8Array(size);
    let at=0;
    for(;;){
      signal.throwIfAborted();
      const p=await reader.read();
      if(p.done)break;
      check(p.value.byteLength<=size-at,'PHOTO_COPY_SIZE');
      data.set(p.value,at);
      at+=p.value.byteLength;
    }
    check(!signal.aborted&&at===size&&image(data,type),'PHOTO_COPY_BLOB');
    return data;
  } finally {signal.removeEventListener('abort',cancel);cancel();}
}

export async function copyLegacyPlanPhotos({pilot,origin,expected,io,signal,mode},rows,inventory,objects){
  const verify=mode==='verify-legacy-photos';
  check((verify||mode==='copy-legacy-photos')&&['read','head','get'].every(k=>typeof io?.[k]==='function')&&
    (verify||typeof io.createOnly==='function'),'DISABLED');
  const registry=structuredClone(inventory);
  const {copies,keys}=candidates(pilot,rows,registry,objects,origin,expected);
  const org=pilot.org,receipts=[];
  for(const {asset,source} of copies){
    const timeout=AbortSignal.timeout(60000);
    const active=signal?AbortSignal.any([signal,timeout]):timeout;
    active.throwIfAborted();
    const bytes=await verifiedImage(await io.read(origin,{...source},active),source,active);
    const sha256=digest(bytes),key='photos/plan-v3/'+org+'/'+asset.id+'/'+sha256+'.'+formats.get(source.type);
    check(!keys.has(key),'PHOTO_COPY_COLLISION');
    active.throwIfAborted();
    let raw=await io.head(key,active);
    if(raw?.ok===false&&raw.status===404){
      check(!verify,'PHOTO_COPY_MISSING');
      active.throwIfAborted();
      const status=await io.createOnly(key,bytes,source.type,active);
      check([200,201,204,412].includes(status),'PHOTO_COPY_PUT');
      raw=await io.head(key,active);
    }
    const proof=metadata(raw);
    check(proof&&proof.format===source.type&&proof.bytes===source.size,'PHOTO_COPY_HEAD');
    const stored=await verifiedImage(await io.get(key,proof.etag,active),{
      size:source.size,type:source.type,etag:proof.etag,modified:proof.modified,
    },active);
    check(digest(stored)===sha256,'PHOTO_COPY_DIGEST');
    active.throwIfAborted();
    // Preserve the reserve reference, owner, asset ID and original slot set.
    // The usual fenced importer must still independently validate this copy.
    Object.assign(asset,{provider:'r2',object_key:key,etag:proof.etag,actual_size:proof.bytes,content_type:proof.format});
    receipts.push({asset:asset.id,source:source.id,version:source.version,bytes:proof.bytes,sha256});
  }
  return {registry,receipts};
}
