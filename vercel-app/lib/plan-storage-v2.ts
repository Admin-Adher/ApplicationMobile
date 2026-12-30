import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { SupabaseClient } from '@supabase/supabase-js';
import { preparedPart, type PreparedPlan, type PreparedPart } from '../../lib/copilot/prepared-plan';
import type { Row } from './copilot-data';
import { deleteR2Object, headR2Object, isR2Configured, presignR2Read, presignR2Upload } from './r2';
import { readPrepared } from './prepared-response';
import { planKVEnabled, putPlanKV, readPlanKV, readPackedPlanKV, deletePlanKV } from './plan-worker-v2';

export function planStorageV2Enabled() {
  return process.env.PLAN_READER_V2 === '1' ||
    (process.env.VERCEL_ENV === 'preview' && process.env.VERCEL_GIT_COMMIT_REF === 'perf/mobile-drawing-refresh-pressure');
}

// These are server-generated groups, never user-supplied storage paths.
// A fresh upload lease owns exactly three write-once objects.
const names = { image:'image.jpg', geometry:'geometry.json.gz', detail:'detail.json.gz' } as const;
type Layer = keyof typeof names;
const layers = Object.keys(names) as Layer[];
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const jpeg = 'data:image/jpeg;base64,';
const max = 2_000_000;
const digest = (data:Buffer|string) => createHash('sha256').update(data).digest('hex');
const binding = (org:string, site:string, plan:string, asset:string, etag:string) =>
  digest(JSON.stringify([2,org,site,plan,asset,etag,1]));
function key(group:string, layer:Layer) {
  if (typeof group !== 'string' || !uuid.test(group)) throw Error('GROUP');
  return 'private/plan-v2/'+group+'/'+names[layer];
}
type Fingerprint = { bytes:number; sha256:string };
type Manifest = { store:'kv'|'r2'; version:2; id:string; binding:string } & Record<Layer, Fingerprint>;
const fingerprint = (data:Buffer):Fingerprint => ({bytes:data.length,sha256:digest(data)});
function matches(value:Row|undefined, expected:string):value is Manifest {
  return !!value && (value.store==='r2' || value.store==='kv') && value.version===2 && typeof value.id==='string' && uuid.test(value.id) &&
    value.binding===expected && layers.every(layer=>{
      const meta=value[layer];
      return meta && Number.isSafeInteger(meta.bytes) && meta.bytes>0 &&
        meta.bytes<=(layer==='image'?1_050_000:max) &&
        typeof meta.sha256==='string' && /^[a-f0-9]{64}$/.test(meta.sha256);
    });
}

// Never serialize the job, reviews, signed URLs or other response properties.
// The only input here is the server-rendered, validated v1 base page.
function split(part:PreparedPart) {
  const {width,height,features,partial,lines,ink,connections,codedOutlines,slab,openBays,
    underlay,texture,interiors,zones}=part.analysis;
  const image=Buffer.from(part.images[0].slice(jpeg.length),'base64');
  if (jpeg+image.toString('base64')!==part.images[0]) throw Error('JPEG');
  const pack=(data:unknown)=>{
    const text=JSON.stringify(data, (field,value)=>{
      if (['owner','token','planPins','reviews','revisions','pins','permissions','memory','examples',
        'references','signedUrl','reference','pin','learned','confirmed','teach'].includes(field) && value)
        throw Error('DYNAMIC');
      return value;
    });
    if (Buffer.byteLength(text)>max) throw Error('SIZE');
    return gzipSync(text,{level:3});
  };
  const geometry=pack({pageCount:part.pageCount,width,height,features,partial});
  const pages=part.pages.map(({page,text})=>({page,text}));
  const detail=pack({pages,lines,ink,connections,codedOutlines,slab,openBays,underlay,texture,interiors,zones});
  if (image.length+geometry.length+detail.length>max) throw Error('SIZE');
  return {image,geometry,detail};
}

