import {createCipheriv,createDecipheriv,createHash,hkdfSync,randomBytes} from 'node:crypto';
import type {PlanFeature,PlanMemory,Point} from '../../lib/copilot/plan-intelligence';
import {boundedRead} from './bounded-read';
import {isR2Configured} from './r2';
import {r2Client} from './r2-signing';
import {createServiceClient} from './server-auth';

type Sheet={org:string;site:string;plan:string;asset:string};
type Entry={references:PlanFeature[];metersPerWidth?:number};
const domain='volume-rebuild-v1',limit=420_000;
const nobody='00000000-0000-0000-0000-000000000000';
function check(value:unknown):asserts value {
  if(!value)throw Error('PUBLICATION_MEMORY');
}
function record(v:unknown):v is Record<string,unknown>{
  return !!v&&typeof v==='object'&&!Array.isArray(v);
}
function text(v:unknown,n=255):v is string{
  return typeof v==='string'&&v.length>0&&v.length<=n&&v===v.trim()&&!/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(v);
}
function point(v:unknown):Point{
  check(record(v));
  const {x,y}=v;
  check(typeof x==='number'&&x>=0&&x<=100&&typeof y==='number'&&y>=0&&y<=100);
  return {x,y};
}
function ring(value:unknown):Point[]{
  check(Array.isArray(value)&&value.length>=3&&value.length<=128);
  const points=value.map(point);
  check(points.reduce((sum,p,i)=>{
    const q=points[(i+1)%points.length];
    return sum+p.x*q.y-p.y*q.x;
  },0)!==0);
  return points;
}

// Allow only the page-local room schema, even when reading our own cache.
// Never spread source fields, personal reviews, examples or annotations.
function references(raw:unknown):PlanFeature[]{
  check(Array.isArray(raw)&&raw.length>0&&raw.length<=150);
  const ids=new Set<string>();
  return raw.map(r=>{
    check(record(r)&&r.kind==='room'&&text(r.id,128)&&/^[a-zA-Z0-9._:-]+$/.test(r.id)&&!ids.has(r.id));
    ids.add(r.id);
    check(text(r.label,140)&&!/@|:\/\/|data:/i.test(r.label));
    const room:PlanFeature={id:r.id,kind:'room',label:r.label,...point(r),polygon:ring(r.polygon)};
    if(r.originalPoint!==undefined)room.originalPoint=point(r.originalPoint);
    if(r.originalPolygon!==undefined){
      check(!r.candidate&&!r.reference);
      room.originalPolygon=Array.isArray(r.originalPolygon)&&!r.originalPolygon.length&&room.originalPoint
        ?[]:ring(r.originalPolygon);
    }else check(!room.originalPoint);
    if(r.reference!==undefined){
      check(text(r.reference,140)&&!/@|:\/\/|data:/i.test(r.reference));
      room.reference=r.reference;
    }
    if(r.candidate!==undefined){check(r.candidate===true);room.candidate=true;}
    if(r.inferred!==undefined){check(r.inferred===true);room.inferred=true;}
    return room;
  });
}
function scale(raw:unknown){
  check(record(raw)&&raw.code===undefined);
  const n=raw.metersPerWidth;
  if(n===undefined)return {};
  check(typeof n==='number'&&Number.isFinite(n)&&n>0);
  return {metersPerWidth:n};
}

class Unavailable extends Error {}
function transient(error:unknown){
  if(!record(error))return false;
  const {status,code}=error;
  if(typeof status==='number'&&[401,403,404].includes(status))return false;
  return typeof status==='number'&&[0,408,429,502,503,504,520,521,522,523,524].includes(status)||
    typeof code==='string'&&['READ_TIMEOUT','57014','57P01','57P02','57P03','08006','PGRST000','PGRST001',
      'PGRST002','PGRST003','ETIMEDOUT','ECONNRESET','ECONNREFUSED','EAI_AGAIN'].includes(code)||
    error instanceof TypeError&&/fetch failed|network error/i.test(error.message);
}

async function live(sheets:Sheet[],signal:AbortSignal):Promise<Entry[]>{
  const client=createServiceClient();
  check(client);
  async function read({org,site,plan,asset}:Sheet,calibration:boolean){
    const args={p_org:org,p_site:site,p_plan:plan,p_asset:asset,p_page:1};
    const result=await boundedRead(async child=>{
      const query=calibration
        ?client!.rpc('plan_review_memory',{...args,p_owner:nobody,p_version:null,p_review:null})
        :client!.rpc('plan_room_candidates',args);
      return await query.abortSignal(child);
    },{signal,timeoutMs:4500,retries:0});
    if(result.error||result.status!==200){
      if(transient({status:result.status,code:result.error?.code}))throw new Unavailable();
      throw Error('PUBLICATION_SOURCE');
    }
    const rows:unknown=result.data;
    if(calibration)return scale(rows);
    // This RPC joins active, latest plans and nondeleted media, matching
    // both the current URI and the exact configured organization/site/asset.
    check(Array.isArray(rows));
    const local=rows.filter(row=>record(row)&&row.source_plan===plan);
    check(local.length===1);
    return {references:references(local[0].features)};
  }
  // An authoritative denial, replaced asset or invalid row on either sheet
  // must win over a simultaneous timeout on the other. Never mix revisions.
  const results=await Promise.allSettled(sheets.flatMap(s=>[read(s,false),read(s,true)]));
  signal.throwIfAborted();
  const values=results.map(result=>{
    if(result.status==='fulfilled')return result.value;
    if(result.reason instanceof Unavailable||transient(result.reason))return;
    throw Error('PUBLICATION_SOURCE');
  });
  if(values.some(v=>!v))throw new Unavailable();
  return sheets.map((_,i)=>{
    const rooms=values[2*i],height=values[2*i+1];
    check(rooms&&'references' in rooms&&height);
    return {references:rooms.references,...scale(height)};
  });
}

