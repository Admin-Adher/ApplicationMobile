import {createServiceClient} from '../../../../lib/server-auth';
import {jobHoldOrigin} from '../../../../../cloudflare/plan-exclusion-jobs-v3.mjs';
import {inspectRouteInventory} from '../../../../../cloudflare/plan-exclusion-routes-v3.inventory.mjs';
import {routeConfig,routePath,exact,same,uid} from '../../../../../cloudflare/plan-exclusion-routes-v3.protocol.mjs';

export const dynamic='force-dynamic';
export const runtime='nodejs';
const reply=(status:number)=>new Response(null,{status,headers:{'Cache-Control':'private, no-store'}});

export async function POST(request:Request):Promise<Response>{
  if(process.env.PLAN_ROUTE_HOLD_MODE!=='locked-v1')return reply(404);
  try{
    const resource=request.headers.get('x-route-resource');
    if(resource!=='legacy-routes'&&resource!=='live-readers-only')return reply(403);
    const config=routeConfig(process.env,resource,true),{scope}=config;
    const time=request.headers.get('x-route-time'),proof=request.headers.get('x-route-readers');
    const r={time:Number(time),version:request.headers.get('x-route-version'),installation:request.headers.get('x-route-install'),
      epoch:request.headers.get('x-route-epoch'),challenge:request.headers.get('x-route-challenge')};
    const url=new URL(request.url);
    if(request.method!=='POST'||!jobHoldOrigin(url.origin)||url.pathname!==routePath||/[?#]/.test(request.url)||
      !time||!/^\d{13}$/.test(time)||!config.valid(r)||request.signal.aborted||
      !same(config.sign('POST',r,null,proof),request.headers.get('x-route-proof'))||
      (request.headers.get('content-length')??'0')!=='0'||request.bodyUsed)return reply(403);
    if(request.body){
      const reader=request.body.getReader();
      try{if(!(await reader.read()).done)return reply(403);}
      finally{void reader.cancel().catch(()=>{});}
    }
    const before=config.checkServer(r);
    if(before===null?proof!==null:!same(proof,before))return reply(403);
    if(resource==='live-readers-only')await inspectRouteInventory(process.env,scope,r.version,request.signal);
    const client=createServiceClient();
    if(!client||!config.valid(r)||request.signal.aborted)return reply(503);
    const {data,error}=await client.rpc('server_plan_route_hold_v3',{
      p_org:scope.org,p_site:scope.site,p_resource:resource,p_adapter:scope.adapters[resource],
      p_baseline:scope.baseline,p_installation:r.installation,p_epoch:r.epoch,p_challenge:r.challenge,p_time:r.time,
    });
    if(error!=null||!exact(data,['challenge','epoch','installation','resource'])||data.resource!==resource||
      data.challenge!==r.challenge||data.installation!==r.installation||!uid(data.epoch)||data.epoch===r.installation||
      (r.epoch!==null&&data.epoch!==r.epoch)||request.signal.aborted||config.checkServer(r)!==before)return reply(503);
    const res=reply(204);
    res.headers.set('x-route-epoch',data.epoch);
    res.headers.set('x-route-ack',config.sign('ACK',r,data.epoch,before));
    return res;
  }catch{return reply(503);}
}
