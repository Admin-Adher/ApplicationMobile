import { createHash, createHmac } from 'node:crypto';

// BuildTrack's private derivative Worker. No redirects, user-controlled
// origin, credential forwarding or object URLs in the client response.
const origin='https://buildtrack-plan-parts.atelier-612d2388fe.workers.dev';
const keyPattern=/^private\/plan-v2\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\/(?:image\.jpg|(?:geometry|detail)\.json\.gz|packed-v1\.bin)$/;
export function planKVEnabled(){
  const layout=process.env.PLAN_KV_LAYOUT;
  return (layout===undefined||layout==='packed-v1')&&/^[a-f0-9]{64}$/.test(process.env.BUILDTRACK_PLAN_STORE_SECRET ?? '');
}
async function request(method:'PUT'|'GET'|'DELETE',key:string,signal:AbortSignal,body?:Uint8Array){
  const secret=process.env.BUILDTRACK_PLAN_STORE_SECRET;
  if (!planKVEnabled() || !secret || !keyPattern.test(key)) throw Error('STORE');
  const packed=process.env.PLAN_KV_LAYOUT==='packed-v1';
  if (packed!==key.endsWith('/packed-v1.bin') || (packed && method!=='GET')) throw Error('STORE');
  signal.throwIfAborted();
  const path='/'+key,time=String(Date.now()), checksum=body?createHash('sha256').update(body).digest('hex'):'-';
  const signature=createHmac('sha256',secret).update([method,path,time,checksum].join('\n')).digest('hex');
  return fetch(origin+path,{method,signal,redirect:'error',cache:'no-store',
    headers:{'X-BT-Sig':signature,'X-BT-Time':time,'X-BT-Content':checksum},
    body:body?new Uint8Array(body):undefined});
}
export function readPlanKV(key:string,signal:AbortSignal) {return request('GET',key,signal)}
export async function putPlanKV(key:string,body:Uint8Array,signal:AbortSignal){
  if ((await request('PUT',key,signal,body)).status!==204) throw Error('STORE');
}
export async function deletePlanKV(key:string,signal:AbortSignal){
  if ((await request('DELETE',key,signal)).status!==204) throw Error('STORE');
}
