import {isR2Configured} from './r2';
import {r2Client} from './r2-signing';
import {checkRateLimit} from './rateLimit';
import {exchange,parseProfile,profileKey,validMask,type ProfileChange} from './volume-profile';

// Server only. Both entry points must have already checked the live account,
// project, media policy and active inspection scope before calling this.
export function volumeProfileStore(org:string,owner:string) {
  const account=process.env.R2_ACCOUNT_ID?.trim(),bucket=process.env.R2_BUCKET?.trim();
  if(!isR2Configured()||!account||!bucket||!/^[a-f0-9]{32}$/i.test(account)||!/^[a-z0-9-]{3,63}$/.test(bucket))return;
  if(process.env.VERCEL_ENV==='preview'&&!process.env.VERCEL_GIT_COMMIT_REF?.trim())return;
  const environment=process.env.VERCEL_ENV==='production'?'production':
    process.env.VERCEL_ENV==='preview'?'preview/'+process.env.VERCEL_GIT_COMMIT_REF:'local';
  return {
    client:r2Client(),
    url:(change:ProfileChange)=>'https://'+account+'.r2.cloudflarestorage.com/'+bucket+'/'+profileKey(environment,org,owner,change),
  };
}

// One optional snapshot for this opening. The actual family is only known
// after raster analysis. Every family uses the same account/project ACL.
// Never hold up the PDF, even if a signer or a transport ignores cancellation.
export function beginVolumeChecks(request:Request,org:string,owner:string,projectId:string) {
  if(request.signal.aborted || request.headers.get('x-buildtrack-volume-checks')!=='families-v1' ||
     request.headers.has('x-buildtrack-plan-catalog') || request.headers.has('x-buildtrack-compare'))return;
  const change=parseProfile({owner,projectId,family:'unit',add:0,remove:0});
  if(!change)return;
  const controller=new AbortController();
  const signal=AbortSignal.any([request.signal,controller.signal]);
  const budgetMs=180,started=performance.now();
  const timer=setTimeout(()=>controller.abort(),budgetMs);
  const result:{masks?:Record<ProfileChange['family'],number>;stop:()=>void}={
    stop(){clearTimeout(timer);controller.abort();},
  };
  async function read(base:ProfileChange){
    const store=volumeProfileStore(org,owner);
    if(!store)return;
    const families=['unit','collective','detached'] as const;
    // Each private GET consumes the same budget as a standalone read.
    if(!families.every(()=>checkRateLimit('volume-profile:'+owner,45,60000).allowed))return;
    const [unit,collective,detached]=await Promise.all(families.map(family=>{
      const current={...base,family};
      const url=store.url(current);
      return exchange(current,async ({method})=>{
        signal.throwIfAborted();
        if(method!=='GET')throw Error('READ_ONLY');
        const signed=await store.client.sign(url,{method,signal,redirect:'error',cache:'no-store'});
        signal.throwIfAborted();
        return fetch(signed,{signal,credentials:'omit',redirect:'error',cache:'no-store'});
      });
    }));
    if(!signal.aborted && performance.now()-started<budgetMs && [unit,collective,detached].every(validMask))
      result.masks={unit,collective,detached};
  }
  // Missing infrastructure, malformed data or denial is not an empty mask.
  // The client must then use the regular, independently authorized route.
  void read(change).catch(()=>{}).finally(result.stop);
  return result;
}