export type ReadPart = (key:string,signal:AbortSignal)=>Promise<Response>;
const readPrivate:ReadPart = async (path,signal)=>{
  const {url}=await presignR2Read(path,60);
  return fetch(url,{signal,cache:'no-store',redirect:'error'});
};
async function bytes(response:Response, length:number, signal:AbortSignal) {
  const reader=response.body?.getReader();
  if (!reader) throw Error('EMPTY');
  try {
    if (response.status!==200 || Number(response.headers.get('content-length'))>length) throw Error('GET');
    const data=Buffer.alloc(length);
    let at=0;
    for (;;) {
      signal.throwIfAborted();
      const {done,value}=await reader.read();
      if (done) break;
      if (at+value.byteLength>data.length) throw Error('SIZE');
      data.set(value,at);
      at+=value.byteLength;
    }
    if (at!==length) throw Error('INTEGRITY');
    return data;
  } finally { await reader.cancel().catch(()=>{}); }
}

function checked(data:Buffer,expected:Fingerprint) {
  if (data.length!==expected.bytes || digest(data)!==expected.sha256) throw Error('INTEGRITY');
  return data;
}

async function packedLayers(manifest:Manifest,signal:AbortSignal,comparison:boolean,load:ReadPart) {
  const endImage=manifest.image.bytes;
  const endGeometry=endImage+manifest.geometry.bytes;
  const size=endGeometry+manifest.detail.bytes;
  if (size>max) throw Error('SIZE');
  const response=await load('private/plan-v2/'+manifest.id+'/packed-v1.bin',signal);
  const data=await bytes(response,size,signal);
  const image=checked(data.subarray(0,endImage),manifest.image);
  const geometry=checked(data.subarray(endImage,endGeometry),manifest.geometry);
  // A comparison still authenticates the whole object, but skips detail decompression.
  const detail=checked(data.subarray(endGeometry),manifest.detail);
  return [image,geometry,comparison?undefined:detail] as const;
}

// The caller must complete all normal visibility, policy, source and link
// checks first. Delegated reads pass no SQL client and must reject a miss.
export async function readPreparedV2(client:SupabaseClient|null, stored:Row|undefined, asset:Row,
    projectId:string, planId:string, canonical:boolean, comparison:boolean,
    signal?:AbortSignal, read:ReadPart=readPrivate):Promise<PreparedPlan|undefined> {
  if (!planStorageV2Enabled() || signal?.aborted || !stored || stored.version!==2 ||
      !stored.etag || typeof stored.etag!=='string' || stored.assetId!==asset.asset_id ||
      !asset.asset_id || !asset.organization_id || !asset.object_key || asset.resource_type!=='site_plans' ||
      asset.resource_id!==planId || !['ready','legacy'].includes(asset.status)) return;
  const manifest=stored.manifest;
  if (!matches(manifest,binding(asset.organization_id,projectId,planId,asset.asset_id,stored.etag))) return;
  // Never set the shared transport's global freeze switch for a D1 pilot.
  // A partial pilot configuration must not send its reads to the split store.
  const isolated=client===null && (process.env.PLAN_READER_V3_KV_LAYOUT!==undefined ||
    process.env.BUILDTRACK_PLAN_PACKED_SECRET!==undefined);
  if (isolated && (process.env.PLAN_KV_LAYOUT!==undefined || process.env.PLAN_READER_V3_KV_LAYOUT!=='packed-v1' ||
      manifest.store!=='kv' || process.env.PLAN_READER_V3_MODE!=='active' ||
      !projectId || projectId==='*' || projectId!==process.env.PLAN_READER_V3_SITE ||
      asset.organization_id!==process.env.PLAN_READER_V3_ORG)) return;
  const layout=isolated?'packed-v1':manifest.store==='kv'?process.env.PLAN_KV_LAYOUT:undefined;
  if (manifest.store==='kv' && (!planKVEnabled() || (layout!==undefined && layout!=='packed-v1'))) return;
  const load=manifest.store==='kv'?readPlanKV:read;
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  const timer=setTimeout(cancel,2000);
  signal?.addEventListener('abort',cancel,{once:true});
  try {
    if (!canonical || asset.status==='legacy') {
      if (asset.provider!=='r2') return;
      const current=await headR2Object(asset.object_key,controller.signal);
      if (!current.ok || !current.etag) return;
      if (current.etag!==stored.etag) {
        if (!client || layout==='packed-v1') return;
        await client.rpc('server_requeue_plan_preparation',{
          p_site:projectId,p_plan:planId,p_asset:asset.asset_id,p_old_etag:stored.etag,
        });
        return;
      }
    }
    controller.signal.throwIfAborted();
    const get=async (layer:Layer)=>checked(await bytes(await load(key(manifest.id,layer),controller.signal),
      manifest[layer].bytes,controller.signal),manifest[layer]);
    const [image,geometry,detail]=layout==='packed-v1'
      ?await packedLayers(manifest,controller.signal,comparison,isolated?readPackedPlanKV:readPlanKV)
      :await Promise.all([get('image'),get('geometry'),comparison?undefined:get('detail')]);
    controller.signal.throwIfAborted();
    const unpack=(data:Buffer)=>JSON.parse(gunzipSync(data,{maxOutputLength:max}).toString('utf8'));
    const {pageCount,width,height,features,partial}=unpack(geometry);
    const {pages,...extra}=detail ? unpack(detail) : {pages:[],lines:[]};
    const entry={version:1 as const,assetId:String(asset.asset_id),planId,page:1 as const};
    const raw={images:[jpeg+image.toString('base64')],pages,pageCount,
      analysis:{...extra,width,height,features,partial}};
    const part=preparedPart({...entry,part:raw},planId,entry.assetId,1);
    if (part) return {...entry,part};
  } catch { /* Corrupt, stale, unavailable and aborted reads return no page. */ }
  finally { clearTimeout(timer); signal?.removeEventListener('abort',cancel); cancel(); }
}

