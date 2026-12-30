import {boundedRead} from '../../../lib/bounded-read';
import {authenticateRequest,createServiceClient,enforcePrivateMediaClient} from '../../../lib/server-auth';
import {openScope,resolveFile} from '../../../lib/copilot-scope';
import {CopilotError} from '../../../lib/copilot-input';
import {checkRateLimit} from '../../../lib/rateLimit';
import {ElevationConflict,exchangeElevation,parseElevationChange,readElevationJSON} from '../../../lib/volume-elevation-store';

export const dynamic='force-dynamic';
export const maxDuration=30;

function respond(status:number,data:object={}){
  return Response.json(data,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
}

async function authorize(request:Request,signal:AbortSignal){
  if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return respond(400);
  const body=await readElevationJSON(request.body,4096,signal).catch(()=>undefined);
  signal.throwIfAborted();
  const change=parseElevationChange(body?.raw);
  if(!change)return respond(400);
  const client=createServiceClient();
  if(!client)return respond(503);
  const auth=await authenticateRequest(request,client,{reportUnavailable:true,checkMediaClient:true});
  signal.throwIfAborted();
  if(!auth)return respond(401);
  const gate=auth.mediaGate??await enforcePrivateMediaClient(request,auth.supabase);
  signal.throwIfAborted();
  if(!gate.allowed)return respond(gate.status??403);
  const a=auth.authority;
  if(a.userId!==change.owner||a.membershipStatus!=='active'||!a.organizationId)return respond(403);
  const read=change.action==='read';
  if(!checkRateLimit('volume-elevation:'+(read?'read:':'save:')+a.userId,read?45:12,60000).allowed)
    return respond(429);
  const {projectId,planId,assetId,page}=change;
  const input={task:'plan' as const,lang:'fr' as const,projectId,planId,assetId,page};
  const scope=await openScope(auth,input,true);
  signal.throwIfAborted();
  if(scope.org!==a.organizationId||scope.projectId!==projectId)return respond(403);
  // Reuse the same input object so resolveFile consumes the one-use,
  // caller-scoped plan lookup. The signed drawing URL never leaves here.
  const file=await resolveFile(auth,scope,input);
  signal.throwIfAborted();
  if(file?.assetId!==assetId)return respond(403);
  const allowed=(flag:boolean|undefined)=>flag===undefined||flag===true;
  const canEdit=['admin','super_admin','conducteur'].includes(a.role)&&scope.canCreate===true&&
    allowed(a.permissionsOverride.canCreate)&&allowed(a.permissionsOverride.canEdit);
  if(!read&&!canEdit)return respond(403);
  return {change,org:scope.org,canEdit};
}

export async function POST(request:Request){
  try{
    const grant=await boundedRead(signal=>authorize(request,signal),
      {signal:request.signal,timeoutMs:14000,retries:0});
    if(grant instanceof Response)return grant;
    // Keep writes outside the read retry helper. The deadline covers
    // signing and body consumption even if the transport ignores abort.
    const deadline=new AbortController(),signal=AbortSignal.any([request.signal,deadline.signal]);
    signal.throwIfAborted();
    let cancel!:()=>void;
    const stopped=new Promise<never>((_,reject)=>{
      cancel=()=>reject(Error('ABORT'));
      signal.addEventListener('abort',cancel,{once:true});
    });
    const timer=setTimeout(()=>deadline.abort(),9500);
    try{
      const current=await Promise.race([exchangeElevation(grant.change,grant.org,signal),stopped]);
      signal.throwIfAborted();
      return respond(200,{elevation:current.elevation,revision:current.revision,canEdit:grant.canEdit});
    }finally{
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
    }
  }catch(error){
    if(error instanceof CopilotError&&error.code==='FORBIDDEN')return respond(403);
    if(error instanceof ElevationConflict)return respond(409);
    return respond(503);
  }
}
