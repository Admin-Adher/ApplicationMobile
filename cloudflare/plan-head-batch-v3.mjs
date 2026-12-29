// A validation-only alternative when another account holds the originals.
// Only the trusted command Worker calls the operator-pinned Vercel project.
// It never receives PDF contents, reusable links, storage credentials or
// permission to send arbitrary keys. The live writer fence is still required.
import {Buffer} from 'node:buffer';
import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {id,uuid,safeKey,validTag} from './plan-photo-types-v3.mjs';

const check=x=>{if(!x)throw Error('PLAN_HEAD_BATCH');};
const hash=x=>createHash('sha256').update(x).digest('hex');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const fields=['PLAN_HEAD_BATCH_MODE','PLAN_HEAD_BATCH_SECRET','PLAN_HEAD_BATCH_PIN','PLAN_HEAD_BATCH_ORIGIN'];

export function publicationHeads(env,pilot,send){
  if(fields.every(k=>env[k]===undefined))return;
  const {org,site,baseline}=pilot;
  const {PLAN_HEAD_BATCH_SECRET:secret,PLAN_HEAD_BATCH_ORIGIN:origin,PLAN_HEAD_BATCH_PIN:pin}=env;
  check(env.PLAN_HEAD_BATCH_MODE==='active'&&uuid(org)&&uuid(baseline)&&id(site)&&
    hex(pin)&&hex(secret)&&secret!==pin&&secret!==env.PLAN_COMMAND_SECRET&&
    ![env.PLAN_READER_FINGERPRINT,env.PLAN_SYNC_FINGERPRINT].includes(hash(secret))&&
    typeof origin==='string'&&/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/.test(origin)&&
    ['PLAN_OBJECTS','PLAN_R2_ACCOUNT_ID','PLAN_R2_BUCKET','PLAN_R2_ACCESS_KEY_ID',
      'PLAN_R2_SECRET_ACCESS_KEY','PLAN_R2_JURISDICTION'].every(k=>env[k]===undefined));
  const target=origin+'/api/plan-head-batch-v3';
  const mac=(label,body)=>createHmac('sha256',secret).update(label+'\n'+body).digest('hex');
  return async (catalog,nonce)=>{
    check(typeof nonce==='string'&&/^[a-f0-9]{32}$/.test(nonce)&&
      Array.isArray(catalog)&&catalog.length>=1&&catalog.length<=100);
    const entries=catalog.map(({meta,candidate:c,prepared:p})=>{
      check(id(meta.id)&&meta.file_type==='pdf'&&c.resource_id===meta.id&&c.resource_type==='site_plans'&&
        c.organization_id===org&&c.bucket==='documents'&&c.provider==='r2'&&['ready','legacy'].includes(c.status)&&
        uuid(c.asset_id)&&p.assetId===c.asset_id&&p.version===2&&p.manifest?.store==='kv'&&
        p.manifest.version===2&&safeKey(c.object_key)&&!c.object_key.startsWith('private/plan-v2/')&&
        validTag(p.etag)&&p.manifest.binding===hash(JSON.stringify([2,org,site,meta.id,p.assetId,p.etag,1])));
      return [meta.id,c.asset_id,c.object_key,p.etag];
    }).sort(([a],[b])=>a<b?-1:a>b?1:0);
    check([0,1].every(i=>new Set(entries.map(r=>r[i])).size===entries.length)&&
      hash(JSON.stringify([1,org,site,baseline,entries]))===pin);
    const start=Date.now();
    const body=JSON.stringify([1,start,nonce,entries]);
    check(Buffer.byteLength(body)<=131072);
    const request=new Request(target,{method:'POST',body,redirect:'manual',cache:'no-store',
      signal:AbortSignal.timeout(15000),headers:{'content-type':'application/json','x-bt-signature':mac('request',body)}});
    const result=await send(request);
    if(result.body){await result.body.cancel().catch(()=>{});throw Error('PLAN_HEAD_BATCH');}
    const proof=result.headers.get('x-bt-proof');
    check(result.status===204&&!result.redirected&&(!result.url||result.url===target)&&
      !result.headers.has('location')&&hex(proof)&&timingSafeEqual(Buffer.from(proof),Buffer.from(mac('checked',body)))&&
      !request.signal.aborted&&Date.now()>=start&&Date.now()-start<=15000);
    // One-use evidence per approved plan, scoped to this publication only.
    // The independent storage freeze must be held through handover.
    const expected=new Map(entries.map(([plan,asset,key,etag])=>[plan,{asset,key,etag}]));
    return Object.freeze({async head(key,etag,plan,asset){
      const row=expected.get(plan);
      check(row&&row.asset===asset&&row.key===key&&row.etag===etag&&expected.delete(plan));
      return {etag};
    }});
  };
}
