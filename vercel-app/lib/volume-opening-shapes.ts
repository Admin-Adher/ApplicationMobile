import {createHash} from 'node:crypto';
import {boundedRead} from './bounded-read';
import {isR2Configured} from './r2';
import {r2Client} from './r2-signing';
import {community} from './volume-community';
import type {StoreCall} from './volume-profile';

// Use exactly the same private object as the contribution endpoint. The
// caller never selects a URL, a deployment or another branch's data.
export function shapeStore(signal:AbortSignal):StoreCall{
  signal.throwIfAborted();
  const account=process.env.R2_ACCOUNT_ID?.trim(),bucket=process.env.R2_BUCKET?.trim();
  if(!isR2Configured()||!account||!bucket||!/^[a-f0-9]{32}$/i.test(account)||!/^[a-z0-9-]{3,63}$/.test(bucket))
    throw Error('STORAGE');
  const environment=process.env.VERCEL_ENV;
  const branch=process.env.VERCEL_GIT_COMMIT_REF?.trim();
  if(environment==='preview'&&!branch)throw Error('STORAGE');
  const name=environment==='production'?'production':environment==='preview'?'preview/'+branch:'local';
  const key=createHash('sha256').update('volume-community-v1/'+name).digest('hex');
  const url='https://'+account+'.r2.cloudflarestorage.com/'+bucket+'/private/volume-shapes-v1/'+key+'.json';
  const client=r2Client();
  const options={signal,redirect:'error',cache:'no-store'} as const;
  return async args=>{
    signal.throwIfAborted();
    const signed=await client.sign(url,{...args,...options});
    signal.throwIfAborted();
    if(signed.method!==args.method)throw Error('STORAGE');
    const response=await fetch(signed,options);
    if(signal.aborted){
      void response.body?.cancel().catch(()=>{});
      signal.throwIfAborted();
    }
    return response;
  };
}

// Only after the caller has verified the current plan grant and read quota.
// No learning or cleanup writes are allowed on this optional opening path.
export async function openingShapes(owner:string,projectId:string,org:string,signal:AbortSignal){
  if(signal.aborted)return;
  const started=performance.now();
  try{
    const {models,contributed}=await boundedRead(active=>{
      const store=shapeStore(active);
      return community({owner,projectId,action:'read'},org,args=>{
        if(args.method!=='GET')throw Error('READ_ONLY');
        return store({method:'GET',headers:{'Accept-Encoding':'identity'}});
      });
    },{signal,timeoutMs:600,retries:0});
    if(!signal.aborted&&performance.now()-started<=600)return {models,contributed};
  }catch{return;}
}
