// Server-only proof for one independently pinned document inventory.
// No object lookup, presigning, writes or caller-supplied storage settings.
import {dualStorage,euHeads} from '../../cloudflare/plan-exclusion-storage-v3.dual.mjs';
import {jobHoldOrigin} from '../../cloudflare/plan-exclusion-jobs-v3.mjs';
import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {commandStorage} from '../../cloudflare/plan-storage-client-v3.mjs';
import {id,uuid,safeKey,validTag} from '../../cloudflare/plan-photo-types-v3.mjs';
import {checkLayers} from '../../cloudflare/plan-batch-layers-v3.mjs';

const path='/api/plan-head-batch-v3';
const maximum=131072;
const headers={'cache-control':'private, no-store','x-content-type-options':'nosniff',
  'cross-origin-resource-policy':'same-origin'};
const check=x=>{if(!x)throw Error('HEAD_BATCH');};
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const sign=(secret,label,bytes)=>createHmac('sha256',secret).update(label+'\n').update(bytes).digest('hex');
const matches=(actual,expected)=>hex(actual)&&timingSafeEqual(Buffer.from(actual),Buffer.from(expected));

function settings(env){
  const {PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site,PLAN_HEAD_BATCH_BASELINE:baseline,
    PLAN_HEAD_BATCH_SECRET:secret,PLAN_HEAD_BATCH_PIN:pin}=env;
  check(env.PLAN_HEAD_BATCH_MODE==='active'&&uuid(org)&&id(site)&&uuid(baseline)&&
    hex(pin)&&hex(secret)&&secret!==pin&&!env.NODE_DEBUG);
  const packed=env.PLAN_HEAD_BATCH_LAYERS==='packed-v1';
  check(env.PLAN_HEAD_BATCH_LAYERS===undefined||packed);
  if(packed){
    const key=env.BUILDTRACK_PLAN_PACKED_SECRET;
    check(env.PLAN_KV_LAYOUT===undefined&&env.PLAN_READER_V3_KV_LAYOUT==='packed-v1'&&
      hex(key)&&key!==pin&&hex(env.BUILDTRACK_PLAN_STORE_SECRET)&&
      !Object.keys(env).some(k=>k!=='BUILDTRACK_PLAN_PACKED_SECRET'&&env[k]===key));
  }
  // Only the existing Vercel R2 configuration may be selected here.
  for(const name of Object.keys(env)){
    check(name!=='PLAN_OBJECTS'&&!name.startsWith('PLAN_R2_'));
    if(name!=='PLAN_HEAD_BATCH_SECRET'&&/(?:SECRET|TOKEN|_KEY|FINGERPRINT)/.test(name))
      check(env[name]!==secret);
  }
  return {org,site,baseline,secret,pin,packed};
}

async function body(req,signal){
  const length=req.headers.get('content-length');
  check(req.body&&!req.bodyUsed&&!req.headers.has('content-encoding')&&
    (length===null||(!req.headers.has('transfer-encoding')&&/^[1-9]\d{0,5}$/.test(length)&&Number(length)<=maximum)));
  const reader=req.body.getReader(),buffer=Buffer.alloc(maximum);
  const stop=()=>{reader.cancel().catch(()=>{});};
  signal.addEventListener('abort',stop,{once:true});
  let n=0;
  try{
    while(!signal.aborted){
      const {done,value}=await reader.read();
      if(done)break;
      check(value instanceof Uint8Array&&value.length>0&&n+value.length<=maximum);
      buffer.set(value,n);
      n+=value.length;
    }
  }finally{signal.removeEventListener('abort',stop);stop();}
  check(!signal.aborted&&n>0&&(length===null||n===Number(length)));
  return buffer.subarray(0,n);
}

function inventory(raw,{org,site,baseline,pin,packed}){
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw);
  const parsed=JSON.parse(text);
  check(Array.isArray(parsed)&&parsed.length===(packed?5:4)&&JSON.stringify(parsed)===text);
  const [version,time,nonce,entries]=parsed;
  check((packed?version===2&&matches(parsed[4],pin):version===1)&&
    Number.isSafeInteger(time)&&typeof nonce==='string'&&/^[a-f0-9]{32}$/.test(nonce)&&
    Array.isArray(entries)&&entries.length>=1&&entries.length<=100);
  let previous='';
  const assets=new Set(),groups=new Set();
  for(const entry of entries){
    check(Array.isArray(entry)&&entry.length===(packed?5:4));
    const [plan,asset,key,etag]=entry;
    check(id(plan)&&previous<plan&&uuid(asset)&&!assets.has(asset)&&safeKey(key)&&
      !key.startsWith('private/plan-v2/')&&validTag(etag));
    previous=plan;
    assets.add(asset);
    if(packed){
      checkLayers(entry[4],org,site,plan,asset,etag);
      check(!groups.has(entry[4][2]));
      groups.add(entry[4][2]);
    }
  }
  const expected=createHash('sha256').update(JSON.stringify([version,org,site,baseline,entries])).digest('hex');
  check(matches(pin,expected));
  return {time,entries};
}

