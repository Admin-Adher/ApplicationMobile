import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServiceClient } from '../../../../lib/server-auth';

export const dynamic='force-dynamic';
export const runtime='nodejs';
export const maxDuration=30;

const path='/api/cron/plan-wakeups';
const hex=/^[0-9a-f]{64}$/;
const currentTick=()=>String(Math.floor(Date.now()/30000));
const reply=(status:number)=>new Response(null,{status,headers:{'Cache-Control':'private, no-store'}});

// A zero-length POST can arrive with a stream. Never buffer arbitrary input
// or trust a declared zero length without checking the actual bytes.
async function empty(request:Request) {
  const size=request.headers.get('content-length');
  if (request.bodyUsed || (size!==null && size!=='0')) return false;
  const reader=request.body?.getReader();
  if (!reader) return true;
  try {
    const first=await reader.read();
    return first.done || (first.value.byteLength===0 && (await reader.read()).done);
  } finally { void reader.cancel().catch(()=>{}); }
}

// Observation only. This endpoint cannot issue tickets or run a conversion.
export async function POST(request:Request):Promise<Response> {
  const secret=process.env.PLAN_WAKEUP_SECRET;
  const configured=()=>process.env.PLAN_WAKEUP_MODE==='shadow' &&
    process.env.PLAN_WAKEUP_RECEIPT==='nonce-v2' && process.env.PLAN_WAKEUP_SECRET===secret;
  if (!secret || !hex.test(secret) || !configured()) return reply(404);
  try {
    const tick=currentTick();
    const nonce=request.headers.get('x-plan-nonce');
    const proof=request.headers.get('x-plan-proof');
    if (request.method!=='POST' || new URL(request.url).pathname!==path || /[?#]/.test(request.url) ||
        request.headers.get('x-plan-tick')!==tick || !nonce || !/^[0-9a-f]{32}$/.test(nonce) ||
        !proof || !hex.test(proof)) return reply(403);
    const mac=(verb:'POST'|'ACK')=>createHmac('sha256',Buffer.from(secret,'hex'))
      .update(['v2',verb,path,tick,'shadow',nonce].join('\n')).digest();
    if (!timingSafeEqual(mac('POST'),Buffer.from(proof,'hex')) || !await empty(request)) return reply(403);
    const live=()=>!request.signal.aborted && currentTick()===tick && configured();
    if (!live()) return reply(503);
    const client=createServiceClient();
    if (!client) return reply(503);
    const {data,error}=await client.rpc('server_plan_wakeups',{p_tick:Number(tick),p_mode:'shadow'});
    if (error!==null || !live() || !data || typeof data!=='object' ||
        Object.getPrototypeOf(data)!==Object.prototype || Object.keys(data).length!==3 ||
        !Object.hasOwn(data,'mode') || !Object.hasOwn(data,'tick') || !Object.hasOwn(data,'tickets') ||
        data.mode!=='shadow' || data.tick!==Number(tick) || !Array.isArray(data.tickets) ||
        data.tickets.length!==0) return reply(503);
    const response=reply(204);
    response.headers.set('x-plan-ack',mac('ACK').toString('hex'));
    return response;
  } catch { return reply(503); }
}
