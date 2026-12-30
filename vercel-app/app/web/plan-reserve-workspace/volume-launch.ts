import type { Lang } from '../../../../lib/copilot/contracts';
import type { VolumeSheet } from './volume-source';

export type VolumeRequest = Pick<VolumeSheet,'projectId'|'planId'|'version'|'revision'> & { userId:string;lang:Lang;page:number };
type PlanFile=Awaited<ReturnType<typeof import('../copilot/plan-file-client').requestPlanFile>>;
type Result={file:PlanFile}|{error:unknown};

// Keep the *intent* while the existing private media resolver retries. A
// new identity, a terminal denial or closing the reader clears it. This
// never extends the lifetime of the response or grants access to the PDF.
export function keepSplitChoice(matches:boolean,visible:boolean,status:string,reason?:unknown){
  return matches && visible && (status!=='error'||reason==='temporary_failure');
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

// Only the explicit combined action starts this read. Keep exactly one
// in-flight response inside the current selection. No shared or persistent
// cache, no render until the normal media grant has matched this file.
export function launchVolume(scope:VolumeRequest,
  auth:(owner:string,signal:AbortSignal)=>Promise<{access_token:string}>,
  request:(scope:VolumeRequest,token:string,signal:AbortSignal)=>Promise<PlanFile>){
  const controller=new AbortController();
  const {signal}=controller;
  let token:string|undefined;
  const matches=(target:VolumeRequest)=>scope.page===1&&target.page===1&&scope.planId===target.planId&&
    scope.projectId===target.projectId&&scope.userId===target.userId&&scope.lang===target.lang&&
    scope.version===target.version&&scope.revision===target.revision;
  let task:Promise<Result>|undefined=(async():Promise<Result>=>{
    try{
      const current=await auth(scope.userId,signal);
      signal.throwIfAborted();
      token=current.access_token;
      const file=await request(scope,token,signal);
      signal.throwIfAborted();
      return {file};
    }catch(error){return {error};}
  })();
  const dispose=()=>{
    clearTimeout(deadline);
    controller.abort();
    token=undefined;task=undefined;
  };
  const deadline=setTimeout(dispose,12000);
  function take(target:VolumeRequest,activeToken:string,reader:AbortSignal){
    if(!task||reader.aborted||!matches(target))return;
    const pending=task;
    task=undefined;
    // The mounted reader now owns the lifetime of the request.
    clearTimeout(deadline);
    reader.addEventListener('abort',dispose,{once:true});
    return pending.then(result=>{
      reader.throwIfAborted();
      signal.throwIfAborted();
      if(!token||activeToken!==token)throw Error('SESSION');
      if('error' in result)throw result.error;
      return result.file;
    }).finally(()=>{token=undefined;reader.removeEventListener('abort',dispose);});
  }
  return {matches,take,dispose};
}
export type VolumeLaunch=ReturnType<typeof launchVolume>;
