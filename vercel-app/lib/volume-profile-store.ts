import {isR2Configured} from './r2';
import {r2Client} from './r2-signing';
import {profileKey,type ProfileChange} from './volume-profile';

// Server only. The caller must have already checked the live account,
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
