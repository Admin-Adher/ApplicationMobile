import {createHash} from 'node:crypto';
import {AwsClient} from 'aws4fetch';
import inventory from './eu-inventory.json';
import {euEnabled} from './eu-replica';

type AuthorizedPdf = {
  org:string;site:string;id:string;assetId:string;key:string;ref:string;revision:unknown;
};
const invalid=():never=>{throw Error('PLAN_PDF_EU')};
const hex=/^[a-f0-9]{64}$/;
const container=/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');

// Only consume the server-side build output. The class bit and the key
// digest are part of the signed-off inventory, even for extensionless PDFs.
function approvedDocuments(scope:string|undefined){
  const rows:unknown=inventory;
  if(!Array.isArray(rows)||!scope||!hex.test(scope)||hash(JSON.stringify(rows))!==scope)return invalid();
  const documents=new Map<string,string>();
  let last='';
  for(const row of rows){
    if(!Array.isArray(row)||row.length!==5||typeof row[0]!=='string'||!hex.test(row[0])||row[0]<=last||
      typeof row[1]!=='string'||!hex.test(row[1])||!Number.isSafeInteger(row[2])||row[2]<=0||
      typeof row[3]!=='string'||!/^[a-f0-9]{32}$/.test(row[3])||typeof row[4]!=='boolean')return invalid();
    last=row[0];
    if(row[4])documents.set(last,row[3]+':'+row[2]);
  }
  if(!documents.size)return invalid();
  return documents;
}

// Private, read-only inventory. Pin a tuple approved after verifying the
// copy. No prefix, filename, PDF extension or client flag selects a bucket.
export function pdfPin(account:string,bucket:string,p:AuthorizedPdf){
  if(typeof p.revision!=='string'||!hex.test(p.revision))return invalid();
  return createHash('sha256').update(JSON.stringify([1,account,bucket,p.org,p.site,p.id,
    p.assetId,p.key,p.ref,p.revision])).digest('hex');
}

export function euPdfReader(env=process.env){
  if(!env.PLAN_PDF_EU_MODE||env.PLAN_PDF_EU_MODE==='off')return;
  const shared=env.PLAN_PDF_EU_MODE==='inventory-v1';
  const raw=env.PLAN_PDF_EU_INDEX;
  const [account='',bucket='',accessKeyId='',secretAccessKey='']=shared?
    [env.BT_EU_ACCOUNT,env.BT_EU_PLANS,env.BT_EU_ACCESS_KEY_ID,env.BT_EU_SECRET_ACCESS_KEY]:
    [env.PLAN_PDF_EU_ACCOUNT,env.PLAN_PDF_EU_BUCKET,env.PLAN_PDF_EU_ACCESS_KEY,env.PLAN_PDF_EU_SECRET];
  if(shared&&(!euEnabled('web',env)||!container.test(env.BT_EU_MEDIA??'')||env.BT_EU_MEDIA===bucket||
    !/^[a-f0-9]{32}$/.test(accessKeyId)||!hex.test(secretAccessKey)||
    [env.PLAN_PDF_EU_ACCOUNT,env.PLAN_PDF_EU_BUCKET,env.PLAN_PDF_EU_ACCESS_KEY,env.PLAN_PDF_EU_SECRET]
      .some(value=>value!==undefined)))return invalid();
  if((!shared&&env.PLAN_PDF_EU_MODE!=='active')||!/^[a-f0-9]{32}$/.test(account)||account===env.R2_ACCOUNT_ID||
    !container.test(bucket)||!raw||raw.length>60000||
    !/^[a-zA-Z0-9]{16,64}$/.test(accessKeyId)||accessKeyId===env.R2_ACCESS_KEY_ID||
    !/^[a-zA-Z0-9+/=_-]{32,128}$/.test(secretAccessKey)||secretAccessKey===env.R2_SECRET_ACCESS_KEY)return invalid();
  const pins=new Map<string,{etag:string;size:string}>();
  for(const entry of raw.split(',')){
    const parts=entry.split(':'),[pin,etag,size]=parts;
    if(parts.length!==3||!hex.test(pin)||pins.has(pin)||!/^[a-f0-9]{32}$/.test(etag)||
      !/^[1-9]\d{0,9}$/.test(size))return invalid();
    pins.set(pin,{etag,size});
  }
  const documents=shared?approvedDocuments(env.BT_EU_SCOPE_PIN):undefined;
  if(documents&&documents.size!==pins.size)return invalid();
  const host=account+'.eu.r2.cloudflarestorage.com';
  const client=new AwsClient({accessKeyId,secretAccessKey,service:'s3',region:'auto',retries:0});
  return async(p:AuthorizedPdf,ttl:number,signal:AbortSignal)=>{
    const expected=pins.get(pdfPin(account,bucket,p));
    // The full inventory profile never falls back to the old signing key.
    if(!expected)return documents?invalid():undefined;
    if(documents&&documents.get(hash(p.key))!==expected.etag+':'+expected.size)return invalid();
    if(!Number.isInteger(ttl)||ttl<60||ttl>180||/[\\?#\x00-\x1f\x7f]/.test(p.key)||
      p.key.split('/').some(s=>!s||s==='.'||s==='..'))return invalid();
    const url=new URL('https://'+host+'/'+bucket+'/'+p.key.split('/').map(encodeURIComponent).join('/'));
    const tag='"'+expected.etag+'"';
    signal.throwIfAborted();
    const check=await client.sign(url.href,{method:'HEAD',headers:{'if-match':tag},aws:{allHeaders:true}});
    const r=await fetch(check,{signal,credentials:'omit',cache:'no-store',redirect:'error'});
    if(r.status!==200||r.redirected||r.headers.get('etag')!==tag||r.headers.get('content-length')!==expected.size||
      r.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/pdf'||
      r.headers.has('content-encoding'))return invalid();
    // The storage fence must remain active until all issued URLs expire.
    signal.throwIfAborted();
    url.searchParams.set('X-Amz-Expires',String(ttl));
    const signed=await client.sign(url.href,{method:'GET',aws:{signQuery:true}});
    return {host,url:signed.url,expiresIn:ttl};
  };
}
