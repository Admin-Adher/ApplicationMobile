import { getPinnedR2Photo } from './r2';
import { planReaderSite, readPlanJson, signedReaderHeaders } from './plan-reader-v3';
import { verifiedBearer } from './server-auth';
import { checkRateLimit } from './rateLimit';

const path='/private/plan-v3/photo';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const endpoint=/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/;
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
  'Cross-Origin-Resource-Policy':'same-origin','Content-Security-Policy':"default-src 'none'; sandbox"};
const deny=(status=503)=>new Response(null,{status,headers});
const valid=(s:unknown,n:number):s is string=>typeof s==='string' && s.length>0 && s.length<=n &&
  s.trim()===s && !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(s);

async function bytes(source:Request|Response,signal:AbortSignal,max:number) {
  const size=source.headers.get('content-length'),reader=source.body?.getReader();
  if(!reader)return;
  const cancel=()=>{void reader.cancel().catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  try {
    if(source.headers.has('content-encoding')||(size!==null&&(!/^[1-9]\d*$/.test(size)||Number(size)>max)))return;
    const data=new Uint8Array(size===null?max:Number(size));
    let offset=0;
    for(;;) {
      signal.throwIfAborted();
      const p=await reader.read();
      if(p.done)break;
      if(p.value.byteLength>data.length-offset)return;
      data.set(p.value,offset);
      offset+=p.value.byteLength;
    }
    if(!signal.aborted&&offset>0&&(size===null||offset===data.length))return data.subarray(0,offset);
  } finally {signal.removeEventListener('abort',cancel);cancel();}
}
async function parse(request:Request,site:string) {
  if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(request.headers.get('content-type')??''))return;
  const data=await bytes(request,request.signal,16384);
  if(!data)return;
  const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data);
  const {reserve,ref}=JSON.parse(raw);
  if(!valid(reserve,255)||reserve==='*'||!valid(ref,4096)||/[?#\\]/.test(ref)||
    (/^[a-z][a-z0-9+.-]*:/i.test(ref)&&!/^https:\/\/|^btmedia:\/\//.test(ref)))return;
  if(JSON.stringify({site,reserve,ref})===raw)return {reserve,ref};
}

// The API sees the session. Only the signed actor, grant scope and immutable
// reference reach the Worker. Never convert a refusal into a registry RPC.
export async function resolveReservePhoto(request:Request):Promise<Response>{
  return resolvePinnedPhoto(request);
}

// Server-to-server only. These constraints never come from the HTTP body or
// headers. A grant from a newer publication must not illustrate an old sheet.
export async function resolveReportPhoto(request:Request,actor:string,generation:string):Promise<Response>{
  if(!uuid.test(actor)||!uuid.test(generation))return deny(403);
  return resolvePinnedPhoto(request,{actor,generation});
}

async function resolvePinnedPhoto(request:Request,report?:{actor:string;generation:string}):Promise<Response>{
  const org=process.env.PLAN_READER_V3_ORG,site=planReaderSite();
  const origin=process.env.BUILDTRACK_PLAN_PHOTO_ORIGIN,key=process.env.BUILDTRACK_PLAN_PHOTO_SECRET;
  if(process.env.PLAN_PHOTO_V3_MODE!=='active'||process.env.PLAN_READER_V3_MODE!=='active'||
    process.env.PLAN_SYNC_V3_MODE!=='active'||!org||!uuid.test(org)||!site||!origin||!endpoint.test(origin)||
    !key||!/^[a-f0-9]{64}$/.test(key)||[process.env.BUILDTRACK_PLAN_MEDIA_SECRET,
      process.env.BUILDTRACK_PLAN_READER_SECRET,process.env.BUILDTRACK_PLAN_SYNC_SECRET,
      process.env.BUILDTRACK_PLAN_COMMAND_SECRET].includes(key))return deny();
  if(request.method!=='POST')return deny(405);
  const url=new URL(request.url);
  if(url.protocol!=='https:'||url.pathname!=='/api/plan-photo-v3'||url.search||url.hash)return deny(403);
  const client=request.headers.get('x-buildtrack-client'),protocol=request.headers.get('x-buildtrack-media-protocol');
  const build=request.headers.get('x-buildtrack-build');
  if(!client||!['web','android','ios'].includes(client)||!protocol||!/^[1-9]\d{0,7}$/.test(protocol)||
    (client==='android'&&(!build||!/^[1-9]\d{0,9}$/.test(build))))return deny(426);
  if(client==='web'&&(request.headers.get('origin')!==url.origin||
    request.headers.get('sec-fetch-site')!=='same-origin'))return deny(403);
  const input=await parse(request,site).catch(()=>null);
  if(!input)return deny(400);
  try{
    request.signal.throwIfAborted();
    const session=await verifiedBearer(request,undefined,{reportUnavailable:true,cancelAuthOnDisconnect:true});
    if(!session)return deny(401);
    const actor=session.authUser.id;
    if(!uuid.test(actor)||session.authUser.is_anonymous||(report&&actor!==report.actor))return deny(403);
    if(!checkRateLimit('plan-photo:'+actor,180,60000).allowed)return deny(429);
    request.signal.throwIfAborted();
    const body=JSON.stringify({actor,org,site,...input,client,protocol:Number(protocol),build:client==='android'?Number(build):null});
    if(Buffer.byteLength(body)>16384)return deny(413);
    const signal=AbortSignal.any([request.signal,AbortSignal.timeout(14000)]);
    const journal=process.env.PLAN_JOURNAL_PHOTO_MODE!==undefined||process.env.PLAN_JOURNAL_SYNC_MODE!==undefined||
      process.env.PLAN_JOURNAL_READ_MODE!==undefined||process.env.PLAN_JOURNAL_READ_PG!==undefined||
      process.env.PLAN_JOURNAL_READ_MINIMUM!==undefined;
    const ready=()=>process.env.PLAN_JOURNAL_PHOTO_MODE==='eu-v1'&&process.env.PLAN_JOURNAL_SYNC_MODE==='complete-v1'&&
      process.env.PLAN_JOURNAL_READ_MODE==='primary-v1'&&process.env.PLAN_LIVE_READS_V3_MODE==='active'&&
      process.env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN===origin&&!!process.env.PLAN_JOURNAL_READ_PG&&
      !!process.env.PLAN_JOURNAL_READ_MINIMUM&&(client==='web'||client==='android');
    if(journal&&!ready())return deny();
    const eu=journal?(await import('./plan-photo-eu')).euPhotoReader(client):undefined;
    const primary=journal?(await import('./plan-journal-primary-v3.mjs')).primaryJournalReader:undefined;
    const reader=primary?.();
    const load=async(_:unknown,active:AbortSignal)=>{
      const signed=signedReaderHeaders(origin,key,path,body,session.token);
      const nonce=signed['x-bt-nonce'];
      const response=await fetch(origin+path,{method:'POST',body,signal:active,
        headers:signed,
        cache:'no-store',redirect:'error',credentials:'omit'});
      if(response.status===403){await response.body?.cancel();return null;}
      if(response.headers.get('x-bt-photo-nonce')!==nonce){
        await response.body?.cancel();throw Error('PHOTO_NONCE');
      }
      const raw=await readPlanJson(response,active,journal?4194304:32768,journal);
      if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('PHOTO_RESPONSE');
      const envelope=raw as Record<string,unknown>;
      const result=journal?envelope.decision:raw;
      if(journal&&(Object.keys(envelope).length!==2||!envelope.candidate))throw Error('PHOTO_RESPONSE');
      if(!result||typeof result!=='object'||Array.isArray(result))throw Error('PHOTO_RESPONSE');
      const {gen,plan,asset,key:objectKey,etag,modified,bytes:size,format,until,...echo}=result as Record<string,unknown>;
      if(JSON.stringify(echo)!==body||!valid(gen,36)||!uuid.test(gen)||!valid(asset,36)||!uuid.test(asset)||
         !valid(objectKey,4096)||/[?#\\]/.test(objectKey)||objectKey.includes('://')||
         objectKey.split('/').some(s=>!s||s==='.'||s==='..')||
         !valid(etag,128)||!/^[a-zA-Z0-9._-]+$/.test(etag)||!valid(modified,64)||
         !Number.isFinite(Date.parse(modified))||new Date(modified).toUTCString()!==modified||
         typeof size!=='number'||!Number.isSafeInteger(size)||size<12||size>4194304||
         !valid(format,64)||!['image/jpeg','image/webp','image/png','application/octet-stream'].includes(format)||
         typeof until!=='number'||!Number.isSafeInteger(until)||until<=Date.now())return null;
      const grant={gen,asset,objectKey,etag,modified,size,format,until};
      if(journal){
        if(!valid(plan,255))return null;
        return {candidate:envelope.candidate,grant:{...grant,plan}};
      }
      if(Object.hasOwn(result,'plan'))return null;
      return {grant};
    };
    const decision=async()=>{
      if(!journal)return (await load(null,signal))?.grant;
      if(!reader||!primary||!eu||!ready()||reader!==primary())return null;
      const verified=await eu.verify(reader,{actor,org,site,...input},load,signal,report?.generation);
      return ready()&&reader===primary()?verified:null;
    };
    const grant=await decision();
    if(!grant||(report&&grant.gen!==report.generation))return deny(403);
    signal.throwIfAborted();
    const response=eu?await eu.get(grant.objectKey,grant.etag,signal):
      await getPinnedR2Photo(grant.objectKey,grant.etag,signal);
    const h=response.headers;
    const mime=h.get('content-type')?.split(';')[0].trim().toLowerCase()??'application/octet-stream';
    if(response.status!==200||response.redirected||h.has('content-range')||h.has('content-encoding')||
       h.get('content-length')!==String(grant.size)||h.get('last-modified')!==grant.modified||
       h.get('etag')!=='"'+grant.etag+'"'||mime!==grant.format) {
      await response.body?.cancel().catch(()=>{});
      return deny();
    }
    const image=await bytes(response,signal,grant.size);
    if(!image||image.length!==grant.size||signal.aborted||grant.until<=Date.now())return deny();
    const prefix=Buffer.from(image.subarray(0,12)).toString('hex');
    const type=prefix.startsWith('ffd8ff')?'image/jpeg':prefix.startsWith('89504e470d0a1a0a')?'image/png':
      /^52494646.{8}57454250$/.test(prefix)?'image/webp':null;
    if(!type||(mime!=='application/octet-stream'&&type!==mime))return deny();
    // Revocation or republishing while the R2 request was in flight invalidates this response.
    const current=await decision();
    if(signal.aborted||grant.until<=Date.now()||JSON.stringify(current)!==JSON.stringify(grant))return deny(403);
    return new Response(image,{headers:{...headers,'Content-Type':type,
      'X-BT-Photo-Until':String(Math.min(grant.until,Date.now()+60000))}});
  }catch{return deny();}
}
