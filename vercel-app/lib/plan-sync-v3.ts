import { checkPrivateMediaClient, verifiedBearer } from './server-auth';
import { checkRateLimit } from './rateLimit';
import { planReaderSite, readPlanJson, signedReaderHeaders } from './plan-reader-v3';

const endpoint='/private/plan-v3/sync';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const originPattern=/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/;
const validId=(x:unknown):x is string=>typeof x==='string' && x.length>0 && x.length<=255 &&
  x.trim()===x && !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(x);
const version=(x:unknown):x is string=>typeof x==='string' && x.length<=64 && /^\d+\/\d+\/\(\d+,\d+\)$/.test(x);
const row=(x:unknown):x is Record<string,unknown>=>x!==null && typeof x==='object' && !Array.isArray(x);
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
const reject=(status=503)=>Response.json({code:status===403?'FORBIDDEN':status===401?'SESSION':'UNAVAILABLE'},{status,headers});
const bound=270336;

async function decode(request:Request):Promise<unknown> {
  const size=request.headers.get('content-length');
  if(!request.body || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type')||'') ||
     (size!==null&&(!/^[1-9]\d*$/.test(size)||Number(size)>bound)))return;
  const reader=request.body.getReader(),bytes=new Uint8Array(bound);
  let length=0;
  try {
    for(;;) {
      request.signal.throwIfAborted();
      const p=await reader.read();
      if(p.done)break;
      if(length+p.value.length>bound)return;
      bytes.set(p.value,length);
      length+=p.value.length;
    }
    if(size===null||Number(size)===length)
      return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,length)));
  } finally {await reader.cancel().catch(()=>{});}
}

// This endpoint is dedicated to a single, complete organization inventory.
// A missing grant, partial inventory or failed Worker can never trigger a
// legacy query. No per-request fallback to the database exists in this path.
export async function syncPlanLists(request:Request):Promise<Response> {
  const org=process.env.PLAN_READER_V3_ORG;
  const site=planReaderSite();
  const origin=process.env.BUILDTRACK_PLAN_SYNC_ORIGIN;
  const key=process.env.BUILDTRACK_PLAN_SYNC_SECRET;
  if(process.env.PLAN_SYNC_V3_MODE!=='active'||process.env.PLAN_READER_V3_MODE!=='active'||
    !org||!uuid.test(org)||!site||!origin||!originPattern.test(origin)||!key||
    !/^[0-9a-f]{64}$/.test(key)||key===process.env.BUILDTRACK_PLAN_READER_SECRET)return reject();
  if(request.method!=='POST')return reject(405);
  const input=await decode(request).catch(()=>null);
  if(!row(input)||Object.keys(input).length!==4||!row(input.p_known)||
    (input.p_kind!=='reserves'&&input.p_kind!=='site_plans')||
    Object.keys(input.p_known).length>2000||
    Object.entries(input.p_known).some(([k,v])=>!validId(k)||!version(v)))return reject(400);
  if(input.p_org!==org||typeof input.p_owner!=='string'||!uuid.test(input.p_owner))return reject(403);
  const {p_owner:actor,p_kind:kind,p_known:known}=input;
  try {
    request.signal.throwIfAborted();
    const session=await verifiedBearer(request,undefined,{reportUnavailable:true,cancelAuthOnDisconnect:true});
    if(!session)return reject(401);
    if(session.authUser.id!==actor||session.authUser.is_anonymous===true)return reject(403);
    if(!checkRateLimit('plan-sync:'+actor,60,60000).allowed)return reject(429);
    request.signal.throwIfAborted();
    const journal=process.env.PLAN_JOURNAL_SYNC_MODE!==undefined||process.env.PLAN_JOURNAL_READ_MODE!==undefined||
      process.env.PLAN_JOURNAL_READ_PG!==undefined||process.env.PLAN_JOURNAL_READ_MINIMUM!==undefined;
    const ready=()=>process.env.PLAN_JOURNAL_SYNC_MODE==='complete-v1'&&process.env.PLAN_JOURNAL_READ_MODE==='primary-v1'&&
      process.env.PLAN_LIVE_READS_V3_MODE==='active'&&process.env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN===origin&&
      !!process.env.PLAN_JOURNAL_READ_PG&&!!process.env.PLAN_JOURNAL_READ_MINIMUM;
    if(journal&&!ready())return reject();
    const query={actor,org,site,kind};
    const body=JSON.stringify({...query,known:journal?{}:known});
    if(Buffer.byteLength(body)>270336)return reject(413);
    const signal=AbortSignal.any([request.signal,AbortSignal.timeout(4500)]);
    const load=(active:AbortSignal)=>fetch(origin+endpoint,{method:'POST',body,signal:active,
      cache:'no-store',credentials:'omit',redirect:'error',
      headers:signedReaderHeaders(origin,key,endpoint,body,session.token)});
    let value:unknown;
    if(journal){
      const {primaryJournalReader}=await import('./plan-journal-primary-v3.mjs');
      const reader=primaryJournalReader();
      value=await reader.read(query,async(_:unknown,active:AbortSignal)=>
        readPlanJson(await load(active),active,12582912,true),signal);
      if(!ready()||reader!==primaryJournalReader())return reject();
    }else{
      const response=await load(signal);
      if(response.status===403){await response.body?.cancel(); return reject(403);}
      value=await readPlanJson(response,signal,4194304);
    }
    if(!row(value)||!row(value.control)||typeof value.control.enabled!=='boolean'||!row(value.data))return reject();
    const protocol=request.headers.get('x-buildtrack-media-protocol')||'';
    const build=request.headers.get('x-buildtrack-build')||'';
    if(value.control.enabled&&(!/^[1-9]\d{0,7}$/.test(protocol)||
      (request.headers.get('x-buildtrack-client')?.trim().toLowerCase()==='android'&&!/^[1-9]\d{0,9}$/.test(build))))return reject(426);
    const gate=checkPrivateMediaClient(request,{enabled:value.control.enabled,
      details:row(value.control.details)?value.control.details:undefined});
    if(!gate.allowed)return reject(gate.status);
    const data=value.data;
    if(data.owner!==actor||data.org!==org||data.kind!==kind)return reject(403);
    if(!Array.isArray(data.items)||data.items.length>2000||data.items.length!==data.count)return reject();
    const seen=new Set<string>();
    const items:unknown[]=[];
    for(const entry of data.items) {
      if(!Array.isArray(entry)||entry.length!==3)return reject();
      const [id,rev,record]=entry;
      if(!validId(id)||seen.has(id)||!version(rev))return reject();
      if(record===null) {
        if(journal||!Object.hasOwn(known,id)||known[id]!==rev)return reject();
      } else if(!row(record)||record.organization_id!==org||record.chantier_id!==site||record.id!==id)return reject(403);
      seen.add(id);
      items.push(journal&&Object.hasOwn(known,id)&&known[id]===rev?[id,rev,null]:entry);
    }
    signal.throwIfAborted();
    // Never return the server policy, storage metadata or private request.
    return Response.json({owner:actor,org,kind,count:data.count,items},{headers});
  } catch {return reject();}
}
