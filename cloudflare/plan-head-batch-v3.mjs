// A validation-only alternative when another account holds the originals.
// Only the trusted command Worker calls the operator-pinned Vercel project.
// It never receives PDF contents, reusable links, storage credentials or
// permission to send arbitrary keys. The live writer fence is still required.
import {dualStorage} from './plan-exclusion-storage-v3.dual.mjs';
import {Buffer} from 'node:buffer';
import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {id,uuid,safeKey,validTag} from './plan-photo-types-v3.mjs';
import {layerTuple,checkLayers} from './plan-batch-layers-v3.mjs';

const check=x=>{if(!x)throw Error('PLAN_HEAD_BATCH');};
const hash=x=>createHash('sha256').update(x).digest('hex');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const fields=['PLAN_HEAD_BATCH_MODE','PLAN_HEAD_BATCH_SECRET','PLAN_HEAD_BATCH_PIN','PLAN_HEAD_BATCH_ORIGIN',
  'PLAN_HEAD_BATCH_LAYERS'];
const proofs=new WeakMap();

// Only this module can issue a receipt, after checking the response MAC.
// Never synthesize a file or let an injected flag grant an exemption.
export function consumeLayerProof(receipt,catalog,{org,site,baseline},nonce){
  const proof=proofs.get(receipt);
  if(!proof)return false;
  proofs.delete(receipt);
  check(proof.org===org&&proof.site===site&&proof.baseline===baseline&&proof.nonce===nonce&&
    Date.now()>=proof.start&&Date.now()-proof.start<=15000&&Array.isArray(catalog)&&
    catalog.length===proof.rows.size);
  // Every expected primitive was authenticated and validated before send.
  // Compare those exact values, including the binding, without hashing the
  // same inputs again. The private index is consumed even on a mismatch.
  for(const {meta,candidate:c,prepared:p} of catalog){
    const row=proof.rows.get(meta.id);
    check(row&&proof.rows.delete(meta.id));
    const [plan,asset,key,etag,expected]=row.entry;
    check(meta.id===plan&&meta.file_type==='pdf'&&c.resource_id===plan&&c.resource_type==='site_plans'&&
      c.organization_id===org&&c.bucket==='documents'&&c.provider==='r2'&&c.status===row.status&&
      c.asset_id===asset&&p.assetId===asset&&p.version===2&&c.object_key===key&&p.etag===etag);
    // layerTuple rechecks exact object shapes, including nested fingerprints.
    const current=layerTuple(p.manifest);
    for(let i=0;i<4;i++)check(current[i]===expected[i]);
    for(let i=4;i<7;i++)check(current[i][0]===expected[i][0]&&current[i][1]===expected[i][1]);
  }
  check(proof.rows.size===0&&Date.now()>=proof.start&&Date.now()-proof.start<=15000);
  return true;
}

function inventory(catalog,org,site,rows){
  check(Array.isArray(catalog)&&catalog.length>=1&&catalog.length<=100);
  const assets=new Set(),groups=new Set(),plans=new Set();
  const entries=catalog.map(({meta,candidate:c,prepared:p})=>{
    check(id(meta.id)&&meta.file_type==='pdf'&&c.resource_id===meta.id&&c.resource_type==='site_plans'&&
      c.organization_id===org&&c.bucket==='documents'&&c.provider==='r2'&&['ready','legacy'].includes(c.status)&&
      uuid(c.asset_id)&&p.assetId===c.asset_id&&p.version===2&&p.manifest?.store==='kv'&&
      p.manifest.version===2&&safeKey(c.object_key)&&!c.object_key.startsWith('private/plan-v2/')&&validTag(p.etag));
    const entry=[meta.id,c.asset_id,c.object_key,p.etag];
    check(!plans.has(meta.id)&&!assets.has(c.asset_id));
    plans.add(meta.id);
    assets.add(c.asset_id);
    if(rows){
      const tuple=layerTuple(p.manifest);
      checkLayers(tuple,org,site,meta.id,p.assetId,p.etag);
      check(!groups.has(tuple[2]));
      groups.add(tuple[2]);
      // Tuples and entries contain only detached primitives and fresh
      // arrays. No part of this snapshot aliases the mutable D1 catalog.
      for(let i=4;i<7;i++)Object.freeze(tuple[i]);
      Object.freeze(tuple);
      entry.push(tuple);
      rows.set(meta.id,Object.freeze({entry:Object.freeze(entry),status:c.status}));
    }else check(p.manifest.binding===hash(JSON.stringify([2,org,site,meta.id,p.assetId,p.etag,1])));
    return entry;
  });
  check(plans.size===catalog.length);
  return entries.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
}

