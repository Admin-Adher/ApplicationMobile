import { createHash, createHmac } from 'node:crypto';

// BuildTrack's private derivative Worker. No redirects, user-controlled
// origin, credential forwarding or object URLs in the client response.
const origin='https://buildtrack-plan-parts.atelier-612d2388fe.workers.dev';
const packedOrigin=origin.replace('://buildtrack-plan-parts.', '://buildtrack-plan-packed.');
const keyPattern=/^private\/plan-v2\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\/(?:image\.jpg|(?:geometry|detail)\.json\.gz|packed-v1\.bin)$/;
export function planKVEnabled(){
  const layout=process.env.PLAN_KV_LAYOUT;
  return (layout===undefined||layout==='packed-v1')&&/^[a-f0-9]{64}$/.test(process.env.BUILDTRACK_PLAN_STORE_SECRET ?? '');
}
async function request(method:'PUT'|'GET'|'DELETE',key:string,signal:AbortSignal,body?:Uint8Array,isolated=false){
  const secret=isolated?process.env.BUILDTRACK_PLAN_PACKED_SECRET:process.env.BUILDTRACK_PLAN_STORE_SECRET;
  if (!planKVEnabled() || !secret || !keyPattern.test(key)) throw Error('STORE');
  if (isolated && (process.env.PLAN_KV_LAYOUT!==undefined || process.env.PLAN_READER_V3_KV_LAYOUT!=='packed-v1' ||
      !/^[a-f0-9]{64}$/.test(secret) || secret===process.env.BUILDTRACK_PLAN_STORE_SECRET ||
      secret===process.env.BUILDTRACK_PLAN_READER_SECRET || packedOrigin===origin)) throw Error('STORE');
  const packed=isolated||process.env.PLAN_KV_LAYOUT==='packed-v1';
  if (packed!==key.endsWith('/packed-v1.bin') || (packed && method!=='GET')) throw Error('STORE');
  signal.throwIfAborted();
  const path='/'+key,time=String(Date.now()), checksum=body?createHash('sha256').update(body).digest('hex'):'-';
  const signature=createHmac('sha256',secret).update([method,path,time,checksum].join('\n')).digest('hex');
  return fetch((isolated?packedOrigin:origin)+path,{method,signal,redirect:'error',cache:'no-store',
    headers:{'X-BT-Sig':signature,'X-BT-Time':time,'X-BT-Content':checksum},
    body:body?new Uint8Array(body):undefined});
}
export function readPlanKV(key:string,signal:AbortSignal) {return request('GET',key,signal)}
// This Worker has its own read-only namespace, origin and signature key.
// Only an already authorized D1 projection can select it.
export function readPackedPlanKV(key:string,signal:AbortSignal) {
  return request('GET',key,signal,undefined,true);
}
export async function putPlanKV(key:string,body:Uint8Array,signal:AbortSignal){
  if ((await request('PUT',key,signal,body)).status!==204) throw Error('STORE');
}
export async function deletePlanKV(key:string,signal:AbortSignal){
  if ((await request('DELETE',key,signal)).status!==204) throw Error('STORE');
}
