import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterEach,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import {CopilotError} from '../vercel-app/lib/copilot-input';
import {exchange,parseProfile,profileKey,validMask,type ProfileChange,type StoreCall} from '../vercel-app/lib/volume-profile';

const change:ProfileChange={projectId:'test-site',owner:'test-reader',family:'unit',add:4,remove:0};
const read={...change,add:0};
const status=(n:number)=>new Response(null,{status:n});
const stored=(body:string,etag='"v1"',length='2')=>new Response(body,{headers:{etag,'content-length':length}});

describe('Private volume check profiles',()=>{
  it('accepts only disjoint byte masks and the exact profile schema',()=>{
    for(const family of ['collective','detached','unit']){
      const value={...change,add:128,remove:127,family};
      expect(parseProfile(value)).toEqual(value);
    }
    for(const value of [0,1,128,255])expect(validMask(value)).toBe(true);
    for(const bad of [false,null,undefined,NaN,Infinity,-1,.1,256,'1',[]]){
      expect(validMask(bad)).toBe(false);
      for(const field of ['add','remove'])expect(parseProfile({...change,[field]:bad})).toBeUndefined();
    }
    for(const bad of [null,[],{},'text',{...change,remove:5},{...change,family:'unknown'},
      {...change,planId:'extra'},{...change,org:'test-org'},{...change,owner:undefined}]){
      expect(parseProfile(bad)).toBeUndefined();
    }
    for(const bad of ['',' leading','trailing ','a\nb','x\0y','\ud800','\udfff','x'.repeat(256),42]){
      for(const field of ['projectId','owner'])expect(parseProfile({...change,[field]:bad})).toBeUndefined();
    }
  });

  it('isolates environments, organisations, accounts, projects and shape families in opaque keys',()=>{
    const key=(value=change,org='test-org',env='local')=>profileKey(env,org,value.owner,value);
    expect(key()).toBe(key({...read,remove:255}));
    const keys=[key(),key(change,'other'),key({...change,owner:'other'}),key({...change,projectId:'other'}),
      key({...change,family:'collective'}),key({...change,family:'detached'}),
      key(change,'test-org','production'),key(change,'test-org','preview/topic')];
    expect(new Set(keys).size).toBe(keys.length);
    for(const value of keys)expect(value).toMatch(/^private\/volume-checks-v1\/[0-9a-f]{64}\.bin$/);
    expect(()=>profileKey('local','test-org','other',change)).toThrow('DENIED');
    expect(()=>key(change,'')).toThrow('DENIED');
    expect(()=>key({...change,owner:''})).toThrow('DENIED');
  });
});

describe('Conditional writes of the private byte',()=>{
  it('does not create empty records or rewrite unchanged preferences',async()=>{
    const call=vi.fn<StoreCall>().mockResolvedValueOnce(status(404)).mockResolvedValueOnce(stored('84'));
    expect(await exchange(read,call)).toBe(0);
    expect(await exchange(change,call)).toBe(132);
    expect(call.mock.calls).toEqual([[{method:'GET'}],[{method:'GET'}]]);
  });
  it('merges simultaneous creates by rereading the winning value and its tag',async()=>{
    let value:string|undefined,conflicts=0;
    const call:StoreCall=async({method,headers,body})=>{
      if(method==='GET')return value===undefined?status(404):stored(value);
      if(headers?.['If-None-Match']==='*'&&value!==undefined){conflicts++;return status(412);}
      if(value!==undefined)expect(headers?.['If-Match']).toBe('"v1"');
      value=body;
      return status(200);
    };
    await Promise.all([exchange(change,call),exchange({...change,add:128},call)]);
    expect(conflicts).toBe(1);
    expect(value).toBe('84');
  });
  it.each([409,412])('preserves unrelated concurrent additions while clearing one category (%i)',async code=>{
    const call=vi.fn<StoreCall>().mockResolvedValueOnce(stored('04')).mockResolvedValueOnce(status(code))
      .mockResolvedValueOnce(stored('0c','"v2"')).mockResolvedValueOnce(status(200));
    expect(await exchange({...read,remove:4},call)).toBe(8);
    expect(call.mock.calls[1][0]).toMatchObject({method:'PUT',body:'00',headers:{'If-Match':'"v1"'}});
    expect(call.mock.calls[3][0]).toMatchObject({method:'PUT',body:'08',headers:{'If-Match':'"v2"'}});
  });
  it('bounds contention and never overwrites a malformed or inaccessible record',async()=>{
    const busy=vi.fn<StoreCall>(async({method})=>status(method==='GET'?404:412));
    await expect(exchange(change,busy)).rejects.toThrow('CONFLICT');
    expect(busy).toHaveBeenCalledTimes(6);
    for(const response of [status(403),status(500),status(206),stored('xz'),stored('C0'),stored('100'),
      stored('00','W/"v1"'),stored('00','"v1"','9'),new Response('00')]){
      const call=vi.fn<StoreCall>().mockResolvedValueOnce(response);
      await expect(exchange(change,call)).rejects.toThrow(/PROFILE|STORAGE/);
      expect(call).toHaveBeenCalledTimes(1);
    }
    const denied=vi.fn<StoreCall>().mockResolvedValueOnce(status(404)).mockResolvedValueOnce(status(403));
    await expect(exchange(change,denied)).rejects.toThrow('STORAGE');
    expect(denied).toHaveBeenCalledTimes(2);
  });
});

