import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterEach,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import {CopilotError} from '../vercel-app/lib/copilot-input';

const client={};
const mocks=vi.hoisted(()=>({auth:vi.fn(),gate:vi.fn(),scope:vi.fn(),limit:vi.fn(),configured:vi.fn(),sign:vi.fn()}));
vi.mock('../vercel-app/lib/server-auth',()=>({createServiceClient:()=>client,authenticateRequest:mocks.auth,
  enforcePrivateMediaClient:mocks.gate}));
vi.mock('../vercel-app/lib/copilot-scope',()=>({openScope:mocks.scope}));
vi.mock('../vercel-app/lib/rateLimit',()=>({checkRateLimit:mocks.limit}));
vi.mock('../vercel-app/lib/r2',()=>({isR2Configured:mocks.configured}));
vi.mock('../vercel-app/lib/r2-signing',()=>({r2Client:()=>({sign:mocks.sign})}));

const a={owner:'synthetic-reader-a',projectId:'synthetic-project-1'};
const b={owner:'synthetic-reader-b',projectId:'synthetic-project-2'};
const sample={kind:'basins',values:Array.from({length:24},(_,i)=>(i+2)*8)};
const contribute={...a,action:'contribute',samples:[sample]};
const learn={...contribute,action:'learn'};
const read={...a,action:'read'};
const withdraw={...a,action:'withdraw'};
const empty={models:[],contributed:false};
const status=(n:number)=>new Response(null,{status:n});
const request=(data:unknown,type='application/json; charset=utf-8',signal?:AbortSignal)=>
  new Request('https://test.invalid/api/volume-shapes',{method:'POST',headers:{'content-type':type},
    body:typeof data==='string'?data:JSON.stringify(data),signal});

