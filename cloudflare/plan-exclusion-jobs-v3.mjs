// The retired route is deny-only. It cannot dispatch, renew or release
// a ticket. The actual enforcement point is the primary's drain trigger.
import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {id,uuid} from './plan-photo-types-v3.mjs';

export const jobHoldPath='/api/cron/plan-job-hold';
const hostDigest='80dd8a25f79a16b03b1bb0a71d9abc60a23b6613a44acf3dd25d3ab7d718d94b';
export const jobHoldOrigin=origin=>typeof origin==='string'&&
  createHash('sha256').update(origin).digest('hex')===hostDigest;
const deny=()=>{throw Error('PLAN_JOB_CLOSED');};
const check=v=>{if(!v)deny();};
const token=s=>typeof s==='string'&&/^[a-f0-9]{32}$/.test(s);
const key=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const uid=s=>uuid(s)&&s!=='00000000-0000-0000-0000-000000000000';
const exact=(v,keys)=>v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype&&
  Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const named=['org','site','adapter','baseline'];
const common=['org','site','domain','resource','adapter','installation','challenge'];
const claims=['epoch','token','request'];

// Each side independently pins the exact scope. Neither IDs from a request
// nor a shared timer credential can choose the target organization.
export function jobHoldConfig(env){
  const raw=env.PLAN_JOB_HOLD_SCOPE,secret=env.PLAN_JOB_HOLD_SECRET;
  check(env.PLAN_JOB_HOLD_MODE==='drained-v1'&&key(secret)&&typeof raw==='string'&&raw.length<=2048);
  check(!Object.keys(env).some(k=>k!=='PLAN_JOB_HOLD_SECRET'&&/(?:SECRET|TOKEN|_KEY)/.test(k)&&env[k]===secret));
  const scope=JSON.parse(raw);
  check(exact(scope,named)&&JSON.stringify(scope)===raw&&id(scope.site)&&
    [scope.org,scope.adapter,scope.baseline].every(uid)&&new Set([scope.org,scope.adapter,scope.baseline]).size===3);
  const sign=(verb,request,epoch)=>createHmac('sha256',Buffer.from(secret,'hex'))
    .update(JSON.stringify(['drained-v1',verb,jobHoldPath,raw,request.installation,request.epoch,
      request.challenge,request.time,epoch])).digest('hex');
  return {
    scope,
    live:request=>env.PLAN_JOB_HOLD_MODE==='drained-v1'&&raw===env.PLAN_JOB_HOLD_SCOPE&&
      secret===env.PLAN_JOB_HOLD_SECRET&&Number.isSafeInteger(request.time)&&
      Math.abs(Date.now()-request.time)<=10000&&uid(request.installation)&&
      (request.epoch===null||uid(request.epoch))&&token(request.challenge),
    sign,
    verify(verb,request,epoch,proof){
      return key(proof)&&timingSafeEqual(Buffer.from(proof,'hex'),Buffer.from(sign(verb,request,epoch),'hex'));
    },
  };
}

export function createLegacyJobsDriver(env,send=globalThis.fetch){
  const invoke=async(method,input)=>{
    try{
      const config=jobHoldConfig(env),{scope}=config;
      const take=method==='take',inspect=method==='inspect';
      check(exact(input,[...common,...(take?[]:inspect?['epoch','baseline','hold']:claims)]));
      const q=Object.freeze({...input});
      check(q.domain==='ingress'&&q.resource==='legacy-jobs'&&q.org===scope.org&&
        q.site===scope.site&&q.adapter===scope.adapter&&
        (take||uid(q.epoch))&&(!inspect||(q.baseline===scope.baseline&&uid(q.hold)))&&
        (take||inspect||(uid(q.request)&&token(q.token))));
      const request={installation:q.installation,epoch:take?null:q.epoch,challenge:q.challenge,time:Date.now()};
      const origin=env.PLAN_JOB_HOLD_ORIGIN;
      check(config.live(request)&&jobHoldOrigin(origin));
      const reply=await send(origin+jobHoldPath,{method:'POST',redirect:'manual',cache:'no-store',
        credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(1500),
        headers:{'x-job-time':String(request.time),'x-job-install':request.installation,
          'x-job-challenge':request.challenge,...(take?{}:{'x-job-epoch':request.epoch}),
          'x-job-proof':config.sign('POST',request,null)}});
      if(reply.status!==204||reply.redirected||(reply.url&&reply.url!==origin+jobHoldPath)||
        reply.headers.has('location')||reply.body){
        await reply.body?.cancel().catch(()=>{});
        deny();
      }
      const epoch=reply.headers.get('x-job-epoch');
      check(config.live(request)&&env.PLAN_JOB_HOLD_ORIGIN===origin&&
        uid(epoch)&&epoch!==q.installation&&(take||epoch===q.epoch)&&
        config.verify('ACK',request,epoch,reply.headers.get('x-job-ack')));
      return take||inspect?{...q,epoch,inFlight:0}:{...q,outcome:'declined',expires:null};
    }catch{deny();}
  };
  return Object.freeze({
    takeOwnership:q=>invoke('take',q),
    inspectOwnership:q=>invoke('inspect',q),
    // There is no dispatch method in the RPC. A delayed or duplicated
    // request can never produce work, including after offline recovery.
    execute:q=>invoke('execute',q),
    resolve:q=>invoke('resolve',q),
  });
}
