// Verify the live common presigner at the reviewed origin without asking
// it for a URL, a key, a destination or any business mutation.
import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {dualStorage,dualDocuments} from './plan-exclusion-storage-v3.dual.mjs';
import {jobHoldOrigin} from './plan-exclusion-jobs-v3.mjs';
import {id,uuid} from './plan-photo-types-v3.mjs';
const path='/api/cron/plan-upload-hold';
const check=v=>{if(!v)throw Error('PLAN_STORAGE_CLOSED');};
const key=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const valid=(proof,expected)=>key(proof)&&timingSafeEqual(Buffer.from(proof),Buffer.from(expected));
function sign(env,{org,site,baseline},account,bucket,pin,nonce,time,dual){
  const secret=env.PLAN_STORAGE_UPLOAD_SECRET;
  check(env.PLAN_STORAGE_UPLOAD_MODE==='source-seal-v1'&&key(secret)&&key(pin)&&
    !Object.keys(env).some(k=>k!=='PLAN_STORAGE_UPLOAD_SECRET'&&env[k]===secret)&&
    uuid(org)&&id(site)&&uuid(baseline)&&typeof account==='string'&&/^[a-f0-9]{32}$/.test(account)&&
    typeof bucket==='string'&&/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)&&
    typeof nonce==='string'&&/^[a-f0-9]{32}$/.test(nonce)&&
    typeof time==='string'&&/^[0-9]{13}$/.test(time)&&Math.abs(Date.now()-Number(time))<=5000);
  return verb=>createHmac('sha256',Buffer.from(secret,'hex'))
    .update(JSON.stringify([dual?'dual-presign-v1':'source-seal-v1',verb,path,org,site,baseline,
      account,bucket,pin,600,nonce,time,...(dual?[dual.pin]:[])])).digest('hex');
}
export async function inspectUploadGuard(request,env,readPin,inventory){
  const reply=(status,extra={})=>new Response(null,{status,headers:{'cache-control':'private, no-store',...extra}});
  if(env.PLAN_STORAGE_UPLOAD_MODE!=='source-seal-v1')return reply(404);
  try{
    const url=new URL(request.url);
    check(jobHoldOrigin(url.origin)&&request.url===url.origin+path&&request.method==='POST'&&
      (request.headers.get('content-length')??'0')==='0'&&!request.bodyUsed&&!request.signal.aborted);
    if(request.body){
      const reader=request.body.getReader();
      try{check((await reader.read()).done);}finally{await reader.cancel().catch(()=>{});}
    }
    const dual=dualStorage(env,'server'),pin=readPin();
    if(dual){
      check(pin===env.PLAN_SOURCE_R2_PIN);
      dualDocuments(env,dual,inventory);
    }
    const mac=sign(env,{org:env.PLAN_READER_V3_ORG,site:env.PLAN_READER_V3_SITE,baseline:env.PLAN_HEAD_BATCH_BASELINE},
      env.R2_ACCOUNT_ID,env.R2_BUCKET,pin,request.headers.get('x-upload-nonce'),request.headers.get('x-upload-time'),dual);
    check(valid(request.headers.get('x-upload-proof'),mac('POST')));
    return reply(204,{'x-upload-ack':mac('ACK')});
  }catch{return reply(403);}
}

export async function probeUploads(env,scope,send){
  const origin=env.PLAN_STORAGE_UPLOAD_ORIGIN;
  const dual=dualStorage(env,'driver');
  check(jobHoldOrigin(origin)&&(dual||env.PLAN_R2_JURISDICTION===undefined));
  const nonce=randomBytes(16).toString('hex'),time=String(Date.now());
  const mac=sign(env,scope,dual?dual.writer:env.PLAN_R2_ACCOUNT_ID,dual?dual.old:env.PLAN_R2_BUCKET,
    env.PLAN_SOURCE_R2_PIN,nonce,time,dual);
  const req=new Request(origin+path,{method:'POST',redirect:'manual',cache:'no-store',credentials:'omit',
    signal:AbortSignal.timeout(2000),headers:{'x-upload-time':time,'x-upload-nonce':nonce,'x-upload-proof':mac('POST')}});
  const response=await send(req);
  try{
    check(dualStorage(env,'driver')?.pin===dual?.pin&&origin===env.PLAN_STORAGE_UPLOAD_ORIGIN&&
      response.status===204&&!response.redirected&&(!response.url||response.url===req.url)&&
      !response.headers.has('location')&&!response.body&&!req.signal.aborted&&
      valid(response.headers.get('x-upload-ack'),mac('ACK'))&&Math.abs(Date.now()-Number(time))<=5000);
  }finally{await response.body?.cancel().catch(()=>{});}
}
