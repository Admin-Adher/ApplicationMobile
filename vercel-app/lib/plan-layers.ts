import {createHash,createPrivateKey,sign} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import type {SupabaseClient} from '@supabase/supabase-js';
import {preparedPart,type PreparedPlan} from '../../lib/copilot/prepared-plan';
import type {Row} from './copilot-data';

const max=2_000_000;
const layers=['image','geometry','detail'] as const;
const path='/v1/layers';
const group=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digest=(data:Buffer|string)=>createHash('sha256').update(data).digest('hex');
const endpoint=/^https:\/\/buildtrack-plan-layers-v1\.[a-z0-9-]{1,63}\.workers\.dev$/;

// A single sensitive server setting pins the signing key and destination
// together. No Worker secret, bucket key or user bearer crosses this boundary.
export function layerReader(env=process.env) {
  if(env.VERCEL_ENV!=='production'||!env.BT_PLAN_LAYER_READER)return;
  const {origin,key}=JSON.parse(env.BT_PLAN_LAYER_READER);
  if(typeof origin!=='string'||!endpoint.test(origin)||typeof key!=='string'||
      key.length>512||!/^[a-zA-Z0-9+/]+=*$/.test(key))throw Error('LAYER_CONFIG');
  const signer=createPrivateKey({key:Buffer.from(key,'base64'),type:'pkcs8',format:'der'});
  if(signer.asymmetricKeyType!=='ec'||signer.asymmetricKeyDetails?.namedCurve!=='prime256v1')
    throw Error('LAYER_CONFIG');
  return (id:string,signal:AbortSignal)=>{
    signal.throwIfAborted();
    if(!group.test(id))throw Error('LAYER_GROUP');
    const time=String(Date.now());
    const message=['buildtrack-layers-v1',origin,'POST',path,time,id].join('\n');
    const signature=sign('sha256',Buffer.from(message),{key:signer,dsaEncoding:'ieee-p1363'}).toString('base64url');
    return fetch(origin+path,{method:'POST',signal,cache:'no-store',credentials:'omit',redirect:'error',
      headers:{'X-BT-Time':time,'X-BT-Group':id,'X-BT-Sig':signature}});
  };
}

export async function unpack(response:Response,expected:number,signal:AbortSignal) {
  const reader=response.body?.getReader();
  if(!reader)throw Error('EMPTY');
  try{
    const size=response.headers.get('content-length');
    if(response.status!==200||response.redirected||response.headers.get('content-type')!=='application/octet-stream'||
        (size!==null&&size!==String(expected)))throw Error('LAYER_RESPONSE');
    const bytes=Buffer.alloc(expected);
    let at=0;
    for(;;){
      signal.throwIfAborted();
      const {value,done}=await reader.read();
      if(done)break;
      if(at+value.byteLength>expected)throw Error('LAYER_SIZE');
      bytes.set(value,at);
      at+=value.byteLength;
    }
    if(at!==expected)throw Error('LAYER_SIZE');
    return bytes;
  }finally{void reader.cancel().catch(()=>{});}
}

// The index contains only server-side bindings and checksums. A prepared
// edition can append a compressed symbol packet to the detail stream.
// Its original three prefixes must still pass every manifest check.
type Edition={base:string;binding:string;id:string;bytes:number;sha256:string};
export function fittedEdition(base:string,binding:string,env=process.env):Edition|undefined{
  const value=env.BT_PLAN_FIT_INDEX;
  if(env.VERCEL_ENV!=='production'||!value||value.length>24000||!group.test(base)||
     !/^[0-9a-f]{64}$/.test(binding))return;
  try{
    const rows:unknown=JSON.parse(value);
    if(!Array.isArray(rows)||rows.length>80)return;
    const matches=rows.filter(v=>v?.base===base&&v.binding===binding);
    if(matches.length!==1)return;
    const row=matches[0];
    if(typeof row.id==='string'&&group.test(row.id)&&row.id!==base&&
       Number.isSafeInteger(row.bytes)&&row.bytes>0&&row.bytes<=32768&&
       typeof row.sha256==='string'&&/^[a-f0-9]{64}$/.test(row.sha256))return row;
  }catch{ /* Ignore an invalid optional index. */ }
}

