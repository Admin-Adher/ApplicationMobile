// One protected preview build only. No route, file output, source download,
// write or customer-specific configuration. The operator pins the exact
// build, scope, expiry, inventory size and independently prepared ETags.
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {commandStorage} from '../../cloudflare/plan-storage-client-v3.mjs';
import {safeKey} from '../../cloudflare/plan-photo-types-v3.mjs';

const check=x=>{if(!x)throw Error('PLAN_HEADS');};
const digest=x=>createHash('sha256').update(x).digest('hex');
const id=x=>typeof x==='string'&&/^[a-zA-Z0-9_.:-]{1,255}$/.test(x);
const key=x=>safeKey(x)&&!x.startsWith('private/plan-v2/');
const encode=x=>x.split('/').map(s=>encodeURIComponent(s).replace(/[!'()*]/g,
  c=>'%'+c.charCodeAt(0).toString(16).toUpperCase())).join('/');

export async function inspectPlanHeads(env,argv,{AwsClient,send,stage=()=>{}}){
  const [expires,count,expected,pin,mode]=argv;
  const batch=mode==='batch'&&argv.length===5;
  const {PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site,VERCEL_GIT_COMMIT_SHA:sha}=env;
  const base=(env.NEXT_PUBLIC_SUPABASE_URL||'').trim();
  const live=()=>check(Number(expires)>Date.now()&&Number(expires)<=Date.now()+3600000);
  check((argv.length===4||batch)&&env.VERCEL==='1'&&env.VERCEL_ENV==='preview'&&!env.NODE_DEBUG&&
    (!env.VERCEL_TARGET_ENV||env.VERCEL_TARGET_ENV==='preview')&&/^[a-f0-9]{40}$/.test(sha)&&
    id(org)&&id(site)&&/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(base)&&
    /^[1-9]\d{0,2}$/.test(count)&&Number(count)<=100&&/^[a-f0-9]{64}$/.test(expected)&&
    digest([sha,org,site,base,expires,count,expected,...(batch?[mode]:[])].join('\n'))===pin);
  live();
  const svc=env.SUPABASE_SERVICE_ROLE_KEY;
  const account=env.R2_ACCOUNT_ID,bucket=env.R2_BUCKET;
  check(svc&&/^[a-f0-9]{32}$/.test(account)&&/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)&&
    env.R2_ACCESS_KEY_ID&&env.R2_SECRET_ACCESS_KEY);
  const timeout=AbortSignal.timeout(Math.min(60000,Number(expires)-Date.now()));
  async function rows(table,fields){
    live();
    stage(table);
    const url=new URL(base+'/rest/v1/'+table);
    url.search=new URLSearchParams({...fields,organization_id:'eq.'+org,limit:'101'}).toString();
    const r=await send(url,{method:'GET',redirect:'error',cache:'no-store',signal:timeout,
      headers:{apikey:svc,authorization:'Bearer '+svc,prefer:'count=exact'}});
    check(r.status===200&&!r.redirected&&r.headers.get('content-range')?.split('/')[1]===count);
    const data=await r.json();
    check(Array.isArray(data)&&data.length===Number(count));
    return data;
  }
  const plans=await rows('site_plans',{select:'id,uri',chantier_id:'eq.'+site,
    file_type:'eq.pdf',deleted_at:'is.null',file_deleted_at:'is.null',
    replaced_by_plan_id:'is.null',or:'(is_latest_revision.is.null,is_latest_revision.eq.true)'});
  const ids=plans.map(p=>p.id);
  check(ids.every(id)&&new Set(ids).size===plans.length);
  const links=await rows('tenant_media_links',{select:'resource_id,asset_id,slot',
    resource_type:'eq.site_plans',resource_id:'in.('+ids.join(',')+')'});
  const assets=links.map(x=>x.asset_id);
  check(assets.every(id)&&new Set(assets).size===plans.length&&
    links.every(x=>['uri','auto'].includes(x.slot)&&ids.includes(x.resource_id))&&
    new Set(links.map(x=>x.resource_id)).size===plans.length);
  const objects=await rows('tenant_media_objects',{select:'id,object_key,legacy_url',provider:'eq.r2',
    id:'in.('+assets.join(',')+')',bucket:'eq.documents',status:'in.(ready,legacy)',deleted_at:'is.null'});
  check(new Set(objects.map(o=>o.id)).size===plans.length);
  for(const o of objects){
    const link=links.find(x=>x.asset_id===o.id);
    const uri=plans.find(p=>p.id===link?.resource_id)?.uri;
    check(link&&key(o.object_key)&&typeof uri==='string'&&uri&&
      (uri.startsWith('btmedia://')?uri==='btmedia://'+o.id:uri===o.legacy_url||uri.replace(/^\/?documents\//,'')===o.object_key));
  }
  const client=new AwsClient({accessKeyId:env.R2_ACCESS_KEY_ID,secretAccessKey:env.R2_SECRET_ACCESS_KEY,
    service:'s3',region:'auto',retries:0});
  stage('headers');
  const list=[],checks=[];
  for(let i=0;i<objects.length;i+=4){
    await Promise.all(objects.slice(i,i+4).map(async o=>{
      live();
      const url='https://'+account+'.r2.cloudflarestorage.com/'+bucket+'/'+encode(o.object_key);
      const req=await client.sign(url,{method:'HEAD',redirect:'error',cache:'no-store',signal:timeout});
      check(req.url===url&&req.method==='HEAD'&&req.redirect==='error');
      const r=await send(req);
      const etag=r.headers.get('etag');
      check(r.status===200&&!r.redirected&&!r.body&&!r.headers.has('content-range')&&
        Number(r.headers.get('content-length'))>0&&/^"[a-zA-Z0-9._-]{1,128}"$/.test(etag));
      list.push(o.id+':'+etag.slice(1,-1));
      checks.push({key:o.object_key,etag:etag.slice(1,-1),asset:o.id,
        plan:links.find(x=>x.asset_id===o.id).resource_id});
    }));
  }
  live();
  stage('versions');
  check(digest(list.sort().join(','))===expected);
  if(batch){
    // Exercise both halves in the same private build. Only conditional
    // HEADs can leave this process. No HTTP endpoint or secret is deployed.
    stage('batch');
    const {publicationHeads}=await import('../../cloudflare/plan-head-batch-v3.mjs');
    const {verifyHeadBatch}=await import('../lib/plan-head-batch-v3.mjs');
    const baseline=randomUUID(),nonce=randomBytes(16).toString('hex');
    const entries=checks.map(({plan,asset,key,etag})=>[plan,asset,key,etag])
      .sort(([a],[b])=>a<b?-1:a>b?1:0);
    const settings={PLAN_HEAD_BATCH_MODE:'active',PLAN_HEAD_BATCH_SECRET:randomBytes(32).toString('hex'),
      PLAN_HEAD_BATCH_PIN:digest(JSON.stringify([1,org,site,baseline,entries]))};
    const catalog=entries.map(([plan,asset,object_key,etag])=>({
      meta:{id:plan,file_type:'pdf'},candidate:{asset_id:asset,object_key,resource_id:plan,resource_type:'site_plans',
        organization_id:org,bucket:'documents',provider:'r2',status:'ready'},
      prepared:{assetId:asset,etag,version:2,manifest:{version:2,store:'kv',
        binding:digest(JSON.stringify([2,org,site,plan,asset,etag,1]))}}
    }));
    const remaining=new Map();
    for(const entry of entries){
      const k='https://'+account+'.r2.cloudflarestorage.com/'+bucket+'/'+encode(entry[2])+'|"' +entry[3]+'"';
      remaining.set(k,(remaining.get(k)??0)+1);
    }
    const server={...settings,PLAN_HEAD_BATCH_BASELINE:baseline,PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site,
      R2_ACCESS_KEY_ID:env.R2_ACCESS_KEY_ID,R2_SECRET_ACCESS_KEY:env.R2_SECRET_ACCESS_KEY,
      R2_ACCOUNT_ID:account,R2_BUCKET:bucket};
    const checkHeads=publicationHeads({...settings,PLAN_HEAD_BATCH_ORIGIN:'https://fixture.vercel.app'},
      {org,site,baseline},req=>verifyHeadBatch(req,server,{AwsClient,send(request,options){
        live();
        const key=request.url+'|'+request.headers.get('if-match'),left=remaining.get(key);
        check(request.method==='HEAD'&&request.redirect==='manual'&&left>0);
        if(left===1)remaining.delete(key);else remaining.set(key,left-1);
        return send(request,{signal:AbortSignal.any([options.signal,timeout])});
      }}));
    const start=Date.now();
    const verified=await checkHeads(catalog,nonce);
    for(const [plan,asset,key,etag] of entries)check((await verified.head(key,etag,plan,asset)).etag===etag);
    check(!remaining.size);
    live();
    return {verified:entries.length,batchMs:Date.now()-start};
  }
  // Replay only the verified set through the production adapter in this
  // preview process. No Worker deployment or credential transfer occurs.
  stage('conditional');
  const storage=commandStorage({
    PLAN_R2_ACCOUNT_ID:account,PLAN_R2_BUCKET:bucket,
    PLAN_R2_ACCESS_KEY_ID:env.R2_ACCESS_KEY_ID,PLAN_R2_SECRET_ACCESS_KEY:env.R2_SECRET_ACCESS_KEY,
  },AwsClient,request=>{
    live();
    check(request.method==='HEAD'&&request.headers.has('if-match'));
    return send(request,{signal:AbortSignal.any([request.signal,timeout])});
  });
  for(let i=0;i<checks.length;i+=4){
    await Promise.all(checks.slice(i,i+4).map(async item=>{
      const current=await storage.head(item.key,item.etag);
      check(current.etag===item.etag);
    }));
  }
  live();
  return {verified:list.length};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  let step='scope';
  try{
    const {AwsClient}=await import('aws4fetch');
    const config=JSON.parse(readFileSync(new URL('../vercel.json',import.meta.url),'utf8'));
    const env={...process.env,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL||config.env?.NEXT_PUBLIC_SUPABASE_URL};
    const result=await inspectPlanHeads(env,process.argv.slice(2),{AwsClient,send:fetch,stage:s=>{step=s;}});
    if(result.batchMs!==undefined)console.log('[plan-heads] batch-ms',result.batchMs);
    console.log('[plan-heads] verified',result.verified);
    console.log('[plan-heads] conditional',result.verified);
  }catch{console.log('[plan-heads] unavailable',step);process.exitCode=1;}
}
