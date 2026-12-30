import { createHash, createHmac } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST } from '../vercel-app/app/api/cron/plan-wakeups/route';

const stubs=vi.hoisted(()=>({service:vi.fn(),rpc:vi.fn(),prepare:vi.fn(),fetch:vi.fn()}));
vi.mock('../vercel-app/lib/server-auth',()=>({createServiceClient:stubs.service}));
vi.mock('../vercel-app/app/api/cron/plan-prepare/route',()=>({POST:stubs.prepare}));

const endpoint='/api/cron/plan-wakeups';
const url='https://scheduler.invalid'+endpoint;
const tick=1900000;
const secret='abcd0123'.repeat(8);
const first='a0a00000-0000-4000-8000-000000000001';
const second='b0b00000-0000-4000-a000-000000000002';
const nonce='a1'.repeat(16);
const sign=(mode:string,t=String(tick),path=endpoint,key=secret)=>createHmac('sha256',Buffer.from(key,'hex'))
  .update(['v2','POST',path,t,mode,nonce].join('\n')).digest('hex');
const headers=(mode='active',t=String(tick))=>({'x-plan-nonce':nonce,'x-plan-tick':t,'x-plan-proof':sign(mode,t)});
const call=(init:RequestInit={},target=url)=>POST(new Request(target,{method:'POST',headers:headers(),...init}));
const receipt=(tickets:unknown[]=[],mode='active')=>({mode,tick,tickets});
const ok=(data:unknown)=>({data,error:null});
const completed=()=>new Response(null,{status:204});
async function check(response:Response,status:number) {
  expect(response.status).toBe(status);
  expect(response.headers.get('cache-control')).toContain('no-store');
  expect(response.headers.has('location')).toBe(false);
  if(status===204)expect(response.headers.get('x-plan-ack')).toBe(createHmac('sha256',Buffer.from(secret,'hex'))
    .update(['v2','ACK',endpoint,String(tick),process.env.PLAN_WAKEUP_MODE,nonce].join('\n')).digest('hex'));
  else expect(response.headers.has('x-plan-ack')).toBe(false);
  expect(await response.text()).toBe('');
}

