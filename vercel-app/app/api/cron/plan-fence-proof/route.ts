import { createServiceClient } from '../../../../lib/server-auth';
import { answerFenceProbe } from '../../../../../cloudflare/plan-fence-epoch-v3.mjs';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=5;

export async function POST(request:Request):Promise<Response> {
  return answerFenceProbe(request,process.env,async (params:Record<string,string>)=>{
    const client=createServiceClient();
    if (!client) throw Error('CLOSED');
    const { data,error }=await client.rpc('server_plan_fence_probe_v3',params);
    if (error) throw Error('CLOSED');
    return data;
  });
}
