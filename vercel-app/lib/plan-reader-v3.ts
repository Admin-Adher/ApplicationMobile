import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { Row } from './copilot-data';

type Projection = {visible:Row,service:Row};
const path='/private/plan-v3/read';
const maxBytes=1_048_576;
const timeoutMs=900;
const originPattern=/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const validId=(value:string)=>typeof value==='string' && value.length>0 && value.length<=255 &&
  value===value.trim() && !/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(value);
const row=(value:unknown):value is Row=>!!value && typeof value==='object' && !Array.isArray(value);

export function planReaderSite() {
  const site=process.env.PLAN_READER_V3_SITE;
  return site && site!=='*' && validId(site) ? site : undefined;
}

// Preview requests keep their original wire format. Configuring either
// live setting requires both settings and pins the destination before any
// bearer can leave this server. Never retry a failed live read as a preview.
export function signedReaderHeaders(origin:string,key:string,path:string,body:string,token?:string) {
  const mode=process.env.PLAN_LIVE_READS_V3_MODE;
  const pinned=process.env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN;
  const time=String(Date.now()),nonce=randomBytes(16).toString('hex');
  const fields=['POST',path,time,nonce,createHash('sha256').update(body).digest('hex')];
  const headers:Record<string,string>={'content-type':'application/json','x-bt-time':time,'x-bt-nonce':nonce};
  if(mode!==undefined||pinned!==undefined){
    if(mode!=='active'||pinned!==origin||!originPattern.test(origin)||!token||token.length>16384||
       !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token))throw Error('Live reader unavailable');
    headers.authorization='Bearer '+token;
    fields.push('live-v1',createHash('sha256').update(token).digest('hex'));
  }
  headers['x-bt-sig']=createHmac('sha256',key).update(fields.join('\n')).digest('hex');
  return headers;
}

// Bound the decoded body as well as the declared size. Compressed or
// chunked bodies do not necessarily declare their actual JSON byte count.
export async function readPlanJson(response:Response, signal:AbortSignal, limit=maxBytes, canonical=false):Promise<unknown> {
  const reader=response.body?.getReader();
  if (!reader) return null;
  const cancel=()=>{ void reader.cancel().catch(()=>{}); };
  signal.addEventListener('abort',cancel,{once:true});
  try {
    const length=response.headers.get('content-length');
    if (signal.aborted || response.redirected || response.status!==200 ||
        response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json' ||
        (length!==null && (!/^[1-9][0-9]*$/.test(length) || Number(length)>limit))) return null;
    const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:canonical});
    let size=0, json='';
    while (!signal.aborted) {
      const {value,done}=await reader.read();
      if (signal.aborted) return null;
      if (done) {
        if (length!==null && !response.headers.has('content-encoding') && size!==Number(length)) return null;
        const raw=json+decoder.decode();
        const value=JSON.parse(raw);
        // Assigned writes have a single JSON.stringify wire format. Reject
        // duplicate or escaped keys before the proxy signs a different body.
        return canonical&&JSON.stringify(value)!==raw?null:value;
      }
      size+=value.byteLength;
      if (size>limit) return null;
      json+=decoder.decode(value,{stream:true});
    }
    return null;
  } finally {
    signal.removeEventListener('abort',cancel);
    cancel();
  }
}

// Called only after session verification. A result is a candidate for the
// normal authorization and asset checks, never a grant in its own right.
// In shadow mode the V2 result stays authoritative. An active pilot must
// reject every miss, including a denied Worker request, without SQL retry.
export async function readPlanProjection(actor:string,site:string,plan:string,compare:boolean,
    signal:AbortSignal,token?:string):Promise<Projection|null> {
  signal.throwIfAborted();
  const mode=process.env.PLAN_READER_V3_MODE;
  const org=process.env.PLAN_READER_V3_ORG;
  const origin=process.env.BUILDTRACK_PLAN_READER_ORIGIN;
  const key=process.env.BUILDTRACK_PLAN_READER_SECRET;
  if ((mode!=='shadow' && mode!=='active') || site!==planReaderSite() || !org || !uuid.test(org) ||
      !origin || !originPattern.test(origin) || !key || !/^[a-f0-9]{64}$/.test(key) ||
      !uuid.test(actor) || !validId(site) || !validId(plan) || typeof compare!=='boolean') return null;

  const controller=new AbortController();
  const read=async ():Promise<Projection|null>=>{
    const query={actor,org,site,plan,compare},body=JSON.stringify(query);
    const journal=process.env.PLAN_JOURNAL_READ_MODE;
    const configured=journal!==undefined||process.env.PLAN_JOURNAL_READ_PG!==undefined||
      process.env.PLAN_JOURNAL_READ_MINIMUM!==undefined;
    const load=async(active:AbortSignal)=>{
      const response=await fetch(origin+path,{
        method:'POST',body,signal:active,cache:'no-store',redirect:'error',credentials:'omit',
        headers:signedReaderHeaders(origin,key,path,body,token),
      });
      return readPlanJson(response,active,configured?4*maxBytes:maxBytes,configured);
    };
    let data:unknown;
    if(configured){
      if(journal!=='primary-v1'||mode!=='active'||process.env.PLAN_LIVE_READS_V3_MODE!=='active'||
          !process.env.PLAN_JOURNAL_READ_PG||!process.env.PLAN_JOURNAL_READ_MINIMUM||!token)return null;
      const {primaryJournalReader}=await import('./plan-journal-primary-v3.mjs');
      const reader=primaryJournalReader();
      data=await reader.read(query,(_:unknown,active:AbortSignal)=>load(active),controller.signal);
      if(process.env.PLAN_JOURNAL_READ_MODE!==journal||primaryJournalReader()!==reader)return null;
    }else data=await load(controller.signal);
    if (!row(data) || !row(data.visible) || !row(data.service)) return null;
    const {visible,service}=data;
    if (visible.org!==org || visible.actor!==actor || visible.site?.id!==site || visible.plan?.id!==plan ||
        service.authority?.organization_id!==org || service.authority?.user_id!==actor ||
        service.project!==site || service.plan!==plan) return null;
    return {visible,service};
  };

  // Bound both the fetch and the stream even if a transport ignores abort.
  let stop!:()=>void;
  const interrupted=new Promise<null>(resolve=>{
    stop=()=>{ controller.abort(); resolve(null); };
  });
  signal.addEventListener('abort',stop,{once:true});
  const timer=setTimeout(stop,process.env.PLAN_LIVE_READS_V3_MODE==='active'?4500:timeoutMs);
  try {
    const result=await Promise.race([read(),interrupted]);
    signal.throwIfAborted();
    return result;
  } catch {
    signal.throwIfAborted();
    return null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort',stop);
  }
}
