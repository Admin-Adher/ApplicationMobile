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

// Bound the decoded body as well as the declared size. Compressed or
// chunked bodies do not necessarily declare their actual JSON byte count.
export async function readPlanJson(response:Response, signal:AbortSignal, limit=maxBytes):Promise<unknown> {
  const reader=response.body?.getReader();
  if (!reader) return null;
  const cancel=()=>{ void reader.cancel().catch(()=>{}); };
  signal.addEventListener('abort',cancel,{once:true});
  try {
    const length=response.headers.get('content-length');
    if (signal.aborted || response.redirected || response.status!==200 ||
        response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json' ||
        (length!==null && (!/^[1-9][0-9]*$/.test(length) || Number(length)>limit))) return null;
    const decoder=new TextDecoder('utf-8',{fatal:true});
    let size=0, json='';
    while (!signal.aborted) {
      const {value,done}=await reader.read();
      if (signal.aborted) return null;
      if (done) {
        if (length!==null && !response.headers.has('content-encoding') && size!==Number(length)) return null;
        return JSON.parse(json+decoder.decode());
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
    signal:AbortSignal):Promise<Projection|null> {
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
    const method='POST', time=String(Date.now()), nonce=randomBytes(16).toString('hex');
    const body=JSON.stringify({actor,org,site,plan,compare});
    const digest=createHash('sha256').update(body,'utf8').digest('hex');
    const signature=createHmac('sha256',key).update([method,path,time,nonce,digest].join('\n'),'utf8').digest('hex');
    const response=await fetch(origin+path,{
      method,body,signal:controller.signal,cache:'no-store',redirect:'error',credentials:'omit',
      headers:{'content-type':'application/json','x-bt-time':time,'x-bt-nonce':nonce,'x-bt-sig':signature},
    });
    const data=await readPlanJson(response,controller.signal);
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
  const timer=setTimeout(stop,timeoutMs);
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
