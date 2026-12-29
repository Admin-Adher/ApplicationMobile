import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServiceClient } from '../../../../lib/server-auth';
import { POST as prepare } from '../plan-prepare/route';

export const dynamic='force-dynamic';
export const runtime='nodejs';
export const maxDuration=120;

const path='/api/cron/plan-wakeups';
const hex=/^[0-9a-f]{64}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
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

function ticketsFor(data:unknown,mode:string,tick:string):string[] | null {
  if (!data || typeof data!=='object' || Object.getPrototypeOf(data)!==Object.prototype ||
      Object.keys(data).length!==3 || !Object.hasOwn(data,'mode') ||
      !Object.hasOwn(data,'tick') || !Object.hasOwn(data,'tickets')) return null;
  const result=data as Record<string,unknown>;
  if (result.mode!==mode || result.tick!==Number(tick) || !Array.isArray(result.tickets) ||
      result.tickets.length>2 || (mode==='shadow' && result.tickets.length!==0)) return null;
  const tickets:string[]=[];
  for (const ticket of result.tickets) {
    if (typeof ticket!=='string' || !uuid.test(ticket) || tickets.includes(ticket.toLowerCase())) return null;
    tickets.push(ticket.toLowerCase());
  }
  return tickets;
}

export async function POST(request:Request):Promise<Response> {
  const protocol=process.env.PLAN_WAKEUP_RECEIPT;
  const policy=process.env.PLAN_WAKEUP_MODE;
  // Only an observation without tickets can use the legacy protocol.
  if (protocol!=='nonce-v2' && !(policy==='shadow' && protocol===undefined)) return reply(404);
  const secret=process.env.PLAN_WAKEUP_SECRET;
  if (!policy || !secret || !hex.test(secret)) return reply(404);
  const handoff=/^handoff@[1-9][0-9]{7}$/.test(policy);
  if (!handoff && policy!=='shadow' && policy!=='active') return reply(404);
  try {
    const tick=currentTick();
    // PostgreSQL still requires an independent operator switch. Never try
    // the opposite mode on a mismatch, even at the first active slot.
    const mode=handoff?(Number(tick)<Number(policy.slice(8))?'shadow':'active'):policy;
    const signedMode=handoff?policy+'/'+mode:mode;
    const nonce=request.headers.get('x-plan-nonce');
    const proof=request.headers.get('x-plan-proof');
    if (request.method!=='POST' || new URL(request.url).pathname!==path || /[?#]/.test(request.url) ||
        request.headers.get('x-plan-tick')!==tick ||
        (protocol ? !nonce || !/^[0-9a-f]{32}$/.test(nonce) : nonce!==null) || !proof || !hex.test(proof)) return reply(403);
    const mac=(verb:'POST'|'ACK')=>createHmac('sha256',Buffer.from(secret,'hex'))
      .update((protocol?['v2',verb,path,tick,signedMode,nonce]:['v1',verb,path,tick,mode]).join('\n')).digest();
    const expected=mac('POST');
    if (!timingSafeEqual(expected,Buffer.from(proof,'hex')) || !await empty(request)) return reply(403);

    // PostgreSQL arbitrates replays and checks the expected mode before
    // issuing tickets. No caller-supplied ticket or destination is forwarded.
    const live=()=>!request.signal.aborted && currentTick()===tick &&
      process.env.PLAN_WAKEUP_MODE===policy && process.env.PLAN_WAKEUP_SECRET===secret &&
      process.env.PLAN_WAKEUP_RECEIPT===protocol;
    if (!live()) return reply(503);
    const client=createServiceClient();
    if (!client) return reply(503);
    const {data,error}=await client.rpc('server_plan_wakeups',{p_tick:Number(tick),p_mode:mode});
    const tickets=error==null ? ticketsFor(data,mode,tick) : null;
    if (!tickets || !live()) return reply(503);

    // Validate the entire batch before starting either job. A started job
    // may outlive its admission tick. Only the SQL queue may retry it.
    const results=await Promise.allSettled(tickets.map(async ticket=>{
      const internal=new Request('https://internal.invalid/api/cron/plan-prepare',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket}),
      });
      if (!live()) return false;
      const response=await prepare(internal);
      return response instanceof Response && response.status===204;
    }));
    if (request.signal.aborted || process.env.PLAN_WAKEUP_RECEIPT!==protocol || process.env.PLAN_WAKEUP_MODE!==policy ||
        process.env.PLAN_WAKEUP_SECRET!==secret ||
        !results.every(r=>r.status==='fulfilled' && r.value)) return reply(503);
    const response=reply(204);
    if (protocol) response.headers.set('x-plan-ack',mac('ACK').toString('hex'));
    return response;
  } catch { return reply(503); }
}
