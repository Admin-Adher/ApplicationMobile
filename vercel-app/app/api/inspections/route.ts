import { NextRequest, NextResponse, after } from 'next/server';
import { authenticateRequest, enforcePrivateMediaClient } from '@/lib/server-auth';
import { checkRateLimit } from '@/lib/rateLimit';
import { InspectionError } from '@/lib/inspection-validation';
import { inspectVideo } from '@/lib/inspection-server';
import { POST as notifyReserve } from '../send-push/route';

export const dynamic = 'force-dynamic';
export const maxDuration = 150;
const headers = { 'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff' };

async function payload(req:NextRequest) {
  const max=2_200_000;
  if (!req.headers.get('content-type')?.toLowerCase().startsWith('application/json') || !req.body) {
    throw new InspectionError(415,'INVALID','JSON requis.');
  }
  if (Number(req.headers.get('content-length'))>max) throw new InspectionError(413,'SIZE','Capture trop volumineuse.');
  const stream=req.body.getReader();
  const decoder=new TextDecoder();
  let total=0, json='';
  while(true) {
    const {value,done}=await stream.read();
    if(done) break;
    total+=value.byteLength;
    if(total>max) { await stream.cancel(); throw new InspectionError(413,'SIZE','Capture trop volumineuse.'); }
    json+=decoder.decode(value,{stream:true});
  }
  try {
    const parsed=JSON.parse(json+decoder.decode());
    if(parsed && typeof parsed==='object' && !Array.isArray(parsed)) return parsed;
  } catch { /* Invalid JSON never reaches the service client. */ }
  throw new InspectionError(400,'INVALID','Requête invalide.');
}

export async function POST(req:NextRequest) {
  try {
    const auth=await authenticateRequest(req, undefined, { reportUnavailable: true });
    if(!auth) throw new InspectionError(401,'SESSION','Connexion requise.');
    const gate=await enforcePrivateMediaClient(req,auth.supabase);
    if(!gate.allowed) {
      if(gate.status===503) throw new InspectionError(503,'UNAVAILABLE','Service temporairement indisponible.');
      throw new InspectionError(gate.status,'CLIENT','Mise à jour de BuildTrack requise.');
    }
    const body=await payload(req);
    if(body.action==='list' && req.signal.aborted) return new NextResponse(null,{status:499,headers});
    const frame=body.action==='frame';
    const rate=checkRateLimit('inspection:'+(frame?'images:':'requests:')+auth.authority.userId,frame?60:180,60_000);
    if(!rate.allowed) throw new InspectionError(429,'RATE','Réessayez dans un instant.');
    const result=await inspectVideo(auth,body,task=>after(task),async ids=>{
      // Reuse BuildTrack's authenticated recipient and permission checks without forwarding
      // any credential to an origin derived from a request header.
      for(let i=0;i<ids.length;i+=4) {
        const batch=await Promise.allSettled(ids.slice(i,i+4).map(reserveId=>notifyReserve(
          new NextRequest('https://buildtrack-mobile.vercel.app/api/send-push',{
            method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+auth.token},
            body:JSON.stringify({type:'reserve-created',reserveId}),
          }))));
        if(batch.some(r=>r.status==='rejected' || !r.value.ok)) console.warn('[inspection] Notification non distribuée.');
      }
    },req.signal);
    return NextResponse.json(result,{headers});
  } catch(error) {
    const err=error instanceof InspectionError ? error :
      new InspectionError(503,'UNAVAILABLE','Envoi ou lecture temporairement indisponible.');
    return NextResponse.json({error:err.message,code:err.code},{status:err.status,headers});
  }
}
