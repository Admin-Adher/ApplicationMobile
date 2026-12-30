// A distinct protocol from the publication batch. No presigning, bytes,
// alternate hosts, user-selected keys or exemptions from the source locks.
import {Buffer} from 'node:buffer';
import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {dualStorage,euHeads} from './plan-exclusion-storage-v3.dual.mjs';
import {jobHoldOrigin} from './plan-exclusion-jobs-v3.mjs';
import {commandStorage} from './plan-storage-client-v3.mjs';
import {id,uuid,safeKey,validTag} from './plan-photo-types-v3.mjs';
import {checkLayers} from './plan-batch-layers-v3.mjs';

const path='/api/cron/plan-storage-heads',mode='source-heads-v1';
const maxBytes=131072,timeout=6000;
const check=v=>{if(!v)throw Error('PLAN_STORAGE_CLOSED');};
const hash=x=>createHash('sha256').update(x).digest('hex');
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const short=s=>typeof s==='string'&&/^[a-f0-9]{32}$/.test(s);
const same=(a,b)=>hex(a)&&hex(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const independent=(env,k)=>!Object.keys(env).some(name=>name!==k&&env[name]===env[k]);

function protocol(env,{org,site,baseline},account,bucket,source,dual){
  const pin=env.PLAN_HEAD_BATCH_PIN,secret=env.PLAN_STORAGE_HEAD_SECRET;
  check(env.PLAN_STORAGE_HEAD_MODE===mode&&uuid(org)&&id(site)&&uuid(baseline)&&
    short(account)&&typeof bucket==='string'&&/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)&&
    hex(pin)&&hex(source)&&pin!==source&&hex(secret)&&independent(env,'PLAN_STORAGE_HEAD_SECRET')&&
    (!dual?env.PLAN_R2_JURISDICTION===undefined:source===env.PLAN_SOURCE_R2_PIN)&&env.PLAN_OBJECTS===undefined&&
    env.PLAN_R2_ACCESS_KEY_ID===undefined&&env.PLAN_R2_SECRET_ACCESS_KEY===undefined);
  const scope=JSON.stringify([dual?'dual-heads-v1':mode,path,org,site,baseline,account,bucket,source,pin,
    ...(dual?[dual.pin]:[])]);
  const sign=(verb,bytes)=>createHmac('sha256',Buffer.from(secret,'hex'))
    .update(scope).update('\n'+verb+'\n').update(bytes).digest('hex');
  const validate=entries=>{
    check(Array.isArray(entries)&&entries.length>=1&&entries.length<=100&&
      same(pin,hash(JSON.stringify([2,org,site,baseline,entries]))));
    let prior='';
    const assets=new Set(),keys=new Set(),groups=new Set();
    for(const entry of entries){
      check(Array.isArray(entry)&&entry.length===5);
      const [plan,asset,key,etag,tuple]=entry;
      check(id(plan)&&prior<plan&&uuid(asset)&&!assets.has(asset)&&safeKey(key)&&
        !key.startsWith('private/plan-v2/')&&!keys.has(key)&&validTag(etag));
      checkLayers(tuple,org,site,plan,asset,etag);
      check(!groups.has(tuple[2]));
      groups.add(tuple[2]);assets.add(asset);keys.add(key);prior=plan;
    }
    const names=[...keys].map(hash).sort().join(',');
    check(names===env.PLAN_SOURCE_R2_KEYS&&same(hash(names),source));
  };
  return {sign,validate,seal:sign('seal','')};
}

// Only completely absent configuration leaves the legacy direct path selected.
export function storageHeadBatch(env,scope,entries,send){
  if(!dualStorage(env,'driver')&&!Object.keys(env).some(k=>k.startsWith('PLAN_STORAGE_HEAD_')))return;
  const origin=env.PLAN_STORAGE_HEAD_ORIGIN;
  check(jobHoldOrigin(origin)&&env.PLAN_STORAGE_HEAD_ACCESS_KEY_ID===undefined&&
    env.PLAN_STORAGE_HEAD_SECRET_ACCESS_KEY===undefined);
  const current=()=>protocol(env,scope,env.PLAN_R2_ACCOUNT_ID,env.PLAN_R2_BUCKET,env.PLAN_SOURCE_R2_PIN,dualStorage(env,'driver'));
  const config=current();
  config.validate(entries);
  return {seal:config.seal,async verify(round){
    const start=Date.now(),random=randomBytes(16).toString('hex');
    // Bind all participating challenges to the always-fresh request nonce.
    const nonce=round===undefined?random:hash(JSON.stringify([random,round])).slice(0,32);
    const bytes=Buffer.from(JSON.stringify([2,start,nonce,entries]));
    check(bytes.length<=maxBytes&&current().seal===config.seal&&origin===env.PLAN_STORAGE_HEAD_ORIGIN);
    const req=new Request(origin+path,{method:'POST',body:bytes,cache:'no-store',credentials:'omit',
      redirect:'manual',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(timeout),
      headers:{'content-type':'application/json','x-storage-head-proof':config.sign('POST',bytes)}});
    const result=await send(req);
    try{
      check(result.status===204&&!result.body&&!result.redirected&&(!result.url||result.url===req.url)&&
        !result.headers.has('location')&&!req.signal.aborted&&origin===env.PLAN_STORAGE_HEAD_ORIGIN&&
        current().seal===config.seal&&same(result.headers.get('x-storage-head-ack'),config.sign('ACK',bytes))&&
        Date.now()>=start&&Date.now()-start<=timeout);
    }finally{await result.body?.cancel().catch(()=>{});}
  }};
}