const userClient={};
const mocks=vi.hoisted(()=>({auth:vi.fn(),gate:vi.fn(),scope:vi.fn(),limit:vi.fn(),configured:vi.fn(),sign:vi.fn()}));
vi.mock('../vercel-app/lib/server-auth',()=>({createServiceClient:()=>userClient,authenticateRequest:mocks.auth,enforcePrivateMediaClient:mocks.gate}));
vi.mock('../vercel-app/lib/copilot-scope',()=>({openScope:mocks.scope}));
vi.mock('../vercel-app/lib/rateLimit',()=>({checkRateLimit:mocks.limit}));
vi.mock('../vercel-app/lib/r2',()=>({isR2Configured:mocks.configured}));
vi.mock('../vercel-app/lib/r2-signing',()=>({r2Client:()=>({sign:mocks.sign})}));

describe('POST /api/volume-checks',()=>{
  let post:(req:Request)=>Promise<Response>;
  const send=vi.fn<typeof fetch>();
  const user={authority:{userId:change.owner},supabase:{}};
  const request=(body=JSON.stringify(change),type='application/json; charset=utf-8',signal?:AbortSignal)=>
    new Request('https://test.invalid/api/volume-checks',{method:'POST',headers:{'content-type':type},body,signal});
  async function check(response:Response,code:number,mask?:number){
    expect(response.status).toBe(code);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await response.json()).toEqual(mask===undefined?{}:{mask});
  }
  beforeAll(async()=>{
    // Keep Next-only imports out of the Expo TypeScript graph.
    const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/app/api/volume-checks/route.ts')).href;
    post=(await import(/* @vite-ignore */ url)).POST;
  });
  beforeEach(()=>{
    vi.stubGlobal('fetch',send);
    vi.stubEnv('R2_ACCOUNT_ID','a'.repeat(32));
    vi.stubEnv('R2_BUCKET','fixture-bucket');
    vi.stubEnv('VERCEL_ENV','production');
    mocks.auth.mockResolvedValue(user);
    mocks.gate.mockResolvedValue({allowed:true});
    mocks.scope.mockResolvedValue({org:'test-org'});
    mocks.limit.mockReturnValue({allowed:true});
    mocks.configured.mockReturnValue(true);
    mocks.sign.mockImplementation(async(url:string,init:RequestInit)=>new Request(url,init));
    send.mockImplementation(async()=>status(404));
  });
  afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();vi.resetAllMocks();});

  it('rejects invalid and oversized input before authentication or storage',async()=>{
    for(const req of [request('{'),request(''),request(undefined,'text/plain'),
      request(JSON.stringify({...change,owner:'invalid '})),request(JSON.stringify({...change,mask:1})),
      request(' '.repeat(2048)+JSON.stringify(change))])await check(await post(req),400);
    expect(mocks.auth).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it('denies anonymous, cross-account, unsupported, rate-limited and out-of-scope requests before signing',async()=>{
    mocks.auth.mockResolvedValueOnce(null);
    await check(await post(request()),401);
    await check(await post(request(JSON.stringify({...change,owner:'other'}))),403);
    mocks.auth.mockResolvedValueOnce({...user,mediaGate:{allowed:false,status:403}});
    await check(await post(request()),403);
    mocks.gate.mockResolvedValueOnce({allowed:false,status:403});
    await check(await post(request()),403);
    mocks.limit.mockReturnValueOnce({allowed:false});
    await check(await post(request()),429);
    expect(mocks.scope).not.toHaveBeenCalled();
    mocks.scope.mockRejectedValueOnce(new CopilotError('FORBIDDEN'));
    await check(await post(request()),403);
    expect(mocks.sign).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it.each([426,503])('preserves media policy status %i without opening the project',async status=>{
    mocks.auth.mockResolvedValueOnce({...user,mediaGate:{allowed:false,status}});
    await check(await post(request()),status);
    mocks.gate.mockResolvedValueOnce({allowed:false,status});
    await check(await post(request()),status);
    expect(mocks.scope).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it('authorizes the target project and signs a private conditional create with just the mask',async()=>{
    send.mockResolvedValueOnce(status(404)).mockResolvedValueOnce(status(200));
    const req=request();
    await check(await post(req),200,4);
    expect(mocks.auth).toHaveBeenCalledWith(req,userClient,expect.objectContaining({checkMediaClient:true,reportUnavailable:true,combineMediaChecks:true}));
    expect(mocks.scope).toHaveBeenCalledWith(user,{task:'plan',projectId:change.projectId,lang:'fr'});
    expect(mocks.limit).toHaveBeenCalledWith('volume-profile:'+change.owner,45,60000);
    const key=profileKey('production','test-org',change.owner,change);
    const url='https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com/fixture-bucket/'+key;
    expect(mocks.sign).toHaveBeenCalledWith(url,expect.objectContaining({method:'GET'}));
    expect(mocks.sign).toHaveBeenCalledWith(url,expect.objectContaining({method:'PUT',body:'04',
      headers:{'If-None-Match':'*','Cache-Control':'private, no-store','Content-Type':'application/octet-stream'}}));
    for(const [req,init] of send.mock.calls){
      expect(req).toBeInstanceOf(Request);
      expect(init).toMatchObject({cache:'no-store',redirect:'error'});
    }
  });
  it('isolates production, local and different preview branches pointing to the same bucket',async()=>{
    for(const [env,branch] of [['production','a'],['development','a'],['preview','a'],['preview','b']]){
      vi.stubEnv('VERCEL_ENV',env);
      vi.stubEnv('VERCEL_GIT_COMMIT_REF',branch);
      await check(await post(request(JSON.stringify(read))),200,0);
    }
    expect(new Set(mocks.sign.mock.calls.map(([url])=>url)).size).toBe(4);
    expect(send).toHaveBeenCalledTimes(4);
  });
  it('refuses to share an ambiguous preview namespace without a branch',async()=>{
    vi.stubEnv('VERCEL_ENV','preview');
    vi.stubEnv('VERCEL_GIT_COMMIT_REF',undefined);
    await check(await post(request()),503);
    expect(mocks.sign).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it('expires a stalled project check, even when the dependency ignores abort and resolves late',async()=>{
    vi.useFakeTimers();
    try{
      let finish!:(v:object)=>void;
      mocks.scope.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
      const pending=post(request());
      await vi.advanceTimersByTimeAsync(8001);
      await check(await pending,503);
      expect(mocks.scope).toHaveBeenCalledOnce();
      finish({org:'test-org'});
      await vi.advanceTimersByTimeAsync(20);
      expect(mocks.sign).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    }finally{vi.useRealTimers();}
  });
  it('fails closed on unavailable dependencies, abort, corruption and exhausted retries',async()=>{
    mocks.auth.mockRejectedValueOnce(Error('private session details'));
    await check(await post(request()),503);
    mocks.configured.mockReturnValueOnce(false);
    await check(await post(request()),503);
    const stop=new AbortController();
    stop.abort();
    await check(await post(request(undefined,undefined,stop.signal)),503);
    expect(mocks.sign).not.toHaveBeenCalled();
    send.mockRejectedValueOnce(Error('private network details')).mockResolvedValueOnce(stored('xx'));
    await check(await post(request()),503);
    await check(await post(request()),503);
    send.mockImplementation(async req=>status((req as Request).method==='GET'?404:412));
    await check(await post(request()),503);
    expect(send).toHaveBeenCalledTimes(8);
  });
});
