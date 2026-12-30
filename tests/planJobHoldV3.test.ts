import {randomBytes,randomUUID} from 'node:crypto';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {POST} from '../vercel-app/app/api/cron/plan-job-hold/route';

const mocks=vi.hoisted(()=>({service:vi.fn(),rpc:vi.fn(),fetch:vi.fn()}));
vi.mock('../vercel-app/lib/server-auth',()=>({createServiceClient:mocks.service}));

const pilot={org:randomUUID(),site:'pilot',adapter:randomUUID(),baseline:randomUUID()};
const epoch=randomUUID(),installation=randomUUID();
const nonce=()=>randomBytes(16).toString('hex');
const env={PLAN_JOB_HOLD_MODE:'drained-v1',PLAN_JOB_HOLD_SCOPE:JSON.stringify(pilot),
  PLAN_JOB_HOLD_SECRET:randomBytes(32).toString('hex'),PLAN_JOB_HOLD_ORIGIN:'https://buildtrack-mobile.vercel.app'};
const take=()=>({org:pilot.org,site:pilot.site,domain:'ingress',resource:'legacy-jobs',adapter:pilot.adapter,
  installation,challenge:nonce()});
const inspect=()=>({...take(),epoch,baseline:pilot.baseline,hold:randomUUID()});
const receive=async(target:string,init:RequestInit)=>POST(new Request(target,init));
async function driver(send:typeof receive=receive,config=env){
  const moduleName='../cloudflare/plan-exclusion-jobs-v3.mjs';
  const {createLegacyJobsDriver}=await import(moduleName);
  return createLegacyJobsDriver(config,send);
}
beforeEach(()=>{
  vi.resetAllMocks();
  vi.stubGlobal('fetch',mocks.fetch);
  for(const [k,v] of Object.entries(env))vi.stubEnv(k,v);
  mocks.service.mockReturnValue({rpc:mocks.rpc});
  mocks.rpc.mockImplementation(async(_name,{p_challenge,p_installation})=>({
    data:{epoch,challenge:p_challenge,installation:p_installation},error:null,
  }));
});
afterEach(()=>{
  expect(mocks.fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();vi.unstubAllEnvs();vi.unstubAllGlobals();
});

it('binds the private worker to the same SQL claim and refuses all legacy execution without relaying the body',async()=>{
  const send=vi.fn(receive);
  const a=await driver(send),opening=take();
  expect(await a.takeOwnership(opening)).toEqual({...opening,epoch,inFlight:0});
  const q=inspect();
  expect(await a.inspectOwnership(q)).toEqual({...q,inFlight:0});
  const command={...take(),epoch,request:randomUUID(),token:nonce()};
  expect(await a.execute(command,'never forward this')).toEqual({...command,outcome:'declined',expires:null});
  expect(await a.resolve(command)).toEqual({...command,outcome:'declined',expires:null});
  expect(send).toHaveBeenCalledTimes(4);
  for(const [url,init] of send.mock.calls){
    expect(url).toBe(env.PLAN_JOB_HOLD_ORIGIN+'/api/cron/plan-job-hold');
    expect(init).toMatchObject({method:'POST',redirect:'manual',cache:'no-store',credentials:'omit'});
    expect(init.body).toBeUndefined();
    for(const value of [pilot.org,pilot.site,command.token,'never forward this',env.PLAN_JOB_HOLD_SECRET])
      expect(JSON.stringify(init)).not.toContain(value);
  }
  expect(mocks.rpc.mock.calls.map(([name,args])=>[name,args])).toEqual([opening,q,command,command].map((v,i)=>
    ['server_plan_job_hold_v3',{p_org:pilot.org,p_site:pilot.site,p_adapter:pilot.adapter,p_baseline:pilot.baseline,
      p_installation:installation,p_epoch:i===0?null:epoch,p_challenge:v.challenge,p_time:expect.any(Number)}]));
});

it('rejects stale requests, unknown scopes, changed body, wrong credential and alternate host before the RPC',async()=>{
  const runner=await driver(async(target,init)=>{
    const headers=new Headers(init.headers);
    headers.set('x-job-time',String(Date.now()-11000));
    expect((await receive(target,{...init,headers})).status).toBe(403);
    expect((await receive(target,{...init,body:'x'})).status).toBe(403);
    expect((await receive(target+'?x=1',init)).status).toBe(403);
    expect((await receive(target.replace(env.PLAN_JOB_HOLD_ORIGIN,'https://different.invalid'),init)).status).toBe(403);
    vi.stubEnv('PLAN_JOB_HOLD_SCOPE',JSON.stringify({...pilot,site:'different'}));
    expect((await receive(target,init)).status).toBe(403);
    vi.stubEnv('PLAN_JOB_HOLD_SCOPE',env.PLAN_JOB_HOLD_SCOPE);
    vi.stubEnv('PLAN_JOB_HOLD_SECRET',randomBytes(32).toString('hex'));
    expect((await receive(target,init)).status).toBe(403);
    vi.stubEnv('PLAN_JOB_HOLD_MODE',undefined);
    return receive(target,init);
  });
  await expect(runner.takeOwnership(take())).rejects.toThrow('PLAN_JOB_CLOSED');
  const send=vi.fn(receive),a=await driver(send);
  for(const override of [{site:'different'},{baseline:randomUUID()},{domain:'storage'},
    {resource:'legacy-routes'},{epoch:null},{challenge:'wrong'},{extra:true}])
    await expect(a.inspectOwnership({...inspect(),...override})).rejects.toThrow('PLAN_JOB_CLOSED');
  await expect((await driver(send,{...env,PLAN_JOB_HOLD_ORIGIN:'https://alternate.invalid'}))
    .takeOwnership(take())).rejects.toThrow('PLAN_JOB_CLOSED');
  expect(send).not.toHaveBeenCalled();
  expect(mocks.service).not.toHaveBeenCalled();
});

it('denies a reused signing key and produces no acknowledgement on a disabled route',async()=>{
  const statuses:number[]=[];
  vi.stubEnv('PLAN_WAKEUP_SECRET',env.PLAN_JOB_HOLD_SECRET);
  const a=await driver(async(t,i)=>{
    const r=await receive(t,i);
    expect(r.headers.get('x-job-ack')).toBeNull();
    statuses.push(r.status);
    return r;
  });
  await expect(a.takeOwnership(take())).rejects.toThrow('PLAN_JOB_CLOSED');
  vi.stubEnv('PLAN_JOB_HOLD_MODE',undefined);
  await expect(a.takeOwnership(take())).rejects.toThrow('PLAN_JOB_CLOSED');
  expect(statuses).toEqual([503,404]);
  expect(mocks.service).not.toHaveBeenCalled();
});

it('rejects an unsigned 204, a reflected proof, or a stale receipt for the same installation',async()=>{
  let previous!:Response;
  const a=await driver(async(target,init)=>{
    previous=await receive(target,init);
    return previous.clone();
  });
  await a.inspectOwnership(inspect());
  for(const send of [async()=>previous.clone(),async()=>new Response(null,{status:204}),
    async(_target:string,init:RequestInit)=>new Response(null,{status:204,headers:{
      'x-job-epoch':epoch,'x-job-ack':new Headers(init.headers).get('x-job-proof')!,
    }})]){
    await expect((await driver(send)).inspectOwnership(inspect())).rejects.toThrow('PLAN_JOB_CLOSED');
  }
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
});

it('fails closed on primary errors, mixed receipts, late replies and an offline release',async()=>{
  const a=await driver();
  for(const value of [{error:{code:'55000'}},{error:null,data:null},
    {error:null,data:{challenge:nonce(),installation,epoch}}]){
    mocks.rpc.mockResolvedValueOnce(value);
    await expect(a.inspectOwnership(inspect())).rejects.toThrow('PLAN_JOB_CLOSED');
  }
  await expect(a.inspectOwnership({...inspect(),epoch:randomUUID()})).rejects.toThrow('PLAN_JOB_CLOSED');
  const late=await driver(async(t,i)=>{
    const good=await receive(t,i);
    vi.spyOn(Date,'now').mockReturnValue(Date.now()+15000);
    return good;
  });
  await expect(late.inspectOwnership(inspect())).rejects.toThrow('PLAN_JOB_CLOSED');
});

it('refuses a redirect, changed URL or Location even with authentic proof headers',async()=>{
  for(const kind of ['status','location','url','redirected']){
    const send=vi.fn(async(target:string,init:RequestInit)=>{
      const good=await receive(target,init);
      const reply=new Response(null,{status:kind==='status'?307:204,headers:good.headers});
      if(kind==='location')reply.headers.set('location','https://other.invalid');
      if(kind==='url')Object.defineProperty(reply,'url',{value:'https://other.invalid'});
      if(kind==='redirected')Object.defineProperty(reply,'redirected',{value:true});
      return reply;
    });
    const a=await driver(send);
    await expect(a.takeOwnership(take())).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  }
});