async function body(req,signal){
  const length=req.headers.get('content-length');
  check(req.body&&!req.bodyUsed&&!req.headers.has('content-encoding')&&
    (length===null||(!req.headers.has('transfer-encoding')&&/^[1-9]\d{0,5}$/.test(length)&&Number(length)<=maxBytes)));
  const reader=req.body.getReader(),data=Buffer.alloc(maxBytes);
  const cancel=()=>{void reader.cancel().catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  let n=0;
  try{
    while(!signal.aborted){
      const {done,value}=await reader.read();
      if(done)break;
      check(value instanceof Uint8Array&&value.length>0&&n+value.length<=maxBytes);
      data.set(value,n);n+=value.length;
    }
  }finally{signal.removeEventListener('abort',cancel);cancel();}
  check(!signal.aborted&&n>0&&(length===null||n===Number(length)));
  return data.subarray(0,n);
}

export async function inspectStorageHeads(req,env,readPin,AwsClient,send,inventory){
  const reply=(status,extra={})=>new Response(null,{status,headers:{
    'cache-control':'private, no-store','cross-origin-resource-policy':'same-origin',...extra}});
  if(env.PLAN_STORAGE_HEAD_MODE!==mode)return reply(404);
  const stop=new AbortController();
  try{
    const url=new URL(req.url),h=req.headers,signature=h.get('x-storage-head-proof');
    check(env.VERCEL_ENV==='production'&&!env.NODE_DEBUG&&jobHoldOrigin(url.origin)&&req.url===url.origin+path&&
      req.method==='POST'&&!req.signal.aborted&&h.get('content-type')==='application/json'&&hex(signature)&&
      !['authorization','cookie','origin','referer','sec-fetch-site','access-control-request-method',
        'access-control-request-headers','x-storage-head-ack'].some(k=>h.has(k)));
    const signal=AbortSignal.any([req.signal,stop.signal,AbortSignal.timeout(timeout)]);
    const dual=dualStorage(env,'server');
    const current=()=>protocol(env,{org:env.PLAN_READER_V3_ORG,site:env.PLAN_READER_V3_SITE,
      baseline:env.PLAN_HEAD_BATCH_BASELINE},dual?dual.reader:env.R2_ACCOUNT_ID,
      dual?dual.plans:env.R2_BUCKET,readPin(),dualStorage(env,'server'));
    const config=current(),bytes=await body(req,signal);
    check(same(signature,config.sign('POST',bytes)));
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    const parsed=JSON.parse(text);
    check(JSON.stringify(parsed)===text&&Array.isArray(parsed)&&parsed.length===4&&
      parsed[0]===2&&Number.isSafeInteger(parsed[1])&&short(parsed[2]));
    const [ ,start, ,entries]=parsed;
    const fresh=()=>{const age=Date.now()-start;check(!signal.aborted&&age>=-1000&&age<=timeout);};
    fresh();
    config.validate(entries);
    // The operator provisions a separate read-only R2 key for this bucket.
    // Never use the application's read/write or publication credentials.
    const access=env.PLAN_STORAGE_HEAD_ACCESS_KEY_ID,secret=env.PLAN_STORAGE_HEAD_SECRET_ACCESS_KEY;
    check(short(access)&&hex(secret)&&independent(env,'PLAN_STORAGE_HEAD_ACCESS_KEY_ID')&&
      independent(env,'PLAN_STORAGE_HEAD_SECRET_ACCESS_KEY')&&env.R2_JURISDICTION===undefined);
    const storage=dual?euHeads(env,dual,inventory,entries,false,AwsClient,send,signal,fresh):commandStorage({PLAN_R2_ACCOUNT_ID:env.R2_ACCOUNT_ID,PLAN_R2_BUCKET:env.R2_BUCKET,
      PLAN_R2_ACCESS_KEY_ID:access,PLAN_R2_SECRET_ACCESS_KEY:secret},AwsClient,request=>{
      fresh();
      const signed=request.headers.get('authorization')?.match(/SignedHeaders=([^, ]+)/)?.[1]?.split(';');
      check(request.method==='HEAD'&&request.headers.has('if-match')&&signed?.includes('if-match')&&
        signed.includes('host')&&!request.body);
      return send(request,{signal:AbortSignal.any([signal,request.signal])});
    });
    let cursor=0;
    async function read(){
      while(cursor<entries.length){
        fresh();
        const [,,key,etag]=entries[cursor++];
        check((await storage.head(key,etag)).etag===etag);
      }
    }
    await Promise.all(Array.from({length:Math.min(12,entries.length)},read));
    if(dual)storage.finish();
    check(current().seal===config.seal&&env.VERCEL_ENV==='production'&&
      env.PLAN_STORAGE_HEAD_ACCESS_KEY_ID===access&&env.PLAN_STORAGE_HEAD_SECRET_ACCESS_KEY===secret);
    fresh();
    return reply(204,{'x-storage-head-ack':config.sign('ACK',bytes)});
  }catch{return reply(403);}
  finally{stop.abort();}
}
