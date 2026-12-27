// Operator adapter only. No route imports this module. Read and write
// credentials are used against their configured origins exclusively.
import { AwsClient } from 'aws4fetch';
import { headR2Object, getPinnedR2Photo, isR2Configured } from './r2';

type Source = { bucket:string; key:string; etag:string };
const suffix={ 'image/jpeg':'jpg','image/png':'png','image/webp':'webp' } as const;

export function createPlanPhotoCopyIO(){
  const origin=(process.env.NEXT_PUBLIC_SUPABASE_URL??process.env.EXPO_PUBLIC_SUPABASE_URL??'').trim();
  const account=process.env.R2_ACCOUNT_ID?.trim(),bucket=process.env.R2_BUCKET?.trim();
  const token=process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(origin)||!token||!isR2Configured()||
     !account||!/^[a-z0-9]+$/.test(account)||!bucket||!/^[a-z0-9][a-z0-9-]*$/.test(bucket))
    throw Error('PHOTO_COPY_CONFIG');
  const signer=new AwsClient({accessKeyId:process.env.R2_ACCESS_KEY_ID!.trim(),
    secretAccessKey:process.env.R2_SECRET_ACCESS_KEY!.trim(),service:'s3',region:'auto'});
  const options={cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'} as const;
  const validate=(key:string)=>{
    if(!/^photos\/plan-v3\/(?:[a-f0-9-]{36}\/){2}[a-f0-9]{64}\.(?:jpg|png|webp)$/.test(key))
      throw Error('PHOTO_COPY_DESTINATION');
  };
  return {
    async read(expected:string,source:Source,signal:AbortSignal){
      const {key,etag}=source;
      if(expected!==origin||source.bucket!=='photos'||!key||key.includes('://')||/[?#\\\x00-\x1f]/.test(key)||
         key.split('/').some(s=>!s||s==='.'||s==='..')||!/^[a-zA-Z0-9._-]{1,128}$/.test(etag))
        throw Error('PHOTO_COPY_SOURCE');
      const path=key.split('/').map(encodeURIComponent).join('/');
      return fetch(origin+'/storage/v1/object/authenticated/photos/'+path,{...options,signal,
        headers:{apikey:token,Authorization:'Bearer '+token,'If-Match':'"'+etag+'"'}});
    },
    head(key:string,signal:AbortSignal){
      validate(key);
      return headR2Object(key,signal);
    },
    get(key:string,etag:string,signal:AbortSignal){
      validate(key);
      return getPinnedR2Photo(key,etag,signal);
    },
    async createOnly(key:string,bytes:Uint8Array,type:keyof typeof suffix,signal:AbortSignal){
      validate(key);
      if(!Object.hasOwn(suffix,type)||!key.endsWith('.'+suffix[type])||bytes.length<12||bytes.length>4194304)
        throw Error('PHOTO_COPY_TYPE');
      const url='https://'+account+'.r2.cloudflarestorage.com/'+bucket+'/'+key;
      const request=await signer.sign(url,{method:'PUT',body:new Uint8Array(bytes),
        headers:{'If-None-Match':'*','Content-Type':type,'Cache-Control':'private, no-store'}});
      if(request.url!==url||request.headers.get('if-none-match')!=='*')throw Error('PHOTO_COPY_CONDITION');
      const response=await fetch(request,{...options,signal});
      await response.body?.cancel();
      if(response.redirected)throw Error('PHOTO_COPY_REDIRECT');
      return response.status;
    },
  };
}
