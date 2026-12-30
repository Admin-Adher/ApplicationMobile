import {createHash} from 'node:crypto';
import {AwsClient} from 'aws4fetch';
import verified from './eu-inventory.json';

// This server-only file never authorizes a request. Call only with rows the
// existing resolver has proven visible, after its per-resource checks.
type Row = Record<string,any>;
type Entry = {proof:string;bytes:number;etag:string;plan:boolean};
const sha=(value:string)=>createHash('sha256').update(value,'utf8').digest('hex');
const reject=():never=>{throw Error('EU_REPLICA_UNAVAILABLE')};
const hex=/^[a-f0-9]{64}$/;
export function euEnabled(platform?:string|null, env=process.env) {
  const client=platform?.trim().toLowerCase();
  if(client!=='web' && client!=='android')return false;
  const mode=env.BT_EU_MODE;
  if(!mode||mode==='off')return false;
  if(mode==='preview')return env.VERCEL_ENV==='preview';
  if(mode==='active'&&env.VERCEL_ENV==='production')return true;
  return reject();
}
export const revisionFields='id,organization_id,chantier_id,uri,revision_number,uploaded_at,deleted_at,file_deleted_at,replaced_by_plan_id,is_latest_revision';
function fingerprint(a:Row,plan?:Row) {
  const values=['eu1',a.organization_id,a.asset_id,a.provider,a.bucket,sha(a.object_key),a.status,
    plan?.id??'',plan?.chantier_id??'',String(plan?.revision_number??''),plan?.uploaded_at??'',
    plan?sha(plan.uri):''];
  if(values.some(v=>typeof v!=='string'||/[\r\n]/.test(v)))return reject();
  return sha(values.join('\n'));
}
function settings(env:NodeJS.ProcessEnv) {
  const {BT_EU_ACCOUNT:account='',BT_EU_PLANS:plans='',BT_EU_MEDIA:media='',
    BT_EU_ACCESS_KEY_ID:accessKeyId='',BT_EU_SECRET_ACCESS_KEY:secretAccessKey=''}=env;
  if(!/^[a-f0-9]{32}$/.test(account)||account===env.R2_ACCOUNT_ID||
    ![plans,media].every(x=>/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(x))||plans===media||
    !/^[a-f0-9]{32}$/.test(accessKeyId)||accessKeyId===env.R2_ACCESS_KEY_ID||
    !hex.test(secretAccessKey)||secretAccessKey===env.R2_SECRET_ACCESS_KEY)return reject();
  return {host:account+'.eu.r2.cloudflarestorage.com',plans,media,accessKeyId,secretAccessKey};
}
export function euReader(env:NodeJS.ProcessEnv,rows:unknown[]) {
  const {host,plans,media,accessKeyId,secretAccessKey}=settings(env);
  if(!rows.length||rows.length>2000||sha(JSON.stringify(rows))!==env.BT_EU_SCOPE_PIN)return reject();
  const index=new Map<string,Entry>();
  for(const entry of rows){
    if(!Array.isArray(entry)||entry.length!==5)return reject();
    const [key,proof,bytes,etag,plan]=entry;
    if(!hex.test(key)||index.has(key)||!hex.test(proof)||!Number.isSafeInteger(bytes)||bytes<=0||
      !/^[a-f0-9]{32}$/.test(etag)||typeof plan!=='boolean')return reject();
    index.set(key,{proof,bytes,etag,plan});
  }
  const client=new AwsClient({accessKeyId,secretAccessKey,service:'s3',region:'auto',retries:0});
  return async(a:Row,ttl:number,plan?:Row,sourceEtag?:string)=>{
    if(!['r2','supabase'].includes(a.provider)||typeof a.object_key!=='string')return;
    const key=(a.provider==='supabase'?'supabase/'+a.bucket+'/':'')+a.object_key;
    const expected=index.get(sha(key));
    if(!expected)return;
    if(!a.asset_id||!a.organization_id||!['ready','legacy'].includes(a.status)||
      !Number.isSafeInteger(ttl)||ttl<1||ttl>900||/[\\?#\x00-\x1f\x7f]/.test(key)||
      key.split('/').some(s=>!s||s==='.'||s==='..'))return reject();
    if(sourceEtag!==undefined && (!expected.plan || expected.etag!==sourceEtag))return reject();
    if(expected.plan){
      if(a.provider!=='r2'||a.bucket!=='documents'||a.resource_type!=='site_plans'||
        !plan||plan.id!==a.resource_id||plan.organization_id!==a.organization_id||
        !plan.chantier_id||!plan.uri||plan.deleted_at||plan.file_deleted_at||
        plan.replaced_by_plan_id||plan.is_latest_revision===false)return reject();
    }else if(a.bucket!=='photos'||a.resource_type==='site_plans'||plan)return reject();
    if(fingerprint(a,plan)!==expected.proof)return reject();
    const bucket=expected.plan?plans:media;
    const url=new URL('https://'+host+'/'+bucket+'/'+key.split('/').map(encodeURIComponent).join('/'));
    try {
      const match='"'+expected.etag+'"';
      const head=await client.sign(url.href,{method:'HEAD',headers:{'if-match':match},aws:{allHeaders:true}});
      const r=await fetch(head,{redirect:'error',cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(4500)});
      const type=r.headers.get('content-type')?.split(';')[0].trim().toLowerCase()||'';
      if(r.status!==200||r.redirected||r.headers.get('etag')!==match||r.headers.has('content-encoding')||
        r.headers.get('content-length')!==String(expected.bytes)||
        (expected.plan?type!=='application/pdf':!/^image\/(?:jpeg|png|webp|heic|heif|gif|avif)$/.test(type)&&type!=='application/octet-stream'))return reject();
      url.searchParams.set('X-Amz-Expires',String(ttl));
      const signed=await client.sign(url.href,{method:'GET',aws:{signQuery:true}});
      if(!isEuSignedRead(new URL(signed.url),env))return reject();
      return signed.url;
    } catch {return reject()}
  };
}
let cached:ReturnType<typeof euReader>|undefined;
export function readVerifiedReplica(asset:Row,ttl:number,plan?:Row,sourceEtag?:string) {
  cached??=euReader(process.env,verified);
  return cached(asset,ttl,plan,sourceEtag);
}
// Extra host in existing download allowlists. No arbitrary EU account,
// bucket, unsigned URLs, redirects or unbounded lifetimes.
export function isEuSignedRead(url:URL,env=process.env) {
  if(!euEnabled('web',env))return false;
  const {host,plans,media,accessKeyId}=settings(env);
  const once=(s:string)=>url.searchParams.getAll(s).length===1?url.searchParams.get(s)!:'';
  const date=once('X-Amz-Date'),ttl=once('X-Amz-Expires');
  return url.protocol==='https:'&&url.host===host&&!url.username&&!url.password&&!url.hash&&
    [plans,media].some(b=>url.pathname.startsWith('/'+b+'/')&&url.pathname.length>b.length+2)&&
    once('X-Amz-Algorithm')==='AWS4-HMAC-SHA256'&&once('X-Amz-SignedHeaders')==='host'&&
    /^\d{8}T\d{6}Z$/.test(date)&&once('X-Amz-Credential')===accessKeyId+'/'+date.slice(0,8)+'/auto/s3/aws4_request'&&
    /^[1-9]\d{0,2}$/.test(ttl)&&Number(ttl)<=900&&hex.test(once('X-Amz-Signature'));
}
