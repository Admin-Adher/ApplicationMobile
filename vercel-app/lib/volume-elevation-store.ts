import {createHash} from 'node:crypto';
import {parseElevation,type FloorElevation} from '../app/web/plan-reserve-workspace/volume-elevation';
import {boundedRead} from './bounded-read';
import {isR2Configured} from './r2';
import {r2Client} from './r2-signing';

type Sheet={owner:string;projectId:string;planId:string;assetId:string;page:number};
type Change=Sheet&({action:'read'}|{action:'save';revision:string;elevation:FloorElevation});
type Stored={revision:string;elevation:FloorElevation|null};
export class ElevationConflict extends Error {}
const id=(s:unknown):s is string=>typeof s==='string'&&s.length>0&&s.length<=255&&s.trim()===s&&
  !/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(s);
const tag=/^[a-z0-9-]{1,100}$/i;

export function parseElevationChange(value:unknown):Change|undefined{
  if(!value||typeof value!=='object'||Array.isArray(value))return;
  const raw=value as Record<string,unknown>;
  const {owner,projectId,planId,assetId,page,action,revision}=raw;
  const keys=['owner','projectId','planId','assetId','page','action'];
  if(action==='save')keys.push('elevation','revision');
  if(Object.keys(raw).length!==keys.length||keys.some(k=>!Object.prototype.hasOwnProperty.call(raw,k))||
     !id(owner)||!id(projectId)||!id(planId)||!id(assetId)||
     typeof page!=='number'||!Number.isSafeInteger(page)||page<1||page>9999)return;
  const sheet={owner,projectId,planId,assetId,page};
  if(action==='read')return {...sheet,action};
  if(action!=='save'||typeof revision!=='string'||revision!==''&&!tag.test(revision))return;
  const elevation=parseElevation(raw.elevation);
  if(elevation)return {...sheet,action,revision,elevation};
}

// The verified organisation and exact asset version scope a shared sheet.
// Neither the calling user nor any URL from the media resolver is persisted.
function storeURL(org:string,sheet:Sheet){
  const account=process.env.R2_ACCOUNT_ID?.trim(),bucket=process.env.R2_BUCKET?.trim();
  const env=process.env.VERCEL_ENV,branch=process.env.VERCEL_GIT_COMMIT_REF?.trim();
  if(!isR2Configured()||!account||!bucket||!/^[a-f0-9]{32}$/i.test(account)||
     !/^[a-z0-9-]{3,63}$/.test(bucket)||!id(org)||env==='preview'&&!branch)throw Error('STORAGE');
  const namespace=env==='production'?'production':env==='preview'?'preview/'+branch:'local';
  const scope=['volume-elevation-v1',namespace,org,sheet.projectId,sheet.planId,sheet.assetId,sheet.page];
  const key=createHash('sha256').update(JSON.stringify(scope)).digest('hex');
  return 'https://'+account+'.r2.cloudflarestorage.com/'+bucket+'/private/volume-elevation-v1/'+key+'.json';
}

function discard(response:Response){
  try{void response.body?.cancel().catch(()=>{});}catch{ /* already released */ }
}
function revision(response:Response){
  const etag=response.headers.get('etag');
  if(!etag||!/^"[a-z0-9-]{1,100}"$/i.test(etag)){discard(response);throw Error('STORAGE');}
  return etag.slice(1,-1);
}

// Check the actual stream in addition to the declared byte count.
export async function readElevationJSON(body:ReadableStream<Uint8Array>|null,limit:number,signal:AbortSignal){
  if(!body)throw Error('EMPTY');
  const reader=body.getReader(),buffer=new Uint8Array(limit);
  const cancel=()=>{void reader.cancel().catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  let size=0;
  try{
    for(;;){
      signal.throwIfAborted();
      const {value,done}=await reader.read();
      if(done)break;
      if(size+value.length>limit){cancel();throw Error('LENGTH');}
      buffer.set(value,size);size+=value.length;
    }
    signal.throwIfAborted();
    const raw:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,size)));
    return {raw,size};
  }finally{
    signal.removeEventListener('abort',cancel);
    reader.releaseLock();
  }
}

export async function exchangeElevation(change:Change,org:string,signal:AbortSignal):Promise<Stored>{
  const url=storeURL(org,change),client=r2Client();
  async function send(method:'GET'|'PUT',headers?:Record<string,string>,body?:string){
    signal.throwIfAborted();
    const signed=await client.sign(url,{method,signal,redirect:'error',cache:'no-store',headers,body});
    signal.throwIfAborted();
    // Use the signed request directly. A transport retry of an ambiguous
    // write could overwrite a later save or report a misleading conflict.
    const response=await fetch(signed,{signal,redirect:'error',cache:'no-store'});
    if(signal.aborted){discard(response);signal.throwIfAborted();}
    return response;
  }
  const response=await send('GET',{'Accept-Encoding':'identity'});
  let current:Stored={elevation:null,revision:''};
  if(response.status===200){
    const version=revision(response);
    const length=response.headers.get('content-length'),encoding=response.headers.get('content-encoding');
    if(response.redirected||response.headers.has('content-range')||
       (encoding!==null&&encoding.toLowerCase()!=='identity')||
       (length!==null&&(!/^[1-9]\d{0,3}$/.test(length)||Number(length)>1024))){
      discard(response);throw Error('STORAGE');
    }
    // A chunked response may omit Content-Length. Bound the actual stream
    // in both cases and still require an exact match when a length exists.
    const {raw,size}=await readElevationJSON(response.body,length===null?1024:Number(length),signal);
    const elevation=parseElevation(raw);
    if((length!==null&&size!==Number(length))||!elevation)throw Error('STORAGE');
    current={elevation,revision:version};
  }else{
    discard(response);
    if(response.status!==404)throw Error('STORAGE');
  }
  if(change.action==='read')return current;
  if(current.revision!==change.revision)throw new ElevationConflict();
  const condition:Record<string,string>=current.revision?{'If-Match':'"'+current.revision+'"'}:{'If-None-Match':'*'};
  const saved=await send('PUT',{...condition,'Content-Type':'application/json','Cache-Control':'private, no-store'},
    JSON.stringify(change.elevation));
  discard(saved);
  if(saved.status===409||saved.status===412)throw new ElevationConflict();
  if(![200,201,204].includes(saved.status))throw Error('STORAGE');
  return {elevation:change.elevation,revision:revision(saved)};
}

// Only after the caller has authorized this exact sheet. A slow or failed
// lookup leaves the optional profile out of the opening response. Only an
// authoritative 404 can supply a confirmed empty profile.
export async function initialElevation(sheet:Sheet,org:string,canEdit:boolean,signal:AbortSignal):
  Promise<(Sheet&Stored&{canEdit:boolean})|undefined>{
  if(signal.aborted||typeof canEdit!=='boolean'||!sheet||Object.keys(sheet).length!==5)return;
  const read=parseElevationChange({...sheet,action:'read'});
  if(!read||read.action!=='read')return;
  try{
    const started=performance.now();
    const profile=await boundedRead(scope=>exchangeElevation(read,org,scope),{signal,timeoutMs:1200,retries:0});
    if(signal.aborted||performance.now()-started>1200)return;
    const {owner,projectId,planId,assetId,page}=read;
    return {owner,projectId,planId,assetId,page,...profile,canEdit};
  }catch{return;}
}
