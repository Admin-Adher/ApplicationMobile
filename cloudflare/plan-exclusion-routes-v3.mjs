import {jobHoldOrigin} from './plan-exclusion-jobs-v3.mjs';
import {routePath,routeConfig,check,deny,nonce,uid,key,same,exact} from './plan-exclusion-routes-v3.protocol.mjs';

const common=['org','site','domain','resource','adapter','installation','challenge'];

export function createRouteDriver(env,send=globalThis.fetch){
  const invoke=async(method,input)=>{
    const stop=new AbortController(),timer=setTimeout(()=>stop.abort(),1500);
    try{
      const resource=env.PLAN_ROUTE_HOLD_RESOURCE,live=resource==='live-readers-only';
      const config=routeConfig(env,resource),{scope}=config;
      const take=method==='take',inspect=method==='inspect';
      check(exact(input,[...common,...(take?[]:inspect?['epoch','baseline','hold']:['epoch','token','request'])]));
      const q=Object.freeze({...input});
      check(q.domain==='ingress'&&q.resource===resource&&q.org===scope.org&&q.site===scope.site&&
        q.adapter===scope.adapters[resource]&&(take||uid(q.epoch))&&(!inspect||(q.baseline===scope.baseline&&uid(q.hold)))&&
        (take||inspect||(uid(q.request)&&nonce(q.token))));
      const r={installation:q.installation,epoch:take?null:q.epoch,challenge:q.challenge,time:Date.now()};
      const origin=env.PLAN_ROUTE_HOLD_ORIGIN;
      check(config.valid(r)&&jobHoldOrigin(origin));
      let proof=null;
      r.version=null;
      if(live){
        check(typeof env.PLAN_ROUTE_LIVE?.proveReaders==='function');
        const answer=await env.PLAN_ROUTE_LIVE.proveReaders({reader:scope.reader,challenge:r.challenge,time:r.time});
        check(exact(answer,['version','proof'])&&uid(answer.version)&&key(answer.proof));
        proof=answer.proof;
        r.version=answer.version;
      }
      check(config.valid(r)&&!stop.signal.aborted);
      const reply=await send(origin+routePath,{method:'POST',redirect:'manual',cache:'no-store',
        credentials:'omit',referrerPolicy:'no-referrer',signal:stop.signal,
        headers:{'x-route-time':String(r.time),'x-route-install':r.installation,'x-route-resource':resource,
          'x-route-challenge':r.challenge,...(take?{}:{'x-route-epoch':r.epoch}),
          ...(live?{'x-route-readers':proof,'x-route-version':r.version}:{}),'x-route-proof':config.sign('POST',r,null,proof)}});
      if(reply.status!==204||reply.redirected||(reply.url&&reply.url!==origin+routePath)||
        reply.headers.has('location')||reply.body){
        await reply.body?.cancel().catch(()=>{});
        deny();
      }
      const epoch=reply.headers.get('x-route-epoch');
      check(!stop.signal.aborted&&Date.now()>=r.time&&Date.now()-r.time<1500&&config.valid(r)&&
        env.PLAN_ROUTE_HOLD_ORIGIN===origin&&env.PLAN_ROUTE_HOLD_RESOURCE===resource&&
        uid(epoch)&&epoch!==q.installation&&(take||epoch===q.epoch)&&
        same(config.sign('ACK',r,epoch,proof),reply.headers.get('x-route-ack')));
      return take||inspect?{...q,epoch,inFlight:0}:{...q,outcome:'declined',expires:null};
    }catch{deny();}finally{clearTimeout(timer);stop.abort();}
  };
  return Object.freeze({
    takeOwnership:q=>invoke('take',q),inspectOwnership:q=>invoke('inspect',q),
    // Both routes are retire-only. No application request, token or body
    // is ever executed or relayed, even for an effect arriving after recovery.
    execute:q=>invoke('execute',q),resolve:q=>invoke('resolve',q),
  });
}
