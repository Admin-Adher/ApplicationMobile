import type { VolumeLevel } from '../app/web/plan-reserve-workspace/volume-geometry';

const encode=(value:string)=>new TextEncoder().encode(value);
const digest=(value:string)=>crypto.subtle.digest('SHA-256',encode(value));
const hex=(data:ArrayBuffer)=>Array.from(new Uint8Array(data),b=>b.toString(16).padStart(2,'0')).join('');
export const validKey=(key:string)=>/^BT3-[A-Za-z0-9_-]{43}$/.test(key);
export type ModelPair={version:1; edition:string; levels:[VolumeLevel,VolumeLevel]};

async function readLimited(body:ReadableStream<Uint8Array>|null,limit:number) {
  if(!body)throw Error('EMPTY');
  const reader=body.getReader();
  const buffer=new Uint8Array(limit);
  let length=0;
  try {
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      if(length+value.length>limit)throw Error('SIZE');
      buffer.set(value,length);
      length+=value.length;
    }
  }finally{void reader.cancel().catch(()=>{});}
  return buffer.slice(0,length);
}

export async function unlockPair(key:string,origin:string,signal:AbortSignal){
  if(!validKey(key))throw Error('DENIED');
  if(!/^https:\/\/buildtrack-volume-reader-v1\.[a-z0-9-]{1,63}\.workers\.dev$/.test(origin))throw Error('CONFIG');
  const proof=hex(await digest('bt-read-1/'+key));
  const cipher=await crypto.subtle.importKey('raw',await digest('bt-decrypt-1/'+key),
    'AES-GCM',false,['decrypt']);
  const live=await crypto.subtle.importKey('raw',await digest('bt-refresh-2/'+key),
    'AES-GCM',false,['decrypt']);
  return openPair(proof,cipher,live,origin,signal);
}
async function openPair(proof:string,cipher:CryptoKey,live:CryptoKey,origin:string,signal:AbortSignal){
  async function check(method:'GET'|'HEAD'){
    signal.throwIfAborted();
    const res=await fetch(origin+'/v1/view',{method,headers:{Authorization:'Bearer '+proof},
      credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
      signal:AbortSignal.any([signal,AbortSignal.timeout(8000)])});
    if(res.status===403)throw Error('DENIED');
    if(res.status!==200||res.redirected||res.headers.get('content-type')!=='application/octet-stream')
      throw Error('SERVICE');
    return res;
  }
  let etag:string|null=null;
  async function load(){
    const response=await check('GET');
    const pair=await decrypt(response,proof,cipher,live);
    signal.throwIfAborted();
    etag=response.headers.get('etag');
    return pair;
  }
  const pair=await load();
  return {pair,verify:async()=>{
    const current=(await check('HEAD')).headers.get('etag');
    signal.throwIfAborted();
    if(current&&current!==etag)return load();
  }};
}

async function decrypt(response:Response,proof:string,cipher:CryptoKey,live:CryptoKey){
  const bytes=await readLimited(response.body,524288);
  if(bytes.length<32)throw Error('SIZE');
  const offset=bytes[0]===66&&bytes[1]===84&&bytes[2]===50&&bytes[3]===10?4:0;
  const packed=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(offset,offset+12),
    additionalData:encode(offset?'bt-volume-v2':'bt-view-1/'+proof)},offset?live:cipher,bytes.slice(offset+12));
  const stream=new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'));
  const pair=JSON.parse(new TextDecoder().decode(await readLimited(stream,2_000_000)),(k,v)=>{
    if(['__proto__','constructor','prototype','texture','quality','source','url','uri','reserves','reviews','references','examples','notes','memory','metadata','attachments','email'].includes(k)
      ||(k==='pins'&&(!Array.isArray(v)||v.length))||
      (typeof v==='string'&&(v.length>140||/data:|:\/\/|@|\.pdf\b/i.test(v))))throw Error('INVALID');
    return v;
  }) as ModelPair;
  if(pair?.version!==1||typeof pair.edition!=='string'||!Array.isArray(pair.levels)||pair.levels.length!==2||
     pair.levels.some(l=>!l||typeof l.id!=='string'||!l.id||typeof l.label!=='string'||
      !Number.isFinite(l.width)||!Number.isFinite(l.height)||l.width<=0||l.height<=0||
      !Array.isArray(l.rooms)||!l.rooms.length||!Array.isArray(l.pins)||l.pins.length||
      !Array.isArray(l.structuralWalls)||!l.structuralWalls.length)||
      pair.levels[0].id===pair.levels[1].id)throw Error('INVALID');
  return pair;
}
