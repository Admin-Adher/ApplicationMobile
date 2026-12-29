import {readPlanJson,signedReaderHeaders} from './plan-reader-v3';
import {primaryJournalReader} from './plan-journal-primary-v3.mjs';

type Query={actor:string,org:string,site:string,plan:string,sourceRef:string};
type Input={query:Query,token:string,signal:AbortSignal,ready:()=>boolean,
  client:string,protocol:string,build:string|null};
const path='/private/plan-v3/read-progress';
const live=(until:number)=>Number.isSafeInteger(until)&&until>Date.now();
function ensure(x:unknown):asserts x {if(!x)throw Error('PLAN_PROGRESS_CLOSED');}

// Read only from the live reader. The private command endpoint has no
// journal read capability. Do not send an intent or retry another origin.
export async function readJournalProgress({query,token,signal,ready,client,protocol,build}:Input){
  const origin=process.env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN;
  const key=process.env.BUILDTRACK_PLAN_READER_SECRET,sync=process.env.BUILDTRACK_PLAN_SYNC_SECRET;
  ensure(ready()&&origin&&key&&sync&&key!==sync&&[key,sync].every(k=>/^[a-f0-9]{64}$/.test(k)));
  const claims=JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString('utf8'));
  let until=claims.exp*1000;
  ensure(claims.sub===query.actor&&Number.isSafeInteger(claims.exp)&&live(until));
  const reader=primaryJournalReader();
  const fresh=()=>ensure(ready()&&reader===primaryJournalReader()&&!signal.aborted&&live(until)&&
    process.env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN===origin&&process.env.BUILDTRACK_PLAN_READER_SECRET===key&&
    process.env.BUILDTRACK_PLAN_SYNC_SECRET===sync);
  const view=await reader.read(query,async(_:unknown,active:AbortSignal)=>{
    fresh();
    const body=JSON.stringify(query);
    const reply=await fetch(origin+path,{method:'POST',signal:active,cache:'no-store',credentials:'omit',
      redirect:'error',body,headers:signedReaderHeaders(origin,key,path,body,token)});
    const end=reply.headers.get('x-bt-journal-until');
    if(!end||!/^\d{13}$/.test(end)||!live(Number(end))){
      void reply.body?.cancel().catch(()=>{});
      throw Error('PLAN_PROGRESS_CLOSED');
    }
    until=Math.min(until,Number(end));
    const envelope=await readPlanJson(reply,active,12582912,true);
    fresh();
    return envelope;
  },signal);
  fresh();
  const {document,control}=view;
  const min=control.details?.minimum_media_protocol??1,minBuild=control.details?.minimum_android_build??0;
  ensure(control.enabled===true&&control.photos_private===true&&control.documents_private===true&&
    Number.isSafeInteger(min)&&min>=0&&Number.isSafeInteger(minBuild)&&minBuild>=0);
  const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
  if(Number(protocol)<min||client==='android'&&Number(build)<minBuild)return new Response(null,{status:426,headers});
  const response=Response.json({...query,document},{headers});
  fresh();
  return response;
}