describe('POST /api/volume-shapes',()=>{
  let post:(req:Request)=>Promise<Response>;
  let openingShapes:(owner:string,projectId:string,org:string,signal:AbortSignal)=>Promise<unknown>;
  const send=vi.fn<typeof fetch>();
  const objects=new Map<string,{body:string;tag:string}>();
  const writes:string[]=[];
  function login(identity:typeof a,org:string){
    const auth={authority:{userId:identity.owner},supabase:{}};
    mocks.auth.mockResolvedValue(auth);
    mocks.scope.mockResolvedValue({org,projectId:identity.projectId});
    return auth;
  }
  async function check(req:Request,code=200){
    const response=await post(req);
    expect(response.status).toBe(code);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    const data=await response.json();
    if(code!==200)expect(data).toEqual({});
    return data;
  }
  beforeAll(async()=>{
    // Keep the Next route out of Expo's static TypeScript graph.
    const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/app/api/volume-shapes/route.ts')).href;
    post=(await import(/* @vite-ignore */ url)).POST;
    const opening=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/lib/volume-opening-shapes.ts')).href;
    openingShapes=(await import(/* @vite-ignore */ opening)).openingShapes;
  });
  beforeEach(()=>{
    vi.stubGlobal('fetch',send);
    vi.stubEnv('R2_ACCOUNT_ID','b'.repeat(32));
    vi.stubEnv('R2_BUCKET','test-bucket');
    vi.stubEnv('VERCEL_ENV','production');
    login(a,'synthetic-org-a');
    mocks.gate.mockResolvedValue({allowed:true});
    mocks.limit.mockReturnValue({allowed:true});
    mocks.configured.mockReturnValue(true);
    mocks.sign.mockImplementation(async(url:string,init:RequestInit)=>new Request(url,init));
    // Exercise the real parser, contributor isolation and aggregation.
    // The test double handles only storage operations, never live requests.
    send.mockImplementation(async input=>{
      if(!(input instanceof Request))throw Error('Missing signed request');
      const current=objects.get(input.url);
      if(input.method==='GET'){
        return current?new Response(current.body,{headers:{etag:current.tag,
          'content-length':String(Buffer.byteLength(current.body))}}):status(404);
      }
      if(input.method!=='PUT')return status(405);
      if(current?input.headers.get('if-match')!==current.tag:input.headers.get('if-none-match')!=='*')return status(412);
      const body=await input.text();
      writes.push(body);
      objects.set(input.url,{body,tag:'"v'+writes.length+'"'});
      return status(200);
    });
  });
  afterEach(()=>{
    vi.useRealTimers();
    objects.clear();
    writes.length=0;
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  describe('Optional authorized sheet opening',()=>{
    const load=(identity=a,org='synthetic-org-a',signal=new AbortController().signal)=>
      openingShapes(identity.owner,identity.projectId,org,signal);
    it('uses the route object and returns only anonymous models plus the exact contributor flag',async()=>{
      expect(await load()).toEqual(empty);
      const model=await check(request(learn));
      expect(model.contributed).toBe(true);
      expect(model.models[0].values).not.toEqual(sample.values);
      send.mockClear();
      expect(await load()).toEqual(model);
      for(const identity of [b,{...a,owner:b.owner},{...a,projectId:b.projectId}]){
        expect(await load(identity)).toEqual({...model,contributed:false});
      }
      expect(await load(a,'synthetic-org-b')).toEqual({...model,contributed:false});
      expect(send).toHaveBeenCalledTimes(5);
      for(const [req,init] of send.mock.calls){
        expect(req).toBeInstanceOf(Request);
        const signed=req as Request;
        expect(signed.method).toBe('GET');
        expect(signed.body).toBeNull();
        expect(signed.headers.get('accept-encoding')).toBe('identity');
        expect(init).toMatchObject({redirect:'error',cache:'no-store'});
        expect(objects.has(signed.url)).toBe(true);
      }
      expect(mocks.limit).toHaveBeenCalledTimes(1);
      expect(mocks.auth).toHaveBeenCalledTimes(1);
      expect(writes).toHaveLength(1);
      await check(request(withdraw));
      expect(await load()).toEqual(empty);
      expect(writes).toHaveLength(2);
    });
    it('isolates preview branches and local data from production without a fallback key',async()=>{
      const model=await check(request(learn));
      vi.stubEnv('VERCEL_ENV','preview');
      vi.stubEnv('VERCEL_GIT_COMMIT_REF','branch-a');
      expect(await load()).toEqual(empty);
      expect(await check(request(learn))).toEqual(model);
      expect(await load()).toEqual(model);
      vi.stubEnv('VERCEL_GIT_COMMIT_REF','branch-b');
      expect(await load()).toEqual(empty);
      vi.stubEnv('VERCEL_GIT_COMMIT_REF','  ');
      expect(await load()).toBeUndefined();
      vi.stubEnv('VERCEL_ENV','development');
      expect(await load()).toEqual(empty);
      vi.stubEnv('VERCEL_ENV','production');
      expect(await load()).toEqual(model);
      expect(writes).toHaveLength(2);
    });
    it('rejects invalid scopes, missing storage and a non-GET signature before fetching',async()=>{
      mocks.configured.mockReturnValueOnce(false);
      expect(await load()).toBeUndefined();
      expect(await load({...a,owner:''})).toBeUndefined();
      expect(await load({...a,projectId:' bad'})).toBeUndefined();
      expect(await load(a,'')).toBeUndefined();
      expect(mocks.sign).not.toHaveBeenCalled();
      mocks.sign.mockResolvedValueOnce(new Request('https://test.invalid/',{method:'PUT'}));
      expect(await load()).toBeUndefined();
      expect(send).not.toHaveBeenCalled();
    });
    it('does not turn a failed or corrupt read into an empty model, retry or repair',async()=>{
      send.mockResolvedValueOnce(status(403)).mockResolvedValueOnce(status(503))
        .mockRejectedValueOnce(new TypeError('offline'))
        .mockResolvedValueOnce(new Response('{}',{headers:{etag:'"v1"','content-length':'2'}}));
      for(let i=0;i<4;i++)expect(await load()).toBeUndefined();
      expect(send).toHaveBeenCalledTimes(4);
      expect(writes).toHaveLength(0);
    });
    it('ignores a cancelled opening including cancellation while signing',async()=>{
      const controller=new AbortController();
      mocks.sign.mockImplementationOnce((url:string,init:RequestInit)=>{
        controller.abort();
        return new Request(url,init);
      });
      expect(await load(a,'org',controller.signal)).toBeUndefined();
      expect(await load(a,'org',controller.signal)).toBeUndefined();
      expect(mocks.sign).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalled();
    });
    it.each(['sign','fetch','body'])('bounds the full read to 600 ms even if %s ignores abort',async phase=>{
      vi.useFakeTimers();
      let release!:()=>void;
      if(phase==='sign')mocks.sign.mockImplementationOnce((url:string,init:RequestInit)=>
        new Promise(resolve=>{release=()=>resolve(new Request(url,init));}));
      if(phase==='fetch')send.mockImplementationOnce(()=>new Promise(resolve=>{release=()=>resolve(status(404));}));
      if(phase==='body')send.mockResolvedValueOnce(new Response(new ReadableStream({
        start(controller){release=()=>controller.close();},
      }),{headers:{etag:'"v1"','content-length':'2'}}));
      const done=vi.fn();
      const pending=load().then(done);
      await vi.advanceTimersByTimeAsync(599);
      expect(done).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(done).toHaveBeenCalledWith(undefined);
      expect(mocks.sign.mock.calls[0][1].signal.aborted).toBe(true);
      release();
      await vi.advanceTimersByTimeAsync(1);
      expect(send).toHaveBeenCalledTimes(phase==='sign'?0:1);
      expect(writes).toHaveLength(0);
    });
  });

  it('rejects malformed, oversized and noncanonical requests without authenticating or writing',async()=>{
    for(const body of ['{','',null,[],{...read,owner:' invalid'},{...read,projectId:''},{...read,samples:[]},
      {...withdraw,samples:[sample]},{...contribute,action:'automatic'},{...contribute,org:'caller-controlled'},
      {...contribute,asset:'not-accepted'},{...contribute,samples:[]},{...contribute,samples:[{...sample,x:17}]},
      {...contribute,samples:[{...sample,kind:'not-a-category'}]},
      {...contribute,samples:[{...sample,values:sample.values.slice(1)}]},
      {...contribute,samples:[{...sample,values:Array(24).fill(256)}]},
      {...learn,samples:[sample,{...sample,kind:'beds'}]},{...learn,samples:[]},
      {...contribute,samples:[sample,sample,sample]},' '.repeat(12288)+JSON.stringify(contribute)]){
      await check(request(body),400);
    }
    await check(request(contribute,'text/plain'),400);
    expect(mocks.auth).not.toHaveBeenCalled();
    expect(mocks.sign).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('requires a valid session, the current owner and a compatible private-media client',async()=>{
    mocks.auth.mockResolvedValueOnce(null);
    await check(request(read),401);
    await check(request({...contribute,owner:b.owner}),403);
    await check(request({...withdraw,owner:b.owner}),403);
    mocks.auth.mockResolvedValueOnce({authority:{userId:a.owner},mediaGate:{allowed:false,status:426}});
    await check(request(contribute),426);
    mocks.gate.mockResolvedValueOnce({allowed:false});
    await check(request(read),403);
    expect(mocks.scope).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('authorizes the exact project and rechecks access before every change',async()=>{
    const auth=login(a,'synthetic-org-a'),req=request(read);
    expect(await check(req)).toEqual(empty);
    expect(mocks.auth).toHaveBeenCalledWith(req,client,{checkMediaClient:true,reportUnavailable:true});
    expect(mocks.scope).toHaveBeenCalledWith(auth,{task:'plan',projectId:a.projectId,lang:'fr'});
    await check(request({...contribute,projectId:b.projectId}),403);
    mocks.scope.mockResolvedValueOnce({projectId:a.projectId});
    await check(request(withdraw),403);
    mocks.scope.mockRejectedValueOnce(new CopilotError('FORBIDDEN'));
    await check(request(contribute),403);
    expect(mocks.scope).toHaveBeenCalledTimes(4);
    expect(mocks.sign).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    expect(writes).toEqual([]);
  });

  it('enforces separate per-account read and write budgets before accessing the project',async()=>{
    mocks.limit.mockReturnValue({allowed:false});
    for(const body of [read,contribute,learn,withdraw])await check(request(body),429);
    expect(mocks.limit.mock.calls).toEqual([
      ['volume-shapes:read:'+a.owner,30,60000],
      ['volume-shapes:write:'+a.owner,8,60000],
      ['volume-shapes:write:'+a.owner,8,60000],
      ['volume-shapes:write:'+a.owner,8,60000],
    ]);
    expect(mocks.scope).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('makes one voluntary contribution useful on another project without returning individual records',async()=>{
    expect(await check(request(read))).toEqual(empty);
    expect(writes).toEqual([]);
    const own=await check(request(contribute));
    expect(own.contributed).toBe(true);
    expect(await check(request(contribute))).toEqual(own);
    expect(writes).toHaveLength(1);
    expect(writes[0]).not.toMatch(/synthetic-|projectId|owner|coordinates|https:/);
    login(b,'synthetic-org-b');
    const shared=await check(request({...b,action:'read'}));
    expect(shared).toEqual({contributed:false,models:[{kind:sample.kind,values:expect.any(Array)}]});
    expect(own).toEqual({...shared,contributed:true});
    const values:number[]=shared.models[0].values;
    expect(values).toHaveLength(24);
    expect(values.every(n=>Number.isInteger(n)&&n>=4&&n<=244&&n%16===4)).toBe(true);
    expect(values).not.toEqual(sample.values);
    expect(await check(request({...b,action:'withdraw'}))).toEqual(shared);
    expect(writes).toHaveLength(1);
    login(a,'synthetic-org-a');
    expect(await check(request(withdraw))).toEqual(empty);
    expect(await check(request(withdraw))).toEqual(empty);
    expect(writes).toHaveLength(2);
    login(b,'synthetic-org-b');
    expect(await check(request({...b,action:'read'}))).toEqual(empty);
    expect(objects.size).toBe(1);
    for(const [req,init] of send.mock.calls){
      expect(req).toBeInstanceOf(Request);
      expect(init).toMatchObject({redirect:'error',cache:'no-store'});
    }
  });

  it('adds one learned shape without resetting earlier choices and scopes revocation to the contributor and project',async()=>{
    const second={kind:'stairs',values:Array<number>(24).fill(80)};
    const first=await check(request(learn));
    expect(first).toEqual({models:[{kind:'basins',values:expect.any(Array)}],contributed:true});
    const both=await check(request({...learn,samples:[second]}));
    expect(both).toEqual({models:[...first.models,{kind:'stairs',values:Array<number>(24).fill(84)}],contributed:true});
    expect(writes).toHaveLength(2);
    const otherProject={...a,projectId:b.projectId};
    login(otherProject,'synthetic-org-a');
    const shared=await check(request({...otherProject,action:'read'}));
    expect(shared).toEqual({...both,contributed:false});
    expect(await check(request({...otherProject,action:'withdraw'}))).toEqual(shared);
    const otherAccount={...a,owner:b.owner};
    login(otherAccount,'synthetic-org-a');
    expect(await check(request({...otherAccount,action:'withdraw'}))).toEqual(shared);
    expect(writes).toHaveLength(2);
    login(a,'synthetic-org-a');
    expect(await check(request(withdraw))).toEqual(empty);
    expect(writes).toHaveLength(3);
  });

  it('keeps production, local and separate preview branches in distinct private objects',async()=>{
    for(const [env,branch] of [['production','main'],['preview','branch-a'],['preview','branch-b'],['development','main']]){
      vi.stubEnv('VERCEL_ENV',env);
      vi.stubEnv('VERCEL_GIT_COMMIT_REF',branch);
      expect(await check(request(read))).toEqual(empty);
      expect((await check(request(contribute))).contributed).toBe(true);
    }
    expect(objects.size).toBe(4);
    for(const url of objects.keys()){
      expect(url).toMatch(/^https:\/\/b{32}\.r2\.cloudflarestorage\.com\/test-bucket\/private\/volume-shapes-v1\/[a-f0-9]{64}\.json$/);
    }
    vi.stubEnv('VERCEL_ENV','production');
    expect((await check(request(read))).contributed).toBe(true);
    vi.stubEnv('VERCEL_ENV','preview');
    vi.stubEnv('VERCEL_GIT_COMMIT_REF',' ');
    await check(request(withdraw),503);
    expect(writes).toHaveLength(4);
  });

  it('fails closed on missing configuration, unavailable storage or unreadable objects',async()=>{
    mocks.configured.mockReturnValueOnce(false);
    await check(request(contribute),503);
    expect(send).not.toHaveBeenCalled();
    send.mockResolvedValueOnce(status(403));
    await check(request(contribute),503);
    send.mockResolvedValueOnce(new Response('{}',{headers:{etag:'"v1"','content-length':'2'}}));
    await check(request(contribute),503);
    expect(send).toHaveBeenCalledTimes(2);
    expect(writes).toEqual([]);
  });

  it('does not send a pending write if the request is cancelled while signing',async()=>{
    const controller=new AbortController();
    mocks.sign.mockImplementation(async(url:string,init:RequestInit)=>{
      const signed=new Request(url,init);
      if(init.method==='PUT')controller.abort();
      return signed;
    });
    await check(request(contribute,undefined,controller.signal),503);
    expect(send).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([]);
  });
});
