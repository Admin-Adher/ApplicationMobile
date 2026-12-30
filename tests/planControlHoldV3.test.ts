import {randomBytes,randomUUID} from 'node:crypto';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {POST} from '../vercel-app/app/api/cron/plan-control-hold/route';

const mocks=vi.hoisted(()=>({service:vi.fn(),rpc:vi.fn(),fetch:vi.fn()}));
vi.mock('../vercel-app/lib/server-auth',()=>({createServiceClient:mocks.service}));

const pilot={org:randomUUID(),site:'pilot',baseline:randomUUID()};
const resources=['cutover','membership-writers','review-writers','postgres-ddl'];
const nonce=()=>randomBytes(16).toString('hex');
const common={PLAN_CONTROL_HOLD_MODE:'guarded-v1',PLAN_CONTROL_HOLD_ORIGIN:'https://buildtrack-mobile.vercel.app'};
const pins=resources.map(resource=>{
  const prefix='PLAN_CONTROL_HOLD_'+resource.replaceAll('-','_').toUpperCase();
  const scope={...pilot,adapter:randomUUID()},epoch=randomUUID(),installation=randomUUID();
  const secret=randomBytes(32).toString('hex');
  const env={...common,PLAN_CONTROL_HOLD_RESOURCE:resource,[prefix+'_SCOPE']:JSON.stringify(scope),
    [prefix+'_SECRET']:secret};
  const take=()=>({org:scope.org,site:scope.site,domain:'control',resource,adapter:scope.adapter,
    installation,challenge:nonce()});
  const inspect=()=>({...take(),epoch,baseline:pilot.baseline,hold:randomUUID()});
  return {env,resource,scope,epoch,secret,installation,take,inspect,prefix};
});
const receive=async(target:string,init:RequestInit)=>POST(new Request(target,init));
async function driver(pin= pins[0],send:typeof receive=receive){
  const moduleName='../cloudflare/plan-exclusion-control-v3.mjs';
  const {createControlDriver}=await import(moduleName);
  return createControlDriver(pin.env,send);
}
beforeEach(()=>{
  vi.resetAllMocks();
  vi.stubGlobal('fetch',mocks.fetch);
  vi.stubEnv('PLAN_CONTROL_HOLD_MODE',common.PLAN_CONTROL_HOLD_MODE);
  for(const pin of pins){
    vi.stubEnv(pin.prefix+'_SCOPE',JSON.stringify(pin.scope));
    vi.stubEnv(pin.prefix+'_SECRET',pin.secret);
  }
  mocks.service.mockReturnValue({rpc:mocks.rpc});
  mocks.rpc.mockImplementation(async(_name,{p_challenge,p_installation,p_resource})=>({
    data:{epoch:pins.find(p=>p.resource===p_resource)!.epoch,challenge:p_challenge,
      installation:p_installation,resource:p_resource},error:null,
  }));
});
afterEach(()=>{
  expect(mocks.fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();vi.unstubAllEnvs();vi.unstubAllGlobals();
});

for(const pin of pins)it('binds only the pinned '+pin.resource+' epoch and refuses forwarded writes',async()=>{
  const send=vi.fn(receive);
  const a=await driver(pin,send),opening=pin.take();
  expect(await a.takeOwnership(opening)).toEqual({...opening,epoch:pin.epoch,inFlight:0});
  const q=pin.inspect();
  expect(await a.inspectOwnership(q)).toEqual({...q,inFlight:0});
  const command={...pin.take(),epoch:pin.epoch,request:randomUUID(),token:nonce()};
  expect(await a.execute(command,'never forward this')).toEqual({...command,outcome:'declined',expires:null});
  expect(await a.resolve(command)).toEqual({...command,outcome:'declined',expires:null});
  expect(send).toHaveBeenCalledTimes(4);
  for(const [url,init] of send.mock.calls){
    expect(url).toBe(common.PLAN_CONTROL_HOLD_ORIGIN+'/api/cron/plan-control-hold');
    expect(init).toMatchObject({method:'POST',redirect:'manual',cache:'no-store',credentials:'omit'});
    expect(init.body).toBeUndefined();
    for(const value of [pilot.org,pilot.site,command.token,'never forward this',pin.secret])
      expect(JSON.stringify(init)).not.toContain(value);
  }
  expect(mocks.rpc.mock.calls.map(([name,args])=>[name,args])).toEqual([opening,q,command,command].map((v,i)=>
    ['server_plan_control_hold_v3',{p_org:pilot.org,p_site:pilot.site,p_adapter:pin.scope.adapter,p_baseline:pilot.baseline,
      p_resource:pin.resource,p_installation:pin.installation,p_epoch:i===0?null:pin.epoch,p_challenge:v.challenge,p_time:expect.any(Number)}]));
});

it('rejects alternate resources, stale requests, unknown scopes, changed body and alternate host before the RPC',async()=>{
  const pin=pins[0],statuses:number[]=[];
  const runner=await driver(pin,async(target,init)=>{
    for(const [field,value] of [['resource','membership-writers'],['resource','postgres-ddl'],['resource','d1-ddl'],
        ['time',String(Date.now()-11000)],['epoch',randomUUID()]]){
      const headers=new Headers(init.headers);
      headers.set('x-control-'+field,value);
      statuses.push((await receive(target,{...init,headers})).status);
    }
    statuses.push((await receive(target,{...init,body:'x'})).status);
    statuses.push((await receive(target+'?x=1',init)).status);
    statuses.push((await receive(target.replace(common.PLAN_CONTROL_HOLD_ORIGIN,'https://different.invalid'),init)).status);
    vi.stubEnv(pin.prefix+'_SCOPE',JSON.stringify({...pin.scope,site:'different'}));
    statuses.push((await receive(target,init)).status);
    vi.stubEnv(pin.prefix+'_SCOPE',JSON.stringify(pin.scope));
    vi.stubEnv(pin.prefix+'_SECRET',randomBytes(32).toString('hex'));
    statuses.push((await receive(target,init)).status);
    vi.stubEnv('PLAN_CONTROL_HOLD_MODE',undefined);
    return receive(target,init);
  });
  await expect(runner.takeOwnership(pin.take())).rejects.toThrow('PLAN_CONTROL_CLOSED');
  expect(statuses).toEqual(Array(10).fill(403));
  const send=vi.fn(receive),a=await driver(pin,send);
  for(const override of [{site:'different'},{baseline:randomUUID()},{domain:'storage'},
    {resource:'review-writers'},{resource:'d1-ddl'},{epoch:null},{challenge:'wrong'},{extra:true}])
    await expect(a.inspectOwnership({...pin.inspect(),...override})).rejects.toThrow('PLAN_CONTROL_CLOSED');
  await expect((await driver({...pin,env:{...pin.env,PLAN_CONTROL_HOLD_ORIGIN:'https://alternate.invalid'}},send))
    .takeOwnership(pin.take())).rejects.toThrow('PLAN_CONTROL_CLOSED');
  expect(send).not.toHaveBeenCalled();
  expect(mocks.service).not.toHaveBeenCalled();
});

it('denies a reused signing key and produces no acknowledgement on a disabled route',async()=>{
  const statuses:number[]=[];
  vi.stubEnv(pins[1].prefix+'_SECRET',pins[0].secret);
  const a=await driver(pins[0],async(t,i)=>{
    const r=await receive(t,i);
    statuses.push(r.status);
    return r;
  });
  await expect(a.takeOwnership(pins[0].take())).rejects.toThrow('PLAN_CONTROL_CLOSED');
  vi.stubEnv('PLAN_CONTROL_HOLD_MODE',undefined);
  await expect(a.takeOwnership(pins[0].take())).rejects.toThrow('PLAN_CONTROL_CLOSED');
  expect(statuses).toEqual([503,404]);
  expect(mocks.service).not.toHaveBeenCalled();
});

it('rejects unsigned, reflected, stale, cross-resource or failed observations',async()=>{
  const pin=pins[0];
  let previous!:Response;
  const a=await driver(pin,async(target,init)=>{
    previous=await receive(target,init);
    return previous.clone();
  });
  await a.inspectOwnership(pin.inspect());
  for(const send of [async()=>previous.clone(),async()=>new Response(null,{status:204}),
    async(_target:string,init:RequestInit)=>new Response(null,{status:204,headers:{
      'x-control-epoch':pin.epoch,'x-control-ack':new Headers(init.headers).get('x-control-proof')!,
    }})]){
    await expect((await driver(pin,send)).inspectOwnership(pin.inspect())).rejects.toThrow('PLAN_CONTROL_CLOSED');
  }
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
  const q=pin.inspect();
  for(const value of [{error:{code:'55000'}},{error:null,data:null},
    {error:null,data:{challenge:q.challenge,installation:q.installation,epoch:q.epoch,resource:'review-writers'}}]){
    mocks.rpc.mockResolvedValueOnce(value);
    await expect(a.inspectOwnership(q)).rejects.toThrow('PLAN_CONTROL_CLOSED');
  }
  await expect(a.inspectOwnership({...pin.inspect(),epoch:randomUUID()})).rejects.toThrow('PLAN_CONTROL_CLOSED');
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
    const a=await driver(pins[0],send);
    await expect(a.takeOwnership(pins[0].take())).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  }
});
