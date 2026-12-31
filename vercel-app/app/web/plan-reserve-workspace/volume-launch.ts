import type {OnJointFile} from '../../../lib/joint-transfer';
import {splitPdf,type SplitPdfOptions} from './split-pdf';
import type { Lang } from '../../../../lib/copilot/contracts';
import type { VolumeSheet } from './volume-source';

export type VolumeRequest = Pick<VolumeSheet,'projectId'|'planId'|'version'|'revision'> & { userId:string;lang:Lang;page:number };
type PlanFile=Awaited<ReturnType<typeof import('../copilot/plan-file-client').requestPlanFile>>;
type Result={file:PlanFile}|{error:unknown};

// The server issues a joint response only after its bearer-visible drawing
// and media registry agree. Match the exact local upload, including older
// references that lack an asset UUID, before either viewer can consume it.
export async function assertJointSheet(scope:VolumeRequest,{sheet,url,assetId}:Pick<PlanFile,'sheet'|'url'|'assetId'>){
  if(scope.page!==1 || !scope.version || !assetId || typeof sheet!=='string' || !url.startsWith('https://'))throw Error('FORBIDDEN');
  const bytes=new TextEncoder().encode(JSON.stringify([scope.userId,scope.projectId,scope.planId,
    scope.revision,scope.version,assetId]));
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
    b=>b.toString(16).padStart(2,'0')).join('');
  if(sheet!==digest)throw Error('FORBIDDEN');
}

// Keep the *intent* while the existing private media resolver retries. A
// new identity, a terminal denial or closing the reader clears it. This
// never extends the lifetime of the response or grants access to the PDF.
export function keepSplitChoice(matches:boolean,visible:boolean,status:string,reason?:unknown){
  return matches && visible && (status!=='error'||reason==='temporary_failure');
}

// The first paint may precede the last PDF range. Keep the one-shot
// preview pending until the displayed document itself is fully local.
export function completedReader<T>(painted:boolean,current:object|null,downloaded:object|null,read:T){
  return painted&&current&&current===downloaded?read:undefined;
}

// The first paint and the grace period can arrive in either order. The
// callback only ever reads a fully painted PDF, at most once per opening.
// Arrival of the authoritative analysis cancels the draft entirely.
export function afterPdfPaint<T>(delay:number,run:(read:T)=>void) {
  let latest:T|undefined;
  let elapsed=false,closed=false;
  const flush=()=>{
    if(closed||!elapsed||latest===undefined)return;
    closed=true;
    const read=latest;
    latest=undefined;
    run(read);
  };
  const timer=setTimeout(()=>{elapsed=true;flush();},delay);
  return {
    update(read:T|undefined){if(!closed){latest=read;flush();}},
    cancel(){closed=true;latest=undefined;clearTimeout(timer);},
  };
}

