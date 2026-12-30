import {boundedRead} from '../../../lib/bounded-read';
import {authenticateRequest,createServiceClient,enforcePrivateMediaClient} from '../../../lib/server-auth';
import {openScope} from '../../../lib/copilot-scope';
import {checkRateLimit} from '../../../lib/rateLimit';
import {CopilotError} from '../../../lib/copilot-input';
import {community,parseCommunity} from '../../../lib/volume-community';
import {shapeStore} from '../../../lib/volume-opening-shapes';

export const dynamic='force-dynamic';
export const maxDuration=30;

function respond(status:number,data:object={}){
  return Response.json(data,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
}

async function parse(request:Request){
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
      if(size>12288){void reader.cancel().catch(()=>{});return;}
      chunks.push(value);
    }
    return parseCommunity(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  }catch{return;}
}

export async function POST(request:Request){
  try{
    const grant=await boundedRead(async signal=>{
      const change=await parse(request);
      signal.throwIfAborted();
      if(!change)return respond(400);
      const client=createServiceClient();
      if(!client)return respond(503);
      const auth=await authenticateRequest(request,client,{reportUnavailable:true,checkMediaClient:true});
      signal.throwIfAborted();
      if(!auth)return respond(401);
      const gate=auth.mediaGate??await enforcePrivateMediaClient(request,auth.supabase);
      signal.throwIfAborted();
      if(!gate.allowed||auth.authority.userId!==change.owner)return respond(!gate.allowed?gate.status??403:403);
      const read=change.action==='read';
      if(!checkRateLimit('volume-shapes:'+(read?'read:':'write:')+auth.authority.userId,read?30:8,60000).allowed)
        return respond(429);
      const scope=await openScope(auth,{task:'plan',projectId:change.projectId,lang:'fr'});
      signal.throwIfAborted();
      if(!scope.org||scope.projectId!==change.projectId)return respond(403);
      return {org:scope.org,change};
    },{signal:request.signal,timeoutMs:14000,retries:0});
    if(grant instanceof Response)return grant;
    const signal=AbortSignal.any([request.signal,AbortSignal.timeout(9500)]);
    const result=await community(grant.change,grant.org,shapeStore(signal));
    signal.throwIfAborted();
    return respond(200,{models:result.models,contributed:result.contributed});
  }catch(e){
    if(e instanceof CopilotError&&e.code==='FORBIDDEN')return respond(403);
    if(e instanceof Error&&e.message==='LIMIT')return respond(429);
    return respond(503);
  }
}
