import type { AuthenticatedRequest } from './server-auth';
import { check } from './copilot-input';
import { readProgress } from '../../lib/plan-progress/core';

// Mirror the editor's protected scope even if only half of a rollout is
// configured. Never fall back to SQL after an attempted D1 read.
export function protectedProgress(org:string,site:string) {
  return org===process.env.NEXT_PUBLIC_PLAN_SYNC_V3_ORG||org===process.env.NEXT_PUBLIC_PLAN_WRITES_V3_ORG||
    ((org===process.env.PLAN_READER_V3_ORG||site===process.env.PLAN_READER_V3_SITE)&&
      [process.env.PLAN_WRITES_V3_MODE,process.env.PLAN_SYNC_V3_MODE,process.env.PLAN_LIVE_READS_V3_MODE].includes('active'));
}

export function progressReader(request:Request,auth:AuthenticatedRequest,site:string) {
  const {token,authority:{userId:actor,organizationId:org}}=auth;
  return async (plan:string,sourceRef:string,timeout:AbortSignal)=>{
    const signal=AbortSignal.any([request.signal,timeout]);
    signal.throwIfAborted();
    check(token&&actor&&org&&org===process.env.PLAN_READER_V3_ORG&&site===process.env.PLAN_READER_V3_SITE);
    check(/^btmedia:\/\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(sourceRef));
    const headers=new Headers({'content-type':'application/json',authorization:'Bearer '+token});
    for(const key of ['x-buildtrack-client','x-buildtrack-media-protocol','x-buildtrack-build']){
      const value=request.headers.get(key);
      if(value)headers.set(key,value);
    }

    // Invoke the same server command as the editor in-process. It verifies
    // the bearer again, enforces client policy and signs the Worker request.
    const {readPlanProgress}=await import('./plan-command-v3');
    signal.throwIfAborted();
    const command=new Request('https://internal.invalid/api/plan-command/read-progress',{
      method:'POST',headers,body:JSON.stringify({plan,sourceRef}),signal,
    });
    let cancel!:()=>void;
    const stop=new Promise<never>((_,reject)=>{cancel=()=>reject(Error('UNAVAILABLE'));});
    signal.addEventListener('abort',cancel,{once:true});
    try{
      // The command has its own, longer deadline. Bound the chat's wait.
      const response=await Promise.race([readPlanProgress(command),stop]);
      check(response.status===200&&!response.redirected&&response.headers.get('content-type')?.split(';')[0]==='application/json');
      const row=await Promise.race([response.json(),stop]);
      check(!signal.aborted&&row?.actor===actor&&row.org===org&&row.site===site&&row.plan===plan&&row.sourceRef===sourceRef);
      const doc=readProgress(row.document);
      check(Object.keys(doc.billed).length===0&&Object.keys(doc.calibrations).every(k=>k.startsWith(plan+':'))&&
        doc.elements.every(e=>e.docId===plan&&!Object.hasOwn(e,'price')&&(!e.blockers||
          (Array.isArray(e.blockers)&&e.blockers.length===0))));
      return doc.elements;
    }finally{signal.removeEventListener('abort',cancel);}
  };
}
