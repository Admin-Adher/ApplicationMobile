import { gzipSync } from 'node:zlib';
import { createServiceClient } from '../../../../lib/server-auth';
import { presignR2Read } from '../../../../lib/r2';
import { preparePage } from '../../../../lib/plan-prepare-engine';

export const dynamic='force-dynamic';
export const runtime='nodejs';
export const maxDuration=120;

const reply=(status:number)=>new Response(null,{status,headers:{'Cache-Control':'no-store'}});
const maxBytes=48*1024*1024;
async function bounded(input:Request|Response,max:number) {
  const stream=input.body?.getReader();
  if (!stream) throw Error('EMPTY');
  const chunks:Buffer[]=[];
  let length=0;
  try {
    if (Number(input.headers.get('content-length'))>max) throw Error('SIZE');
    for (;;) {
      const {done,value}=await stream.read();
      if (done) return Buffer.concat(chunks,length);
      length+=value.byteLength;
      if (length>max) throw Error('SIZE');
      chunks.push(Buffer.from(value));
    }
  } finally { await stream.cancel().catch(()=>{}); }
}

// A notification is only a wake-up. The server resolves the file through
// a single-use ticket, independently of any data sent by the caller.
export async function POST(request:Request) {
  const start=Date.now();
  let ticket:string;
  try {
    const body=JSON.parse((await bounded(request,160)).toString('utf8'));
    if (Object.keys(body).length!==1 || typeof body.ticket!=='string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.ticket)) return reply(400);
    ticket=body.ticket;
  } catch { return reply(400); }
  const client=createServiceClient();
  if (!client) return reply(503);
  const {data:job,error}=await client.rpc('server_claim_plan_preparation',{p_ticket:ticket});
  if (error) return reply(503);
  if (!job?.lease) {
    const {runPlanTransport}=await import('../../../../lib/plan-storage-v2');
    return reply(await runPlanTransport(client,ticket));
  }
  let stage='storage';
  try {
    if (!job.object_key || Number(job.size)>maxBytes) throw Error('SIZE');
    const url=job.provider==='r2' ? (await presignR2Read(job.object_key,90)).url :
      job.provider==='supabase' && job.bucket ?
        (await client.storage.from(job.bucket).createSignedUrl(job.object_key,90)).data?.signedUrl : null;
    if (!url?.startsWith('https://')) throw Error('SOURCE');
    const response=await fetch(url,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15_000)});
    if (!response.ok) throw Error('FETCH');
    stage='identity';
    const etag=response.headers.get('etag')?.replace(/^"|"$/g,'');
    if (!etag || (job.etag && job.etag.replace(/^"|"$/g,'')!==etag)) throw Error('ETAG');
    const bytes=await bounded(response,maxBytes);
    if (Number(job.size)>0 && bytes.length!==Number(job.size)) throw Error('SIZE');
    stage='renderer';
    const part=await preparePage(bytes);
    stage='encoding';
    const raw=Buffer.from(JSON.stringify(part));
    if (raw.length>2_000_000) throw Error('SIZE');
    const payload=gzipSync(raw,{level:3}).toString('base64');
    if (payload.length>2_600_000) throw Error('SIZE');
    stage='publish';
    const result=await client.rpc('server_finish_plan_preparation',{
      p_lease:job.lease,p_payload:payload,p_etag:etag,p_error:null,
    });
    if (result.error || result.data!==true) throw Error('STALE');
    console.info('plan-prepare-ms','ready',Date.now()-start);
    return reply(204);
  } catch (e) {
    // Never log a renderer error or signed storage URL.
    if (stage==='renderer' && e instanceof Error && ['INPUT','UNAVAILABLE'].includes(e.message))
      stage+='-'+e.message;
    console.warn('plan-prepare-ms',stage,Date.now()-start);
    await client.rpc('server_finish_plan_preparation',{
      p_lease:job.lease,p_payload:null,p_etag:null,p_error:stage,
    });
    return reply(503);
  }
}
