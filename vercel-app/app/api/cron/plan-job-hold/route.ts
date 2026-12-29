import {createServiceClient} from '../../../../lib/server-auth';
import {jobHoldConfig,jobHoldOrigin,jobHoldPath} from '../../../../../cloudflare/plan-exclusion-jobs-v3.mjs';

export const dynamic='force-dynamic';
export const runtime='nodejs';

const reply=(status:number)=>new Response(null,{status,headers:{'Cache-Control':'private, no-store'}});

export async function POST(request:Request):Promise<Response> {
  if(process.env.PLAN_JOB_HOLD_MODE!=='drained-v1')return reply(404);
  try{
    const config=jobHoldConfig(process.env);
    const {scope}=config;
    const time=request.headers.get('x-job-time');
    const input={time:Number(time),installation:request.headers.get('x-job-install'),
      epoch:request.headers.get('x-job-epoch'),challenge:request.headers.get('x-job-challenge')};
    const live=()=>!request.signal.aborted&&config.live(input);
    const url=new URL(request.url);
    if(request.method!=='POST'||!jobHoldOrigin(url.origin)||url.pathname!==jobHoldPath||/[?#]/.test(request.url)||
       !time||!/^[0-9]{13}$/.test(time)||!live()||
       !config.verify('POST',input,null,request.headers.get('x-job-proof'))||
       (request.headers.get('content-length')??'0')!=='0'||request.bodyUsed)return reply(403);
    if(request.body){
      const reader=request.body.getReader();
      try{if(!(await reader.read()).done)return reply(403);}
      finally{void reader.cancel().catch(()=>{});}
    }
    const client=createServiceClient();
    if(!client||!live())return reply(503);
    const {data,error}=await client.rpc('server_plan_job_hold_v3',{
      p_org:scope.org,p_site:scope.site,p_adapter:scope.adapter,p_baseline:scope.baseline,
      p_installation:input.installation,p_epoch:input.epoch,p_challenge:input.challenge,p_time:input.time,
    });
    if(error!=null||!data||Object.getPrototypeOf(data)!==Object.prototype||Object.keys(data).length!==3||
       data.challenge!==input.challenge||data.installation!==input.installation||
       typeof data.epoch!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(data.epoch)||
       data.epoch==='00000000-0000-0000-0000-000000000000'||data.epoch===input.installation||
       (input.epoch!==null&&input.epoch!==data.epoch)||!live())return reply(503);
    const res=reply(204);
    res.headers.set('x-job-epoch',data.epoch);
    res.headers.set('x-job-ack',config.sign('ACK',input,data.epoch));
    return res;
  }catch{return reply(503);}
}