beforeEach(()=>{
  vi.resetAllMocks();
  vi.spyOn(Date,'now').mockReturnValue(tick*30000+500);
  vi.stubGlobal('fetch',stubs.fetch);
  vi.stubEnv('PLAN_WAKEUP_RECEIPT','nonce-v2');
  vi.stubEnv('PLAN_WAKEUP_MODE','active');
  vi.stubEnv('PLAN_WAKEUP_SECRET',secret);
  stubs.service.mockReturnValue({rpc:stubs.rpc});
  stubs.rpc.mockResolvedValue(ok(receipt()));
  stubs.prepare.mockImplementation(async()=>completed());
});
afterEach(()=>{
  expect(stubs.fetch).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('accepts the real timer signature in both modes and never forwards an incoming request',async()=>{
  const moduleName='../cloudflare/plan-prepare-timer-v3.mjs';
  const {planTimer}=await import(moduleName);
  for (const [mode,protocol] of [['shadow',undefined],['shadow','nonce-v2'],['active','nonce-v2']] as const){
    vi.stubEnv('PLAN_WAKEUP_RECEIPT',protocol);
    stubs.prepare.mockClear();
    const now=tick*30000+6000;
    vi.spyOn(Date,'now').mockReturnValue(now);
    vi.stubEnv('PLAN_WAKEUP_MODE',mode);
    stubs.rpc.mockResolvedValueOnce(ok(receipt(mode==='active'?[first]:[],mode)));
    let wakeSecond!: () => void;
    const untilSecond=new Promise<void>(resolve=>{wakeSecond=resolve;});
    let time=now;
    stubs.rpc.mockResolvedValueOnce(ok({tick:tick+1,tickets:[],mode}));
    const origin='https://test-stub.vercel.app';
    const timer=planTimer({scheduledTime:tick*30000-5000,cron:'* * * * *',noRetry:vi.fn()},
      {PLAN_WAKEUP_MODE:mode,PLAN_WAKEUP_SECRET:secret,PLAN_WAKEUP_ORIGIN:origin,PLAN_WAKEUP_RECEIPT:protocol},{
        pin:createHash('sha256').update(origin).digest('hex'),
        now:()=>time,async delay(ms:number){
          await untilSecond;
          time+=ms;
          vi.spyOn(Date,'now').mockReturnValue(time);
        },
        async send(target:string,init:RequestInit){
          try{return await POST(new Request(target,init));}
          finally{wakeSecond();}
        }
      });
    await timer;
    expect(stubs.rpc.mock.calls.slice(-2)).toEqual([tick,tick+1].map(n=>
      ['server_plan_wakeups',{p_mode:mode,p_tick:n}]));
    expect(stubs.prepare).toHaveBeenCalledTimes(mode==='active'?1:0);
  }
});

it('chooses a mode per slot and authenticates the switch point before any allocation',async()=>{
  const moduleName='../cloudflare/plan-prepare-timer-v3.mjs';
  const {planTimer}=await import(moduleName);
  const origin='https://test-stub.vercel.app',start=60_000_000;
  for (const [cut,server,blocked] of [[0,0,false],[1,1,false],[2,2,false],[2,3,true],[1,1,true]] as const) {
    const policy='handoff@'+String(start+cut);
    vi.stubEnv('PLAN_WAKEUP_MODE','handoff@'+String(start+server));
    stubs.prepare.mockClear();
    stubs.rpc.mockClear();
    stubs.rpc.mockImplementation(async(_name,{p_tick,p_mode})=>{
      if (blocked) return {data:null,error:{message:'unavailable'}};
      return ok({mode:p_mode,tick:p_tick,tickets:p_mode==='active'?[p_tick===start?first:second]:[]});
    });
    const slots:number[]=[];
    let advance!:()=>void;
    const firstDone=new Promise<void>(resolve=>{advance=resolve;});
    let time=start*30000+6000;
    vi.mocked(Date.now).mockImplementation(()=>time);
    const run=planTimer({scheduledTime:start*30000-5000,cron:'* * * * *',noRetry:vi.fn()},
      {PLAN_WAKEUP_MODE:policy,PLAN_WAKEUP_SECRET:secret,PLAN_WAKEUP_ORIGIN:origin,PLAN_WAKEUP_RECEIPT:'nonce-v2'},
      {pin:createHash('sha256').update(origin).digest('hex'),now:()=>time,
        async delay(ms:number){await firstDone;time+=ms;},
        async send(target:string,init:RequestInit){
          try{
            const response=await POST(new Request(target,init));
            slots.push(response.status);
            return response;
          }finally{advance();}
        }});
    if(blocked)await expect(run).rejects.toThrow('PLAN_TIMER_CLOSED');
    else await run;
    const status=cut!==server?403:blocked?503:204;
    expect(slots).toEqual([status,status]);
    expect(stubs.rpc.mock.calls).toEqual(cut!==server?[]:[0,1].map(offset=>
      ['server_plan_wakeups',{p_mode:offset<cut?'shadow':'active',p_tick:start+offset}]));
    expect(stubs.prepare).toHaveBeenCalledTimes(blocked?0:2-cut);
  }
});

it('is absent unless both the exact mode and a lowercase 32-byte key are set',async()=>{
  for (const mode of [undefined,'','ACTIVE','off','shadow ','handoff','handoff@01234567',
      'handoff@60000000 ','handoff@6000000','handoff@1800000000']){
    vi.stubEnv('PLAN_WAKEUP_MODE',mode);
    await check(await call(),404);
  }
  vi.stubEnv('PLAN_WAKEUP_MODE','active');
  for (const key of [undefined,'',secret.toUpperCase(),secret.slice(1),secret+'1','g'.repeat(64)]){
    vi.stubEnv('PLAN_WAKEUP_SECRET',key);
    await check(await call(),404);
  }
  expect(stubs.service).not.toHaveBeenCalled();
  expect(stubs.prepare).not.toHaveBeenCalled();
});

it('rejects noncanonical requests, different ticks, cross-mode proofs, duplicates and every nonempty body',async()=>{
  for (const suffix of ['?job=1','?','#x','/','-other']) await check(await call({},url+suffix),403);
  const duplicate=new Headers(headers());
  duplicate.append('x-plan-proof',sign('active'));
  for (const h of [new Headers(),new Headers({'x-plan-tick':String(tick),'x-plan-proof':sign('active')}),
    ...['',nonce+'a',nonce.toUpperCase(),'00'.repeat(16)].map(value=>({...headers(),'x-plan-nonce':value})),
    headers('shadow'),headers('active',String(tick-1)),headers('active',String(tick+1)),
    headers('active','0'+tick),duplicate,...['x','0'.repeat(64),sign('active').toUpperCase(),
      sign('active',String(tick),'/api/cron/plan-prepare'),sign('active',String(tick),endpoint,'11'.repeat(32))]
      .map(proof=>({...headers(),'x-plan-proof':proof}))]){
    await check(await call({headers:h}),403);
  }
  for(const init of [{method:'GET'},{body:'{}'},{body:' '},{headers:{...headers(),'content-length':'1'}},
    {body:JSON.stringify({ticket:first}),headers:{...headers(),'content-length':'0'}}])
    await check(await call(init),403);
  expect(stubs.service).not.toHaveBeenCalled();
  expect(stubs.prepare).not.toHaveBeenCalled();
});

it('passes the signed shadow mode to the RPC and refuses to execute even well-formed shadow tickets',async()=>{
  vi.stubEnv('PLAN_WAKEUP_MODE','shadow');
  stubs.rpc.mockResolvedValueOnce(ok(receipt([],'shadow'))).mockResolvedValueOnce(ok(receipt([first],'shadow')));
  await check(await call({headers:{...headers('shadow'),'content-length':'0'},body:''}),204);
  expect(stubs.rpc).toHaveBeenCalledExactlyOnceWith('server_plan_wakeups',{p_tick:tick,p_mode:'shadow'});
  await check(await call({headers:headers('shadow')}),503);
  await check(await call({headers:headers('shadow')}),503);
  await check(await call(),403);
  expect(stubs.prepare).not.toHaveBeenCalled();
});

it('validates every field and the complete batch before the first local dispatch',async()=>{
  for (const data of [null,undefined,{},[],[receipt()],{...receipt(),tick:String(tick)},
    {...receipt(),tick:tick-1},{...receipt(),tick:tick+1},{...receipt(),extra:true},{...receipt(),tickets:null},
    {mode:'active',tick},receipt([],'shadow'),receipt([first,second,first]),receipt([first,first]),
    receipt([first,first.toUpperCase()]),receipt([first,'bad']),receipt([first,{}]),receipt([first,null]),
    receipt([first,second.replace('-4000-','-1000-')]),receipt([first,second.replace('-a000-','-f000-')])]){
    stubs.rpc.mockResolvedValueOnce(ok(data));
    await check(await call(),503);
  }
  expect(stubs.prepare).not.toHaveBeenCalled();
});

it('dispatches each validated ticket once locally, with no inherited URL, proof, cookie or client credentials',async()=>{
  await check(await call(),204);
  expect(stubs.prepare).not.toHaveBeenCalled();
  stubs.rpc.mockResolvedValueOnce(ok(receipt([first,second])));
  await check(await call({headers:{...headers(),cookie:'ignore',authorization:'ignore',host:'untrusted.invalid'}}),204);
  expect(stubs.rpc.mock.calls).toEqual(Array(2).fill(['server_plan_wakeups',{p_tick:tick,p_mode:'active'}]));
  expect(stubs.prepare).toHaveBeenCalledTimes(2);
  for (const [i,ticket] of [first,second].entries()){
    const request=stubs.prepare.mock.calls[i][0] as Request;
    expect(request.url).toBe('https://internal.invalid/api/cron/plan-prepare');
    expect(request.method).toBe('POST');
    expect(Object.fromEntries(request.headers)).toEqual({'content-type':'application/json'});
    expect(await request.text()).toBe(JSON.stringify({ticket}));
  }
});

it('rejects missing clients, failed or lost RPC replies and aborted calls without retries or detail',async()=>{
  stubs.service.mockReturnValueOnce(null).mockImplementationOnce(()=>{throw Error('private');});
  await check(await call(),503);
  await check(await call(),503);
  await check(await call({signal:AbortSignal.abort()}),503);
  expect(stubs.rpc).not.toHaveBeenCalled();
  stubs.rpc.mockRejectedValueOnce(Error('private')).mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({data:receipt([first]),error:{message:'private'}});
  for (let i=0;i<3;i++) await check(await call(),503);
  expect(stubs.rpc).toHaveBeenCalledTimes(3);
  expect(stubs.prepare).not.toHaveBeenCalled();
});

it('does not start any job after the admission tick, key, mode or request changes during the RPC',async()=>{
  const controller=new AbortController();
  for (const change of [()=>controller.abort(),()=>vi.stubEnv('PLAN_WAKEUP_MODE','shadow'),
    ()=>vi.stubEnv('PLAN_WAKEUP_SECRET','00'.repeat(32)),()=>vi.mocked(Date.now).mockReturnValue((tick+1)*30000)]){
    vi.stubEnv('PLAN_WAKEUP_MODE','active');
    vi.stubEnv('PLAN_WAKEUP_SECRET',secret);
    stubs.rpc.mockImplementationOnce(async()=>{change();return ok(receipt([first,second]));});
    await check(await call(controller.signal.aborted?{}:{signal:controller.signal}),503);
  }
  expect(stubs.rpc).toHaveBeenCalledTimes(4);
  expect(stubs.prepare).not.toHaveBeenCalled();
});

it('never replays a lost or refused local preparation and waits for both dispatches',async()=>{
  for(const response of [undefined,new Response('private',{status:403}),new Response(null,{status:200}),
    new Response(null,{status:503}),Error('private')]){
    stubs.rpc.mockResolvedValueOnce(ok(receipt([first,second])));
    stubs.prepare.mockImplementationOnce(async()=>{if(response instanceof Error)throw response;return response;});
    await check(await call(),503);
    expect(stubs.prepare).toHaveBeenCalledTimes(2);
    stubs.prepare.mockClear();
  }
  expect(stubs.rpc).toHaveBeenCalledTimes(5);
});

it('never negotiates a protocol or falls back to an unsigned receipt',async()=>{
  const proof=createHmac('sha256',Buffer.from(secret,'hex'))
    .update(['v1','POST',endpoint,String(tick),'active'].join('\n')).digest('hex');
  await check(await call({headers:{'x-plan-tick':String(tick),'x-plan-proof':proof}}),403);
  for (const protocol of [undefined,'','v1','nonce-v2 ']){
    vi.stubEnv('PLAN_WAKEUP_RECEIPT',protocol);
    await check(await call(),404);
    await check(await call({headers:{'x-plan-tick':String(tick),'x-plan-proof':proof}}),404);
  }
  expect(stubs.service).not.toHaveBeenCalled();
  expect(stubs.rpc).not.toHaveBeenCalled();
  expect(stubs.prepare).not.toHaveBeenCalled();
});
