import { createHash,createHmac,randomBytes } from 'node:crypto';
import { verifiedBearer } from './server-auth';
import { planReaderSite,readPlanJson } from './plan-reader-v3';
import { checkRateLimit } from './rateLimit';
import {configuredJournalPort} from '../../cloudflare/plan-journal-channel-v3.mjs';
import type { PlanCommandPort } from './plan-command-intent-v3';

const keys={
  'assigned-lift':['operation','reserve','baseVersion','fromStatus','reason'],
  'read-progress':['plan','sourceRef'],
  status:['operation','reserve','event'],
  create:['operation','reserve','plan','fields'],
  edit:['operation','reserve','baseVersion','patch'],
  delete:['operation','reserve','baseVersion','deletedAt'],
  annotate:['operation','plan','added','removed'],
  progress:['operation','plan','sourceRef','changes'],
} as const;
type Command=keyof typeof keys;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const endpoint=/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/;
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
const reject=(status=503)=>new Response(null,{status,headers});
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
const record=(o:unknown):o is Record<string,unknown>=>!!o&&typeof o==='object'&&!Array.isArray(o);
const codes=['ok','forbidden','version_conflict','deleted','conflict','not_found','duplicate_operation_mismatch','invalid_payload'];

function valid(kind:Command,data:Record<string,unknown>) {
  const id=(s:unknown)=>typeof s==='string'&&s.trim()===s&&s.length>0&&s.length<=255;
  if(Object.keys(data).length!==keys[kind].length||!keys[kind].every(x=>Object.hasOwn(data,x)))return false;
  if(kind==='read-progress')return id(data.plan)&&typeof data.sourceRef==='string'&&
    data.sourceRef.length>0&&data.sourceRef.length<=4096;
  if(typeof data.operation!=='string'||!uuid.test(data.operation))return false;
  if(kind==='annotate')return id(data.plan)&&Array.isArray(data.added)&&Array.isArray(data.removed);
  if(kind==='progress')return id(data.plan)&&typeof data.sourceRef==='string'&&Array.isArray(data.changes);
  if(!id(data.reserve))return false;
  if(kind==='status')return record(data.event)&&data.event.reserve_id===data.reserve;
  if(kind==='create')return id(data.plan)&&record(data.fields);
  if(typeof data.baseVersion!=='number'||!Number.isSafeInteger(data.baseVersion)||data.baseVersion<1)return false;
  if(kind==='assigned-lift')return typeof data.reserve==='string'&&data.reserve!=='*'&&
    !/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(data.reserve)&&
    typeof data.fromStatus==='string'&&['open','in_progress','waiting'].includes(data.fromStatus)&&
    typeof data.reason==='string'&&data.reason.length>0&&data.reason.trim()===data.reason&&
    !/[\x00\uD800-\uDFFF]/u.test(data.reason)&&('Demande de levée — '+data.reason).length<=500;
  return kind==='edit'?record(data.patch):typeof data.deletedAt==='string';
}