// One grant has its own token, deadline, cancellation and one-shot handoff.
function grant(scope:VolumeRequest,
  auth:(owner:string,signal:AbortSignal)=>Promise<{access_token:string}>,
  request:(scope:VolumeRequest,token:string,signal:AbortSignal,ready?:OnJointFile)=>Promise<PlanFile>,
  options?:SplitPdfOptions,renewal=false){
  const pdf=options && splitPdf(options);
  const controller=new AbortController();
  const {signal}=controller;
  let token:string|undefined;
  const matches=(target:VolumeRequest)=>scope.page===1&&target.page===1&&scope.planId===target.planId&&
    scope.projectId===target.projectId&&scope.userId===target.userId&&scope.lang===target.lang&&
    scope.version===target.version&&scope.revision===target.revision;
  let watching=false,settled=false,matchedSheet=false,delivered=false;
  let renewalUrl:string|undefined;
  // Do not discard a live response at the unused-selection deadline. Keep
  // the grant hand-off short, independently of time spent waiting for SQL.
  function expire(){
    if(watching && !settled){deadline=setTimeout(dispose,20000);return;}
    dispose();
  }
  let deadline=setTimeout(expire,12000);
  let task:Promise<Result>|undefined;
  task=(async():Promise<Result>=>{
    try{
      const current=await auth(scope.userId,signal);
      signal.throwIfAborted();
      token=current.access_token;
      let file:PlanFile;
      // Only a mounted, first-page small PDF can start an early transfer.
      // Keep the bytes private until media() revalidates the final response.
      const early:OnJointFile|undefined=pdf && options?.download ? async grant=>{
        signal.throwIfAborted();
        if(!watching || !task)return;
        await assertJointSheet(scope,grant);
        const active=await auth(scope.userId,signal);
        signal.throwIfAborted();
        if(!token || active.access_token!==token)throw Error('SESSION');
        pdf.authorized(grant.url);
      }:undefined;
      try{file=early?await request(scope,token,signal,early):await request(scope,token,signal);}
      catch(error){
        signal.throwIfAborted();
        // Only the mounted joint viewer needs this retry. Other readers
        // already own their retry budget in readVolumeSheet.
        if(!watching || !(error instanceof Error) ||
          !(error.message==='TIMEOUT' || ('code' in error && error.code==='PLAN_GATEWAY')))throw error;
        const refreshed=await auth(scope.userId,signal);
        signal.throwIfAborted();
        if(!token || refreshed.access_token!==token)throw Error('SESSION');
        file=await request(scope,token,signal);
      }
      signal.throwIfAborted();
      return {file};
    }catch(error){pdf?.close();return {error};}
    finally{
      settled=true;
      if(watching && !signal.aborted && task){
        clearTimeout(deadline);
        deadline=setTimeout(dispose,12000);
      }
    }
  })();
  function dispose(){
    clearTimeout(deadline);
    controller.abort();
    pdf?.close();
    token=undefined;task=undefined;renewalUrl=undefined;
  }
  function take(target:VolumeRequest & {currentUrl?:string},activeToken:string,reader:AbortSignal){
    if(!task||reader.aborted||!matches(target))return;
    // A render still holding the expired URL cannot consume the next grant.
    if(renewal&&(!renewalUrl||target.currentUrl!==renewalUrl))return Promise.reject(Error('FORBIDDEN'));
    const pending=task;
    task=undefined;renewalUrl=undefined;
    // The mounted reader now owns the lifetime of the request.
    clearTimeout(deadline);
    reader.addEventListener('abort',dispose,{once:true});
    return pending.then((result):PlanFile=>{
      reader.throwIfAborted();
      signal.throwIfAborted();
      if(!token||activeToken!==token)throw Error('SESSION');
      if('error' in result)throw result.error;
      // Only hand off preferences after media() verified this exact sheet,
      // revision, owner and session. A direct take still works without them.
      if(!matchedSheet && (result.file.volumeChecks!==undefined||result.file.volumeShapes!==undefined)){
        const {volumeChecks,volumeShapes,...ordinary}=result.file;
        return ordinary;
      }
      delivered=matchedSheet;
      return result.file;
    }).finally(()=>{token=undefined;reader.removeEventListener('abort',dispose);});
  }
  // A split response may also carry a grant for the independently
  // checked PDF. Match the user's exact original ref (including legacy),
  // upload and revision before passing the signed URL to PDF.js.
  async function media(){
    if(!task)return;
    watching=true;
    const result=await task;
    signal.throwIfAborted();
    if('error' in result)throw result.error;
    const {url,sheet}=result.file;
    if(sheet===undefined&&!renewal)return; // ordinary authorized reader
    await assertJointSheet(scope,result.file);
    const active=await auth(scope.userId,signal);
    signal.throwIfAborted();
    if(!token || active.access_token!==token)throw Error('SESSION');
    matchedSheet=true;
    if(renewal)renewalUrl=url;
    pdf?.authorized(url);
    return url;
  }
  return {matches,take,dispose,pdf,canRenew:()=>delivered&&!signal.aborted,
    media:()=>media().catch(error=>{pdf?.close();throw error;})};
}

// Keep the selection identity stable for the mounted reader. At the early
// refresh deadline replace the entire grant, including the session check.
// The worker and first-paint instrumentation belong to the initial click.
export function launchVolume(scope:VolumeRequest,auth:Parameters<typeof grant>[1],
  request:Parameters<typeof grant>[2],options?:SplitPdfOptions){
  let active=grant(scope,auth,request,options);
  async function renew(){
    if(!active.canRenew())throw Error('FORBIDDEN');
    active.dispose();
    const fresh=active=grant(scope,auth,request,undefined,true);
    try{
      const url=await fresh.media();
      if(!url)throw Error('FORBIDDEN');
      return url;
    }catch(error){fresh.dispose();throw error;}
  }
  return {matches:active.matches,get pdf(){return active.pdf;},
    take:(...args:Parameters<typeof active.take>)=>active.take(...args),
    dispose:()=>active.dispose(),media:()=>active.media(),canRenew:()=>active.canRenew(),renew};
}
export type VolumeLaunch=ReturnType<typeof launchVolume>;
