// Four independent control bindings. A deployment has one resource and
// one key. No DDL capability, administrative nonce or SQL login is needed.
import {createHmac,timingSafeEqual} from 'node:crypto';
import {id,uuid} from './plan-photo-types-v3.mjs';
import {jobHoldOrigin} from './plan-exclusion-jobs-v3.mjs';

export const controlPath='/api/cron/plan-control-hold';
const resources=['cutover','membership-writers','review-writers','postgres-ddl'];
const common=['org','site','domain','resource','adapter','installation','challenge'];
const exact=(v,keys)=>v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype&&
  Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const uid=v=>uuid(v)&&v!=='00000000-0000-0000-0000-000000000000';
const nonce=v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
const key=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const deny=()=>{throw Error('PLAN_CONTROL_CLOSED');};
const check=v=>{if(!v)deny();};

export function controlConfig(env,resource){
  check(env.PLAN_CONTROL_HOLD_MODE==='guarded-v1'&&resources.includes(resource));
  const prefix='PLAN_CONTROL_HOLD_'+resource.replaceAll('-','_').toUpperCase();
  const raw=env[prefix+'_SCOPE'],secret=env[prefix+'_SECRET'];
  check(key(secret)&&typeof raw==='string'&&raw.length<=2048&&
    !Object.keys(env).some(k=>k!==prefix+'_SECRET'&&/(?:SECRET|TOKEN|_KEY)/.test(k)&&env[k]===secret));
  const scope=JSON.parse(raw);
  check(exact(scope,['org','site','adapter','baseline'])&&JSON.stringify(scope)===raw&&id(scope.site)&&
    [scope.org,scope.adapter,scope.baseline].every(uid)&&new Set([scope.org,scope.adapter,scope.baseline]).size===3);
  const sign=(verb,request,epoch)=>createHmac('sha256',Buffer.from(secret,'hex'))
    .update(JSON.stringify(['guarded-v1',verb,controlPath,resource,raw,request.installation,request.epoch,
      request.challenge,request.time,epoch])).digest('hex');
  return {
    scope,
    live:request=>env.PLAN_CONTROL_HOLD_MODE==='guarded-v1'&&raw===env[prefix+'_SCOPE']&&
      secret===env[prefix+'_SECRET']&&Number.isSafeInteger(request.time)&&
      Math.abs(Date.now()-request.time)<=10000&&uid(request.installation)&&
      (request.epoch===null||uid(request.epoch))&&nonce(request.challenge),
    sign,
    verify(verb,request,epoch,proof){
      return key(proof)&&timingSafeEqual(Buffer.from(proof,'hex'),Buffer.from(sign(verb,request,epoch),'hex'));
    },
  };
}

export function createControlDriver(env,send=globalThis.fetch){
  const invoke=async(method,input)=>{
    try{
      const resource=env.PLAN_CONTROL_HOLD_RESOURCE;
      const config=controlConfig(env,resource),{scope}=config;
      const take=method==='take',inspect=method==='inspect';
      check(exact(input,[...common,...(take?[]:inspect?['epoch','baseline','hold']:['epoch','token','request'])]));
      const q=Object.freeze({...input});
      check(q.domain==='control'&&q.resource===resource&&q.org===scope.org&&
        q.site===scope.site&&q.adapter===scope.adapter&&(take||uid(q.epoch))&&
        (!inspect||(q.baseline===scope.baseline&&uid(q.hold)))&&
        (take||inspect||(uid(q.request)&&nonce(q.token))));
      const request={installation:q.installation,epoch:take?null:q.epoch,challenge:q.challenge,time:Date.now()};
      const origin=env.PLAN_CONTROL_HOLD_ORIGIN;
      check(config.live(request)&&jobHoldOrigin(origin));
      const reply=await send(origin+controlPath,{method:'POST',redirect:'manual',cache:'no-store',
        credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(1500),
        headers:{'x-control-resource':resource,'x-control-time':String(request.time),
          'x-control-install':request.installation,'x-control-challenge':request.challenge,
          ...(take?{}:{'x-control-epoch':request.epoch}),'x-control-proof':config.sign('POST',request,null)}});
      if(reply.status!==204||reply.redirected||(reply.url&&reply.url!==origin+controlPath)||
        reply.headers.has('location')||reply.body){
        await reply.body?.cancel().catch(()=>{});
        deny();
      }
      const epoch=reply.headers.get('x-control-epoch');
      check(config.live(request)&&env.PLAN_CONTROL_HOLD_ORIGIN===origin&&
        env.PLAN_CONTROL_HOLD_RESOURCE===resource&&uid(epoch)&&epoch!==q.installation&&(take||epoch===q.epoch)&&
        config.verify('ACK',request,epoch,reply.headers.get('x-control-ack')));
      return take||inspect?{...q,epoch,inFlight:0}:{...q,outcome:'declined',expires:null};
    }catch{deny();}
  };
  return Object.freeze({
    takeOwnership:q=>invoke('take',q),
    inspectOwnership:q=>invoke('inspect',q),
    // There is no method accepting business effects. A decline cannot
    // become an execution, even after an offline release and a late retry.
    execute:q=>invoke('execute',q),
    resolve:q=>invoke('resolve',q),
  });
}