// One ticket, one existing private job. Never render a PDF, trust a client
// path, or feed a live /file response to this converter.
export async function runPlanTransport(client:SupabaseClient,ticket:string):Promise<number> {
  // The ticket reveals its backend only after taking a lease. Freeze this
  // shared conversion and deletion queue before consuming any opaque ticket.
  if (!planStorageV2Enabled() || process.env.PLAN_KV_LAYOUT!==undefined) return 403;
  const {data:job,error}=await client.rpc('server_claim_plan_transport',{p_ticket:ticket});
  if (error) return 503;
  if (!job?.lease || typeof job.lease!=='string' || !uuid.test(job.lease)) return 403;
  const {store}=job;
  if (store==='kv' ? !planKVEnabled() : store!=='r2' || !isR2Configured()) return 503;
  try {
    if (job.remove) {
      const signal=AbortSignal.timeout(15_000);
      await Promise.all(layers.map(async layer=>{
        const path=key(job.remove,layer);
        if (store==='kv') return deletePlanKV(path,signal);
        if (!(await deleteR2Object(path)).ok) throw Error('DELETE');
      }));
      const done=await client.rpc('server_finish_plan_transport',{p_lease:job.lease,p_manifest:null});
      return !done.error && done.data===true ? 204 : 503;
    }
    const {org,site,plan,asset,etag,source}=job;
    if (!org || !site || !plan || !asset || !etag || !source?.key || !['ready','legacy'].includes(job.status))
      return 503;
    const base=await readPrepared(client,{version:1,assetId:asset,etag,payload:job.payload},
      {asset_id:asset,provider:source.provider,object_key:source.key,status:job.status},
      site,plan,source.ref==='btmedia://'+asset);
    if (!base) return 503;
    const data=split(base.part);
    const manifest:Manifest={store,version:2,id:job.lease,binding:binding(org,site,plan,asset,etag),
      image:fingerprint(data.image),geometry:fingerprint(data.geometry),detail:fingerprint(data.detail)};
    const signal=AbortSignal.timeout(15_000);
    await Promise.all(layers.map(async layer=>{
      if (store==='kv') return putPlanKV(key(job.lease,layer),new Uint8Array(data[layer]),signal);
      const type=layer==='image'?'image/jpeg':'application/gzip';
      const {uploadUrl}=await presignR2Upload(key(job.lease,layer),type);
      const response=await fetch(uploadUrl,{method:'PUT',body:new Uint8Array(data[layer]),signal,
        headers:{'Content-Type':type},cache:'no-store',redirect:'error'});
      if (!response.ok) throw Error('PUT');
    }));
    const done=await client.rpc('server_finish_plan_transport',{p_lease:job.lease,p_manifest:manifest});
    return !done.error && done.data===true ? 204 : 503;
  } catch { return 503; } // The SQL queue owns retries and partial-upload cleanup.
}
