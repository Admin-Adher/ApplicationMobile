import {boundedRead} from '../../../lib/bounded-read';
import {authenticateRequest,createServiceClient,enforcePrivateMediaClient} from '../../../lib/server-auth';
import {openScope} from '../../../lib/copilot-scope';
import {checkRateLimit} from '../../../lib/rateLimit';
import {CopilotError} from '../../../lib/copilot-input';
import {r2Client} from '../../../lib/r2-signing';
import {isR2Configured} from '../../../lib/r2';
import {parseProfile,profileKey,exchange} from '../../../lib/volume-profile';

export const dynamic='force-dynamic';
export const maxDuration=30;

function result(status:number,mask?:number){
  return Response.json(mask===undefined?{}:{mask},{status,headers:{
    'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
  }});
}

async function body(request:Request){
  if(request.headers.get('content-type')?.split(';')[0]!=='application/json')return;
  const reader=request.body?.getReader();
  if(!reader)return;
  const chunks:Uint8Array[]=[];
  let size=0;
  try{
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      size+=value.length;
      if(size>2048){await reader.cancel();return;}
      chunks.push(value);
    }
    return parseProfile(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  }catch{return;}
}

// Separate from drawings and training data. The caller cannot select a
// storage key or another person's preferences. A preview never shares a
// namespace with production, even when both point at the same store.
export async function POST(request:Request){
  const started=Date.now();
  // Only phase names, timing and transport status. Never record the
  // request, a key, a profile value, an exception or an identity.
  let phase='authorization',status=0;
  let authorizedMs=0;
  try{
    // Bound the *entire* read before touching storage. A stalled membership
    // check must not consume the full function lifetime or authorize a late write.
    const grant=await boundedRead(async signal=>{
      const change=await body(request);
      signal.throwIfAborted();
      if(!change)return result(400);
      const client=createServiceClient(signal);
      if(!client)return result(503);
      const auth=await authenticateRequest(request,client,{
        reportUnavailable:true,checkMediaClient:true,combineMediaChecks:true,
      });
      signal.throwIfAborted();
      if(!auth)return result(401);
      const gate=auth.mediaGate??await enforcePrivateMediaClient(request,auth.supabase);
      if(!gate.allowed)return result(gate.status??403);
      if(auth.authority.userId!==change.owner)return result(403);
      if(!checkRateLimit('volume-profile:'+auth.authority.userId,45,60000).allowed)return result(429);
      signal.throwIfAborted();
      const scope=await openScope(auth,{task:'plan',projectId:change.projectId,lang:'fr'});
      signal.throwIfAborted();
      return {change,scope,auth};
    },{signal:request.signal,timeoutMs:8000,retries:0});
    if(grant instanceof Response)return grant;
    authorizedMs=Date.now()-started;
    phase='configuration';
    const {change,scope,auth}=grant;
    const account=process.env.R2_ACCOUNT_ID?.trim(),bucket=process.env.R2_BUCKET?.trim();
    if(!isR2Configured()||!account||!bucket||!/^[a-f0-9]{32}$/i.test(account)||!/^[a-z0-9-]{3,63}$/.test(bucket))return result(503);
    if(process.env.VERCEL_ENV==='preview'&&!process.env.VERCEL_GIT_COMMIT_REF?.trim())return result(503);
    const environment=process.env.VERCEL_ENV==='production'?'production':
      process.env.VERCEL_ENV==='preview'?'preview/'+process.env.VERCEL_GIT_COMMIT_REF:'local';
    const key=profileKey(environment,scope.org,auth.authority.userId,change);
    const url='https://'+account+'.r2.cloudflarestorage.com/'+bucket+'/'+key;
    const client=r2Client();
    // Bound the entire exchange, including signing, reading the two bytes
    // and cancelling unused bodies. A stalled transport may ignore abort.
    // Leave room inside the reader's deadline. Never retry a timed-out PUT.
    const readOnly=!change.add&&!change.remove;
    const remaining=Math.min(6000,(readOnly?9500:15000)-(Date.now()-started));
    if(remaining<=0)return result(503);
    const deadline=new AbortController();
    const signal=AbortSignal.any([request.signal,deadline.signal]);
    signal.throwIfAborted();
    const timer=setTimeout(()=>deadline.abort(),remaining);
    let cancel!:()=>void;
    const cancelled=new Promise<never>((_,reject)=>{
      cancel=()=>reject(Error('STORAGE_ABORT'));
      signal.addEventListener('abort',cancel,{once:true});
    });
    try{
      const latest=exchange(change,async args=>{
        signal.throwIfAborted();
        phase='sign';status=0;
        const signed=await client.sign(url,{...args,signal,redirect:'error',cache:'no-store'});
        signal.throwIfAborted();
        phase='storage';
        const response=await fetch(signed,{signal,redirect:'error',cache:'no-store'});
        status=response.status;phase='response';
        return response;
      });
      const mask=await Promise.race([latest,cancelled]);
      signal.throwIfAborted();
      phase='complete';
      return result(200,mask);
    }finally{
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
    }
  }catch(e){
    return result(e instanceof CopilotError&&e.code==='FORBIDDEN'?403:503);
  }finally{
    if(process.env.VERCEL_ENV==='preview'){
      console.info('volume-checks',phase,'transport',status,'auth-ms',authorizedMs,'total-ms',Date.now()-started);
    }
  }
}
