// Private command Worker only. No caller-supplied host, method or headers.
// The publisher validates the manifest and reads the body under its exact
// byte budget and SHA-256 digest before decoding the prepared page.
import {safeKey,validTag} from './plan-photo-types-v3.mjs';

const check=ok=>{if(!ok)throw Error('PLAN_STORAGE');};
const fields=['PLAN_R2_ACCOUNT_ID','PLAN_R2_BUCKET','PLAN_R2_ACCESS_KEY_ID','PLAN_R2_SECRET_ACCESS_KEY'];
const hex32=s=>typeof s==='string'&&/^[a-f0-9]{32}$/.test(s);
const layer=/^private\/plan-v2\/[a-f0-9]{8}(?:-[a-f0-9]{4})-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\/(image\.jpg|geometry\.json\.gz|detail\.json\.gz)$/;
const encode=key=>key.split('/').map(s=>encodeURIComponent(s).replace(/[!'()*]/g,
  c=>'%'+c.charCodeAt(0).toString(16).toUpperCase())).join('/');

export function commandStorage(env,AwsClient,send){
  const local=env.PLAN_OBJECTS;
  const jurisdiction=env.PLAN_R2_JURISDICTION;
  if(!fields.some(k=>env[k]!==undefined)){
    check(jurisdiction===undefined&&typeof local?.get==='function'&&typeof local.head==='function');
    return {head:key=>local.head(key),get:key=>local.get(key)};
  }
  const [account,bucket,accessKeyId,secretAccessKey]=fields.map(k=>env[k]);
  check((jurisdiction===undefined||jurisdiction==='eu')&&
    local===undefined&&typeof AwsClient==='function'&&typeof send==='function'&&
    hex32(account)&&hex32(accessKeyId)&&typeof secretAccessKey==='string'&&
    /^[a-f0-9]{64}$/.test(secretAccessKey)&&secretAccessKey!==env.PLAN_COMMAND_SECRET&&
    typeof bucket==='string'&&/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket));
  const client=new AwsClient({accessKeyId,secretAccessKey,service:'s3',region:'auto',retries:0});
  // Keep the destination fixed before signing. An EU miss must never
  // retry against a bucket of the same name outside the jurisdiction.
  const host=account+(jurisdiction==='eu'?'.eu':'')+'.r2.cloudflarestorage.com';
  const base='https://'+host+'/'+bucket+'/';
  async function read(method,key,headers,size){
    const target=base+encode(key);
    const request=await client.sign(target,{method,headers,redirect:'manual',cache:'no-store',
      signal:AbortSignal.timeout(6000)});
    check(request.url===target&&request.method===method&&request.redirect==='manual'&&
      request.headers.get('authorization')?.startsWith('AWS4-HMAC-SHA256 Credential='+accessKeyId+'/'));
    const res=await send(request);
    try{
      const h=res.headers,length=h.get('content-length'),etag=h.get('etag');
      check(res.status===200&&!res.redirected&&(!res.url||res.url===target)&&
        !h.has('location')&&!h.has('content-range')&&!h.has('content-encoding')&&
        /^[1-9]\d*$/.test(length)&&Number.isSafeInteger(Number(length))&&
        etag?.startsWith('"')&&etag.endsWith('"')&&validTag(etag.slice(1,-1)));
      if(method==='HEAD'){
        check(!res.body&&etag===headers['if-match']);
        return {etag:etag.slice(1,-1)};
      }
      check(res.body&&Number(length)===size);
      return {body:res.body};
    }catch(error){await res.body?.cancel().catch(()=>{});throw error;}
  }
  return Object.freeze({
    async head(key,etag){
      check(safeKey(key)&&!key.startsWith('private/plan-v2/')&&validTag(etag));
      return read('HEAD',key,{'if-match':'"'+etag+'"'});
    },
    async get(key,size){
      check(typeof key==='string'&&layer.test(key)&&Number.isSafeInteger(size)&&size>0&&
        size<=(key.endsWith('.jpg')?1050000:2000000));
      return read('GET',key,{},size);
    },
  });
}