// Called only after both live grants agree on the actor, organization, site,
// revision and exact media candidate. The database supplies a manifest, not
// the image or geometry. Corrections, pins and roles stay out of KV.
export async function readPlanLayers(client:SupabaseClient,stored:Row,asset:Row,site:string,planId:string,
    canonical:boolean,signal:AbortSignal,load:NonNullable<ReturnType<typeof layerReader>>,withSymbols=false):Promise<PreparedPlan|undefined>{
  const {manifest:m,etag}=stored;
  if(signal.aborted||stored.version!==2||stored.assetId!==asset.asset_id||!asset.asset_id||
      typeof etag!=='string'||!etag||asset.provider!=='r2'||!asset.organization_id||!asset.object_key||
      asset.resource_type!=='site_plans'||asset.resource_id!==planId||!['ready','legacy'].includes(asset.status)||
      m?.store!=='kv'||m.version!==2||typeof m.id!=='string'||!group.test(m.id)||
      m.binding!==digest(JSON.stringify([2,asset.organization_id,site,planId,asset.asset_id,etag,1]))||
      !layers.every(k=>Number.isSafeInteger(m[k]?.bytes)&&m[k].bytes>0&&m[k].bytes<=max&&
        typeof m[k].sha256==='string'&&/^[a-f0-9]{64}$/.test(m[k].sha256)))return;
  const length=m.image.bytes+m.geometry.bytes+m.detail.bytes;
  if(m.image.bytes>1_050_000||length>max)return;
  const live=AbortSignal.any([signal,AbortSignal.timeout(2200)]);
  const controller=new AbortController();
  const active=AbortSignal.any([live,controller.signal]);
  try{
    // Verify mutable legacy objects in parallel. No layer can leave this
    // process until the original's current ETag is confirmed.
    const current=async()=>{
      if(canonical&&asset.status==='ready')return true;
      const {headR2Object}=await import('./r2');
      active.throwIfAborted();
      const head=await headR2Object(asset.object_key,active);
      if(!head.ok||!head.etag)return false;
      if(head.etag===etag)return true;
      const job=client.rpc('server_requeue_plan_preparation',{
        p_site:site,p_plan:planId,p_asset:asset.asset_id,p_old_etag:etag,
      });
      await (job.abortSignal?.(active)??job);
      return false;
    };
    const read=async()=>{
      const edition=withSymbols?fittedEdition(m.id,m.binding):undefined;
      if(edition&&length+edition.bytes<=max){
        try{
          const scope=AbortSignal.any([active,AbortSignal.timeout(1400)]);
          const bytes=await unpack(await load(edition.id,scope),length+edition.bytes,scope);
          const packet=bytes.subarray(length);
          if(digest(packet)===edition.sha256){
            const symbols:unknown=JSON.parse(gunzipSync(packet,{maxOutputLength:65536}).toString('utf8'));
            return {bytes,symbols};
          }
        }catch{active.throwIfAborted();}
      }
      active.throwIfAborted();
      return {bytes:await unpack(await load(m.id,active),length,active),symbols:undefined};
    };
    const [valid,{bytes,symbols}]=await Promise.all([current(),read()]);
    if(!valid||active.aborted)return;
    let at=0;
    const [image,geometry,detail]=layers.map(k=>{
      const part=bytes.subarray(at,at+m[k].bytes);
      if(digest(part)!==m[k].sha256)throw Error('LAYER_INTEGRITY');
      at+=m[k].bytes;
      return part;
    });
    const parse=(b:Buffer)=>JSON.parse(gunzipSync(b,{maxOutputLength:max}).toString('utf8'));
    const {pageCount,width,height,features,partial}=parse(geometry);
    const {pages,...extra}=parse(detail);
    delete extra.serviceSymbols;
    if(symbols)extra.serviceSymbols=symbols;
    const entry={version:1 as const,assetId:String(asset.asset_id),planId,page:1 as const};
    const raw={images:['data:image/jpeg;base64,'+image.toString('base64')],pages,pageCount,
      analysis:{...extra,width,height,features,partial}};
    const part=preparedPart({...entry,part:raw},planId,entry.assetId,1);
    if(part&&!active.aborted)return {...entry,part};
  }finally{controller.abort();}
}