// Each server route has one fixed command and key set. Actor, client and scope come
// from the authenticated request and server configuration. No mutation retry.
async function dispatch(kind:Command,request:Request,port?:PlanCommandPort):Promise<Response> {
  const started=Date.now();
  const configured=()=>port!==undefined||Object.keys(process.env).some(k=>k.startsWith('PLAN_JOURNAL_'));
  const journal=configured();
  const path='/private/plan-v3/'+kind;
  const assigned=kind==='assigned-lift';
  const limit=kind==='read-progress'?16384:kind==='progress'?1024000:kind==='delete'||assigned?4096:65536;
  const org=process.env.PLAN_READER_V3_ORG;
  const site=planReaderSite();
  const origin=process.env.BUILDTRACK_PLAN_COMMAND_ORIGIN;
  const secret=process.env.BUILDTRACK_PLAN_COMMAND_SECRET;
  if(process.env.PLAN_WRITES_V3_MODE!=='active'||process.env.PLAN_READER_V3_MODE!=='active'||
    process.env.PLAN_SYNC_V3_MODE!=='active'||!org||!uuid.test(org)||!site||!origin||!endpoint.test(origin)||
    !secret||!/^([a-f0-9]{64})$/.test(secret)||secret===process.env.BUILDTRACK_PLAN_SYNC_SECRET||
    secret===process.env.BUILDTRACK_PLAN_READER_SECRET)return reject();
  const progress=journal&&kind==='read-progress';
  const ready=()=>configured()===journal&&(!journal||(
    (progress?process.env.PLAN_JOURNAL_PROGRESS_MODE==='sheet-v1':
      !!port&&typeof port.record==='function'&&typeof port.receipt==='function')&&
    process.env.PLAN_JOURNAL_MODE==='independent-v1'&&process.env.PLAN_JOURNAL_READ_MODE==='primary-v1'&&
    process.env.PLAN_JOURNAL_SYNC_MODE==='complete-v1'&&!!process.env.PLAN_JOURNAL_READ_PG&&
    !!process.env.PLAN_JOURNAL_READ_MINIMUM&&process.env.PLAN_LIVE_READS_V3_MODE==='active'&&
    process.env.PLAN_WRITES_V3_MODE==='active'&&process.env.PLAN_READER_V3_MODE==='active'&&
    process.env.PLAN_SYNC_V3_MODE==='active'&&process.env.PLAN_READER_V3_ORG===org&&planReaderSite()===site&&
    process.env.BUILDTRACK_PLAN_COMMAND_ORIGIN===origin&&process.env.BUILDTRACK_PLAN_COMMAND_SECRET===secret&&
    process.env.PLAN_SUBCONTRACTOR_LIFTS===undefined&&process.env.PLAN_SUBCONTRACTOR_SYNC===undefined&&
    endpoint.test(process.env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN??'')&&
    process.env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN!==origin&&
    process.env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN===process.env.BUILDTRACK_PLAN_SYNC_ORIGIN&&
    process.env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN===process.env.BUILDTRACK_PLAN_READER_ORIGIN&&
    Date.now()>=started&&Date.now()-started<55000));
  if(!ready()||journal&&assigned)return reject();
  if(assigned){
    const live=process.env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN;
    const reader=process.env.BUILDTRACK_PLAN_READER_SECRET,sync=process.env.BUILDTRACK_PLAN_SYNC_SECRET;
    if(process.env.PLAN_SUBCONTRACTOR_LIFTS!=='assigned-text-v1'||process.env.PLAN_LIVE_READS_V3_MODE!=='active'||
      !live||!endpoint.test(live)||live===origin||live!==process.env.BUILDTRACK_PLAN_SYNC_ORIGIN||
      !reader||!sync||reader===sync||![reader,sync].every(key=>/^[a-f0-9]{64}$/.test(key)))return reject();
  }
  if(request.method!=='POST')return reject(405);
  const type=request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const client=request.headers.get('x-buildtrack-client'),protocol=request.headers.get('x-buildtrack-media-protocol');
  const build=request.headers.get('x-buildtrack-build');
  if(!client||!['android','ios','web'].includes(client)||((assigned||journal)&&client==='ios')||!protocol||!/^[1-9]\d{0,7}$/.test(protocol)||
      (client==='android'&&(!build||!/^[1-9]\d{0,9}$/.test(build))))return reject(426);
  if(type!=='application/json'||!request.body||request.headers.has('content-encoding'))return reject(400);
  const input=await readPlanJson(new Response(request.body,{headers:request.headers}),request.signal,limit,assigned||journal)
    .catch(()=>null);
  if(!record(input)||!valid(kind,input))return reject(400);
  try{
    request.signal.throwIfAborted();
    const identity=await verifiedBearer(request,undefined,{reportUnavailable:true,cancelAuthOnDisconnect:true});
    if(!identity)return reject(401);
    const {authUser,token}=identity;
    const actor=authUser.id;
    if(typeof actor!=='string'||!uuid.test(actor)||(assigned||journal?authUser.is_anonymous!==false:authUser.is_anonymous)||
       record(input.event)&&input.event.actor_id!=null&&input.event.actor_id!==actor)return reject(403);
    if(!checkRateLimit('plan-write:'+actor,30,60000).allowed)return reject(429);
    request.signal.throwIfAborted();
    if(!ready())return reject();
    const signal=AbortSignal.timeout(journal?Math.max(1,started+55000-Date.now()):55000);
    if(progress){
      const {readJournalProgress}=await import('./plan-journal-progress-v3');
      return await readJournalProgress({query:{actor,org,site,plan:input.plan as string,sourceRef:input.sourceRef as string},
        client,protocol,build,token,ready,signal:AbortSignal.any([signal,request.signal])});
    }
    const intent=journal?await (await import('./plan-command-intent-v3')).beginCommandIntent(
      port!,kind,org,site,actor,input,AbortSignal.any([signal,request.signal])):undefined;
    request.signal.throwIfAborted();
    if(!ready()||signal.aborted||journal!==!!intent)return reject();
    const body=JSON.stringify({org,site,actor,client,protocol,build:client==='android'?build:null,credential:digest(token),input,
      ...(intent?{journal:intent.journal}:{})});
    const time=String(Date.now()),nonce=randomBytes(16).toString('hex');
    const sig=createHmac('sha256',secret).update(['POST',path,time,nonce,digest(body)].join('\n')).digest('hex');
    // After dispatch cancellation cannot establish whether the commit landed.
    const response=await fetch(origin+path,{method:'POST',cache:'no-store',redirect:'error',signal,body,
      headers:{'content-type':'application/json',authorization:'Bearer '+token,'x-bt-time':time,'x-bt-nonce':nonce,'x-bt-sig':sig}});
    if(response.status!==200){await response.body?.cancel();return reject();}
    if(kind==='read-progress') {
      const row=await readPlanJson(response,signal,4194304);
      if(!record(row)||row.actor!==actor||row.org!==org||row.site!==site||row.plan!==input.plan||
        row.sourceRef!==input.sourceRef||!record(row.document))return reject();
      const {elements,calibrations,billed}=row.document;
      if(!record(calibrations)||!record(billed)||Object.keys(billed).length||
         !Object.entries(calibrations).every(([k,n])=>k.startsWith(String(input.plan)+':')&&
           typeof n==='number'&&Number.isFinite(n)&&n>0)||
         !Array.isArray(elements)||elements.length>10000||!elements.every((e:unknown)=>record(e)&&
           e.docId===input.plan&&!Object.hasOwn(e,'price')&&(!e.blockers||
             (Array.isArray(e.blockers)&&e.blockers.length===0))))return reject();
      return Response.json({actor,org,site,plan:input.plan,sourceRef:input.sourceRef,
        document:{elements,calibrations,billed:{}}},{headers});
    }
    const ack=await readPlanJson(response,signal,4096,assigned||journal);
    if(!record(ack)||!record(ack.result)||(ack.refresh!=='published'&&ack.refresh!=='pending')||
      ack.operation!==input.operation||ack.actor!==actor||typeof ack.result.status!=='string')return reject();
    if(intent){
      if(!ready()||signal.aborted||ack.refresh!=='published')return reject();
      await intent.confirm(ack,signal);
      if(!ready()||signal.aborted)return reject();
    }
    const {refresh,result}=ack;
    const {status,replayed,version,current_version,plan_number}=result;
    if(assigned&&status==='ok'&&version!==Number(input.baseVersion)+2)return reject();
    if(kind==='annotate'||kind==='progress'){
      if(typeof status!=='string'||!['ok','forbidden','not_found','invalid_or_stale'].includes(status))return reject();
      if(kind==='progress'&&status==='ok'){
        if(typeof replayed!=='boolean')return reject();
        return Response.json({refresh,result:{status,replayed}},{headers});
      }
      return Response.json({refresh,result:{status}},{headers});
    }
    const positive=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=1;
    if(result.reserve_id!==input.reserve||typeof status!=='string'||!codes.includes(status)||
      ((status==='ok'||version!==undefined)&&!positive(version))||
      ((kind==='create'&&status==='ok'||plan_number!==undefined)&&!positive(plan_number))||
      (current_version!==undefined&&!positive(current_version)))return reject();
    return Response.json({refresh,result:{reserve_id:input.reserve,status,version,
      ...(kind==='create'&&status==='ok'?{plan_number}:{}),
      ...(status==='version_conflict'?{current_version}:{})}},{headers});
  }catch{return reject();}
}

// Compose the port on the server only. A request or a route context cannot
// select the private controller. Partial configuration always stays closed.
export const createPlanCommandSender=(port?:PlanCommandPort)=>(kind:Command,request:Request)=>
  dispatch(kind,request,port);
async function send(kind:Command,request:Request){
  try{
    const port=configuredJournalPort(process.env,'ingress') as PlanCommandPort|undefined;
    return await dispatch(kind,request,port);
  }catch{return reject();}
}

export const readPlanProgress=(r:Request)=>send('read-progress',r);
export const requestAssignedLift=(r:Request)=>send('assigned-lift',r);
export const sendPlanStatus=(r:Request)=>send('status',r);
export const createPlanReserve=(r:Request)=>send('create',r);
export const editPlanReserve=(r:Request)=>send('edit',r);
export const deletePlanReserve=(r:Request)=>send('delete',r);
export const annotatePlan=(r:Request)=>send('annotate',r);
export const applyPlanProgress=(r:Request)=>send('progress',r);