// Only the fixed, signed, read-only store is available here. Never expose
// the bytes, a decoded page, a key or an individual result in the proof.
async function verifyPacked([plan,asset,,,tuple],io,signal){
  const [,,group,,image,geometry,detail]=tuple;
  const length=image[0]+geometry[0]+detail[0];
  signal.throwIfAborted();
  const res=await io.readPackedPlanKV('private/plan-v2/'+group+'/packed-v1.bin',signal);
  const reader=res.body?.getReader();
  check(reader);
  const cancel=()=>{reader.cancel().catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  const data=Buffer.alloc(length);
  try{
    const h=res.headers;
    check(res.status===200&&!res.redirected&&!h.has('location')&&!h.has('content-range')&&
      !h.has('content-encoding')&&(!h.has('content-length')||h.get('content-length')===String(length)));
    let at=0;
    for(;;){
      signal.throwIfAborted();
      const {value,done}=await reader.read();
      if(done)break;
      check(value instanceof Uint8Array&&value.length>0&&at+value.length<=length);
      data.set(value,at);
      at+=value.length;
    }
    check(at===length);
  }finally{signal.removeEventListener('abort',cancel);cancel();}
  signal.throwIfAborted();
  let offset=0;
  const layers=[image,geometry,detail].map(([n,expected])=>{
    const bytes=data.subarray(offset,offset+n);
    offset+=n;
    check(bytes.length===n&&matches(createHash('sha256').update(bytes).digest('hex'),expected));
    return bytes;
  });
  const decode=bytes=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(
    gunzipSync(bytes,{maxOutputLength:2000000})));
  const {pageCount,width,height,features,partial}=decode(layers[1]);
  const {pages,...extra}=decode(layers[2]);
  const part={images:['data:image/jpeg;base64,'+layers[0].toString('base64')],pages,pageCount,
    analysis:{...extra,width,height,features,partial}};
  check(io.preparedPart({version:1,assetId:asset,planId:plan,page:1,part},plan,asset,1));
  signal.throwIfAborted();
}

export async function verifyHeadBatch(req,env,io){
  const stop=new AbortController();
  try{
    const config=settings(env),dual=dualStorage(env,'server');
    const label=name=>dual?'eu-publish-v1:'+dual.pin+':'+name:name;
    const {AwsClient,send}=io;
    const url=new URL(req.url),h=req.headers,signature=h.get('x-bt-signature');
    check((!dual||jobHoldOrigin(url.origin))&&req.method==='POST'&&url.protocol==='https:'&&req.url===url.origin+path&&
      h.get('content-type')==='application/json'&&hex(signature)&&
      !['origin','referer','cookie','authorization','sec-fetch-site','access-control-request-method',
        'access-control-request-headers','x-bt-proof'].some(name=>h.has(name))&&!req.signal.aborted);
    const raw=await body(req,AbortSignal.any([req.signal,AbortSignal.timeout(16000)]));
    check(matches(signature,sign(config.secret,label('request'),raw)));
    const {time,entries}=inventory(raw,config);
    if(config.packed)check(typeof io.readPackedPlanKV==='function'&&typeof io.preparedPart==='function');
    const fresh=()=>{
      const age=Date.now()-time;
      check(!req.signal.aborted&&!stop.signal.aborted&&age>=-1000&&age<=15000);
      return 15001-age;
    };
    const deadline=AbortSignal.timeout(fresh());
    const signal=AbortSignal.any([req.signal,stop.signal,deadline]);
    const storage=dual?euHeads(env,dual,io.inventory,entries,true,AwsClient,send,signal,fresh):commandStorage({
      PLAN_R2_ACCOUNT_ID:env.R2_ACCOUNT_ID,PLAN_R2_BUCKET:env.R2_BUCKET,
      PLAN_R2_ACCESS_KEY_ID:env.R2_ACCESS_KEY_ID,PLAN_R2_SECRET_ACCESS_KEY:env.R2_SECRET_ACCESS_KEY,
    },AwsClient,request=>{
      fresh();
      check(!deadline.aborted&&request.method==='HEAD'&&request.headers.has('if-match'));
      return send(request,{signal:AbortSignal.any([request.signal,req.signal,stop.signal,deadline])});
    });
    for(let i=0;i<entries.length;i+=4){
      fresh();
      await Promise.all(entries.slice(i,i+4).map(async entry=>{
        const [,,key,etag]=entry;
        const current=await storage.head(key,etag);
        check(current.etag===etag);
        if(config.packed){
          fresh();
          await verifyPacked(entry,io,signal);
        }
      }));
    }
    if(dual)storage.finish();
    const proof=sign(config.secret,label('checked'),raw);
    fresh();
    check(!deadline.aborted);
    return new Response(null,{status:204,headers:{...headers,'x-bt-proof':proof}});
  }catch{
    stop.abort();
    return new Response(null,{status:403,headers});
  }
}