export function publicationHeads(env,pilot,send){
  const dual=dualStorage(env,'publisher');
  if(!dual&&fields.every(k=>env[k]===undefined))return;
  const {org,site,baseline}=pilot;
  const packed=env.PLAN_HEAD_BATCH_LAYERS==='packed-v1',version=packed?2:1;
  check(env.PLAN_HEAD_BATCH_LAYERS===undefined||packed&&env.PLAN_KV_LAYOUT==='packed-v1');
  const {PLAN_HEAD_BATCH_SECRET:secret,PLAN_HEAD_BATCH_ORIGIN:origin,PLAN_HEAD_BATCH_PIN:pin}=env;
  check(env.PLAN_HEAD_BATCH_MODE==='active'&&uuid(org)&&uuid(baseline)&&id(site)&&
    hex(pin)&&hex(secret)&&secret!==pin&&secret!==env.PLAN_COMMAND_SECRET&&
    ![env.PLAN_READER_FINGERPRINT,env.PLAN_SYNC_FINGERPRINT].includes(hash(secret))&&
    typeof origin==='string'&&/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/.test(origin)&&
    ['PLAN_OBJECTS','PLAN_R2_ACCOUNT_ID','PLAN_R2_BUCKET','PLAN_R2_ACCESS_KEY_ID',
      'PLAN_R2_SECRET_ACCESS_KEY','PLAN_R2_JURISDICTION'].every(k=>env[k]===undefined));
  const target=origin+'/api/plan-head-batch-v3';
  const mac=(label,body)=>createHmac('sha256',secret).update((dual?'eu-publish-v1:'+dual.pin+':':'')+label+'\n').update(body).digest('hex');
  const prefix=JSON.stringify([version,org,site,baseline]).slice(0,-1)+',';
  return async (catalog,nonce)=>{
    check(typeof nonce==='string'&&/^[a-f0-9]{32}$/.test(nonce)&&
      Array.isArray(catalog)&&catalog.length>=1&&catalog.length<=100);
    const rows=packed?new Map():undefined;
    const entries=inventory(catalog,org,site,rows);
    // Pin and wire body have the same canonical entries array. Encode it
    // exactly once and use the exact request bytes for both MACs.
    const encoded=JSON.stringify(entries);
    check(createHash('sha256').update(prefix).update(encoded).update(']').digest('hex')===pin);
    const start=Date.now();
    const body=Buffer.from(JSON.stringify([version,start,nonce]).slice(0,-1)+','+encoded+
      (packed?','+JSON.stringify(pin)+']':']'));
    check(body.length<=131072);
    const request=new Request(target,{method:'POST',body,redirect:'manual',cache:'no-store',
      signal:AbortSignal.timeout(15000),headers:{'content-type':'application/json','x-bt-signature':mac('request',body)}});
    const result=await send(request);
    if(result.body){await result.body.cancel().catch(()=>{});throw Error('PLAN_HEAD_BATCH');}
    const proof=result.headers.get('x-bt-proof');
    check(dualStorage(env,'publisher')?.pin===dual?.pin&&result.status===204&&!result.redirected&&(!result.url||result.url===target)&&
      !result.headers.has('location')&&hex(proof)&&timingSafeEqual(Buffer.from(proof),Buffer.from(mac('checked',body)))&&
      !request.signal.aborted&&Date.now()>=start&&Date.now()-start<=15000);
    if(packed){
      const receipt=Object.freeze({});
      proofs.set(receipt,{org,site,baseline,nonce,start,rows});
      return receipt;
    }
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