function discard(r:Response){void r.body?.cancel().catch(()=>{});}
async function bytes(r:Response,signal:AbortSignal){
  const length=r.headers.get('content-length'),encoding=r.headers.get('content-encoding');
  if(!r.body||r.redirected||r.headers.has('content-range')||encoding&&encoding.toLowerCase()!=='identity'||
    length!==null&&(!/^[1-9]\d{0,5}$/.test(length)||Number(length)>limit)){
    discard(r);throw Error('PUBLICATION_STORAGE');
  }
  const reader=r.body.getReader(),out=Buffer.alloc(limit);
  const stop=()=>{void reader.cancel().catch(()=>{});};
  signal.addEventListener('abort',stop,{once:true});
  let n=0;
  try{
    for(;;){
      signal.throwIfAborted();
      const {done,value}=await reader.read();
      if(done)break;
      if(n+value.length>limit){stop();throw Error('PUBLICATION_STORAGE');}
      out.set(value,n);n+=value.length;
    }
    signal.throwIfAborted();
    check(n>28&&(length===null||Number(length)===n));
    return out.subarray(0,n);
  }finally{signal.removeEventListener('abort',stop);reader.releaseLock();}
}

// The caller supplies exactly the configured pair, never request-selected
// plans. One encrypted object and one conditional write commit both sheets.
export async function publicationMemory(sheets:Sheet[],signal:AbortSignal,key:string):Promise<PlanMemory[]>{
  signal.throwIfAborted();
  const account=process.env.R2_ACCOUNT_ID?.trim(),bucket=process.env.R2_BUCKET?.trim();
  const env=process.env.VERCEL_ENV,branch=process.env.VERCEL_GIT_COMMIT_REF?.trim();
  check(isR2Configured()&&account&&bucket&&/^[a-f0-9]{32}$/i.test(account)&&/^[a-z0-9-]{3,63}$/.test(bucket)&&
    (env!=='preview'||branch)&&typeof key==='string'&&/^[a-f0-9]{64}$/i.test(key));
  check(sheets.length===2&&sheets[0].plan!==sheets[1].plan&&sheets.every(({org,site,plan,asset})=>
    [org,site,plan,asset].every(v=>text(v))));
  const namespace=env==='production'?'production':env==='preview'?'preview/'+branch:'local';
  const aad=Buffer.from(JSON.stringify([domain,namespace,...sheets.map(s=>[s.org,s.site,s.plan,s.asset,1])]));
  const hash=createHash('sha256').update(aad).digest('hex');
  const secret=Buffer.from(hkdfSync('sha256',Buffer.from(key,'hex'),domain+'/memory/aes-gcm',aad,32));
  const url='https://'+account+'.r2.cloudflarestorage.com/'+bucket+'/private/'+domain+'/'+hash+'.bin';
  const client=r2Client();
  async function send(method:'GET'|'PUT',headers:Record<string,string>,body?:Uint8Array<ArrayBuffer>){
    signal.throwIfAborted();
    const req=await client.sign(url,{method,signal,redirect:'error',cache:'no-store',headers,body});
    signal.throwIfAborted();
    const response=await fetch(req,{signal,redirect:'error',cache:'no-store'});
    if(signal.aborted){discard(response);signal.throwIfAborted();}
    return response;
  }

  // Read before consulting the database, so a delayed publisher cannot
  // overwrite a newer pair by obtaining its ETag after its own snapshot.
  const response=await send('GET',{'Accept-Encoding':'identity'});
  let etag:string|null=null,previous:Entry[]|undefined;
  if(response.status===200){
    etag=response.headers.get('etag');
    if(!etag||!/^"[a-z0-9-]{1,100}"$/i.test(etag)){discard(response);throw Error('PUBLICATION_STORAGE');}
    const data=await bytes(response,signal);
    try{
      const cipher=createDecipheriv('aes-256-gcm',secret,data.subarray(0,12));
      cipher.setAAD(aad);
      cipher.setAuthTag(data.subarray(-16));
      const plain=Buffer.concat([cipher.update(data.subarray(12,-16)),cipher.final()]);
      const raw:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(plain));
      check(Array.isArray(raw)&&raw.length===sheets.length);
      previous=raw.map(row=>({references:references(row.references),...scale(row)}));
      check(plain.equals(Buffer.from(JSON.stringify(previous))));
    }catch{throw Error('PUBLICATION_STORAGE');}
  }else{
    discard(response);
    check(response.status===404);
  }

  let entries:Entry[];
  try{entries=await live(sheets,signal);}
  catch(error){
    signal.throwIfAborted();
    if(!(error instanceof Unavailable)||!previous)throw Error('PUBLICATION_SOURCE');
    entries=previous;
  }
  signal.throwIfAborted();
  const plain=JSON.stringify(entries);
  if(plain!==JSON.stringify(previous)){
    check(Buffer.byteLength(plain)+28<=limit);
    const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',secret,iv);
    cipher.setAAD(aad);
    const data=Buffer.concat([iv,cipher.update(plain,'utf8'),cipher.final(),cipher.getAuthTag()]);
    const condition:Record<string,string>=etag?{'If-Match':etag}:{'If-None-Match':'*'};
    const saved=await send('PUT',{...condition,'Content-Type':'application/octet-stream',
      'Cache-Control':'private, no-store'},Uint8Array.from(data));
    discard(saved);
    check([200,201,204].includes(saved.status));
  }
  return entries.map(entry=>({version:0,revisions:[],...entry}));
}
