import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterEach,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import {CopilotError} from '../vercel-app/lib/copilot-input';

const mocks=vi.hoisted(()=>({service:vi.fn(),auth:vi.fn(),gate:vi.fn(),scope:vi.fn(),file:vi.fn(),
  limit:vi.fn(),configured:vi.fn(),sign:vi.fn()}));
vi.mock('../vercel-app/lib/server-auth',()=>({createServiceClient:mocks.service,authenticateRequest:mocks.auth,
  enforcePrivateMediaClient:mocks.gate}));
vi.mock('../vercel-app/lib/copilot-scope',()=>({openScope:mocks.scope,resolveFile:mocks.file}));
vi.mock('../vercel-app/lib/rateLimit',()=>({checkRateLimit:mocks.limit}));
vi.mock('../vercel-app/lib/r2',()=>({isR2Configured:mocks.configured}));
vi.mock('../vercel-app/lib/r2-signing',()=>({r2Client:()=>({sign:mocks.sign})}));

const sheet={owner:'test-reader',projectId:'test-site',planId:'test-plan',assetId:'test-asset',page:3};
const read={...sheet,action:'read'};
const elevation={ceiling:2.9,opening:2.25,wardrobe:2.35,nightstand:.52,headboard:1.3,headboardBase:.1,
  counter:.78,basinRim:.86,tubRim:.54};
const save={...read,action:'save',revision:'',elevation};
const empty={elevation:null,revision:'',canEdit:true};
const saved={elevation,revision:'v1',canEdit:true};
const authority={userId:read.owner,organizationId:'test-org',membershipStatus:'active',role:'conducteur',permissionsOverride:{}};
const scope={org:authority.organizationId,projectId:read.projectId,canCreate:true};
const file={assetId:read.assetId,url:'https://test.invalid/private-drawing'};
const status=(code:number)=>new Response(null,{status:code});
const object=(text:string,etag='"v1"',length=String(Buffer.byteLength(text)))=>
  new Response(text,{headers:{etag,'content-length':length}});
const request=(data:unknown,type='application/json; charset=utf-8',signal?:AbortSignal)=>
  new Request('https://test.invalid/api/volume-elevation',{method:'POST',headers:{'content-type':type},
    body:typeof data==='string'?data:JSON.stringify(data),signal});

describe('POST /api/volume-elevation',()=>{
  let post:(request:Request)=>Promise<Response>;
  let initialElevation:(input:typeof sheet,org:string,canEdit:boolean,signal:AbortSignal)=>Promise<unknown>;
  const send=vi.fn<typeof fetch>();
  const objects=new Map<string,{body:string;tag:string}>();
  const writes:Request[]=[];
  function login(patch:Partial<typeof authority>={}){
    const auth={authority:{...authority,...patch},supabase:{}};
    mocks.auth.mockResolvedValue(auth);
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
    // Keep the server entry point out of the native TypeScript graph.
    const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/app/api/volume-elevation/route.ts')).href;
    post=(await import(/* @vite-ignore */ url)).POST;
    const storage=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/lib/volume-elevation-store.ts')).href;
    initialElevation=(await import(/* @vite-ignore */ storage)).initialElevation;
  });
  beforeEach(()=>{
    vi.stubGlobal('fetch',send);
    vi.stubEnv('R2_ACCOUNT_ID','d'.repeat(32));vi.stubEnv('R2_BUCKET','test-bucket');
    vi.stubEnv('VERCEL_ENV','production');
    mocks.service.mockReturnValue({});
    login();
    mocks.gate.mockResolvedValue({allowed:true});
    mocks.scope.mockResolvedValue(scope);
    mocks.file.mockResolvedValue(file);
    mocks.limit.mockReturnValue({allowed:true});
    mocks.configured.mockReturnValue(true);
    mocks.sign.mockImplementation(async(url:string,init:RequestInit)=>new Request(url,init));
    send.mockImplementation(async req=>{
      if(!(req instanceof Request))throw Error('Unsigned operation');
      if(req.method==='GET'){
        const found=objects.get(req.url);
        return found?object(found.body,found.tag):status(404);
      }
      if(req.method!=='PUT')return status(405);
      const body=await req.text(),prior=objects.get(req.url);
      if(prior?req.headers.get('if-match')!==prior.tag:req.headers.get('if-none-match')!=='*')return status(412);
      writes.push(req);
      const tag='"v'+writes.length+'"';
      objects.set(req.url,{body,tag});
      return new Response(null,{headers:{etag:tag}});
    });
  });
  afterEach(()=>{
    objects.clear();writes.length=0;
    vi.useRealTimers();vi.unstubAllEnvs();vi.unstubAllGlobals();vi.resetAllMocks();
  });

  it('accepts only the two exact schemas before consulting an account or storage',async()=>{
    for(const bad of ['{','',null,[],{...read,action:'publish'},{...read,org:'test-other'},{...read,revision:''},
      {...read,elevation},{...read,action:'save'},{...read,owner:' a'},{...read,owner:'reader\n'},
      {...read,projectId:'x'.repeat(256)},{...read,planId:'\ud800'},{...read,assetId:''},
      ...[null,0,1.5,10000,'1'].map(page=>({...read,page})),
      ...[null,undefined,4,'*','"v1"','a'.repeat(101),'x\nx'].map(revision=>({...save,revision})),
      ...[null,{},[],{...elevation,extra:3},{...elevation,counter:.3},{...elevation,opening:3.1},
        {...elevation,headboardBase:1},{...elevation,ceiling:'2.9'}].map(elevation=>({...save,elevation})),
      ' '.repeat(4096)+JSON.stringify(save)])await check(request(bad),400);
    await check(request(read,'text/plain'),400);
    expect(mocks.auth).not.toHaveBeenCalled();
    expect(mocks.sign).not.toHaveBeenCalled();
  });
  it('checks caller RLS and the exact plan asset before reading the private object',async()=>{
    const auth=login(),req=request(read);
    expect(await check(req)).toEqual(empty);
    expect(mocks.auth).toHaveBeenCalledWith(req,{}, {reportUnavailable:true,checkMediaClient:true});
    expect(mocks.gate).toHaveBeenCalledWith(req,auth.supabase);
    const input={task:'plan',lang:'fr',projectId:read.projectId,planId:read.planId,assetId:read.assetId,page:read.page};
    expect(mocks.scope).toHaveBeenCalledWith(auth,input,true);
    expect(mocks.file).toHaveBeenCalledWith(auth,scope,input);
    expect(mocks.file.mock.calls[0][2]).toBe(mocks.scope.mock.calls[0][1]);
    expect(mocks.file.mock.invocationCallOrder[0]).toBeLessThan(mocks.sign.mock.invocationCallOrder[0]);
    expect(send).toHaveBeenCalledTimes(1);expect(objects.size).toBe(0);
  });
  it('denies unavailable, anonymous, inactive, cross-account, stale, blocked and rate-limited requests',async()=>{
    mocks.service.mockReturnValueOnce(null);await check(request(read),503);
    mocks.auth.mockResolvedValueOnce(null);await check(request(read),401);
    mocks.auth.mockResolvedValueOnce({...login(),mediaGate:{allowed:false,status:426}});await check(request(save),426);
    mocks.gate.mockResolvedValueOnce({allowed:false,status:503});await check(request(read),503);
    login({membershipStatus:'suspended'});await check(request(read),403);
    login();await check(request({...save,owner:'someone-else'}),403);
    mocks.limit.mockReturnValueOnce({allowed:false});await check(request(save),429);
    mocks.scope.mockRejectedValueOnce(new CopilotError('FORBIDDEN'));await check(request(read),403);
    mocks.scope.mockResolvedValueOnce({...scope,org:'other'});await check(request(read),403);
    mocks.scope.mockResolvedValueOnce({...scope,projectId:'other'});await check(request(save),403);
    mocks.file.mockRejectedValueOnce(new CopilotError('FORBIDDEN'));await check(request(save),403);
    mocks.file.mockResolvedValueOnce({...file,assetId:'old'});await check(request(read),403);
    expect(mocks.sign).not.toHaveBeenCalled();expect(send).not.toHaveBeenCalled();
  });
  it('shares one page across authorised members while respecting explicit create and edit denials',async()=>{
    expect(await check(request(save))).toEqual(saved);
    for(const role of ['admin','super_admin','conducteur','chef_equipe']){
      const editor=role!=='chef_equipe',owner='member-'+role;
      login({role,userId:owner});
      expect(await check(request({...read,owner}))).toEqual({...saved,canEdit:editor});
      if(!editor)await check(request({...save,owner,revision:'v1'}),403);
      for(const field of ['canCreate','canEdit']){
        login({role,userId:owner,permissionsOverride:{[field]:false}});
        expect(await check(request({...read,owner}))).toEqual({...saved,canEdit:false});
        await check(request({...save,owner,revision:'v1'}),403);
      }
    }
    login();mocks.scope.mockResolvedValue({...scope,canCreate:false});
    await check(request({...save,revision:'v1'}),403);
    expect(writes).toHaveLength(1);
  });
  it('stores the nine numbers alone and conditionally updates the unquoted version exactly once',async()=>{
    expect(await check(request(save))).toEqual(saved);
    const [create]=writes;
    expect(create.url).toMatch(/^https:\/\/d{32}\.r2\.cloudflarestorage\.com\/test-bucket\/private\/volume-elevation-v1\/[a-f0-9]{64}\.json$/);
    expect(create.headers.get('if-none-match')).toBe('*');
    expect(create.headers.has('if-match')).toBe(false);
    expect(create.headers.get('cache-control')).toBe('private, no-store');
    expect(JSON.parse(objects.get(create.url)!.body)).toEqual(elevation);
    await check(request(save),409);
    const changed={...elevation,nightstand:.58};
    expect(await check(request({...save,elevation:changed,revision:'v1'}))).toEqual({elevation:changed,revision:'v2',canEdit:true});
    expect(writes[1].headers.get('if-match')).toBe('"v1"');
    expect(writes[1].headers.has('if-none-match')).toBe(false);
    await check(request({...save,revision:'v1'}),409);
    expect(writes).toHaveLength(2);
    expect(await check(request(read))).toEqual({elevation:changed,revision:'v2',canEdit:true});
    await check(request({...save,page:4,revision:'v2'}),409);
    expect(objects.size).toBe(1);
  });
  it('lets exactly one of two simultaneous creates or updates win',async()=>{
    for(const revision of ['','v1']){
      let release!:()=>void;
      const waiting=new Promise<void>(resolve=>{release=resolve;});
      const get=async()=>{
        const found=[...objects.values()][0];
        await waiting;
        return found?object(found.body,found.tag):status(404);
      };
      send.mockImplementationOnce(get).mockImplementationOnce(()=>{
        release();return get();
      });
      const results=await Promise.all([.42,.61].map(nightstand=>
        post(request({...save,revision,elevation:{...elevation,nightstand}}))));
      expect(results.map(r=>r.status).sort()).toEqual([200,409]);
      const winner=await results.find(r=>r.status===200)!.json();
      expect(await check(request(read))).toEqual(winner);
      expect(await results.find(r=>r.status===409)!.json()).toEqual({});
    }
    expect(writes).toHaveLength(2);
  });
  it('renews the plan permission check after reading a valid revision',async()=>{
    expect(await check(request(save))).toEqual(saved);
    expect(await check(request(read))).toEqual(saved);
    mocks.file.mockRejectedValueOnce(new CopilotError('FORBIDDEN'));
    await check(request({...save,revision:'v1'}),403);
    expect(mocks.file).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenCalledTimes(3);
    expect(writes).toHaveLength(1);
  });
  it('isolates environments, branches, organisations, sites, sheets, replacements and pages',async()=>{
    await check(request(save));
    const lookup=async(patch:Partial<typeof read>={})=>{
      const data={...read,...patch};
      const org='test-org';
      login({organizationId:org});
      mocks.scope.mockResolvedValue({...scope,org,projectId:data.projectId});
      mocks.file.mockResolvedValue({...file,assetId:data.assetId});
      expect(await check(request(data))).toEqual(empty);
    };
    for(const patch of [{projectId:'second'},{page:1},{planId:'different'},{assetId:'replaced'}])await lookup(patch);
    login({organizationId:'other'});mocks.scope.mockResolvedValue({...scope,org:'other'});mocks.file.mockResolvedValue(file);
    expect(await check(request(read))).toEqual(empty);
    vi.stubEnv('VERCEL_ENV','preview');vi.stubEnv('VERCEL_GIT_COMMIT_REF','');
    await check(request(read),503);
    vi.stubEnv('VERCEL_GIT_COMMIT_REF','one');await lookup();
    vi.stubEnv('VERCEL_GIT_COMMIT_REF','two');await lookup();
    vi.stubEnv('VERCEL_ENV','development');await lookup();
    expect(new Set(mocks.sign.mock.calls.map(([url])=>url)).size).toBe(9);
  });
  it('does not replace invalid storage or treat outages and malformed metadata as an empty sheet',async()=>{
    mocks.configured.mockReturnValueOnce(false);await check(request(save),503);
    expect(mocks.sign).not.toHaveBeenCalled();
    const data=JSON.stringify(elevation);
    for(const bad of [status(500),status(403),status(206),object('null'),object('x'),object('{}'),new Response(data),
      object(data,'W/"weak"'),object(data,'"v1"','1'),object(data,'"v1"','1000'),object(data,'"v1"','2048'),
      new Response(data,{headers:{etag:'"v1"','content-encoding':'gzip'}}),
      new Response(data,{headers:{etag:'"v1"','content-range':'bytes 0-5/100'}}),
      new Response(data.padEnd(1025),{headers:{etag:'"v1"'}}),
      object(JSON.stringify({...elevation,label:'extra'}))]){
      send.mockResolvedValueOnce(bad);
      await check(request({...save,revision:'v1'}),503);
    }
    expect(mocks.sign.mock.calls.every(([,args])=>args.method==='GET')).toBe(true);
  });
  it('accepts a bounded multi-chunk identity response with no declared length and preserves the CAS tag',async()=>{
    const bytes=new TextEncoder().encode(JSON.stringify(elevation).padEnd(1024));
    const stream=()=>new Response(new ReadableStream<Uint8Array>({start(controller){
      for(const chunk of [bytes.slice(0,40),new Uint8Array(0),bytes.slice(40)])controller.enqueue(chunk);
      controller.close();
    }}),{headers:{etag:'"v1"','content-encoding':'identity'}});
    send.mockResolvedValueOnce(stream());
    expect(await check(request(read))).toEqual(saved);
    expect((send.mock.calls[0][0] as Request).headers.get('accept-encoding')).toBe('identity');
    send.mockResolvedValueOnce(stream()).mockResolvedValueOnce(new Response(null,{headers:{etag:'"v2"'}}));
    expect(await check(request({...save,revision:'v1'}))).toEqual({...saved,revision:'v2'});
    expect((send.mock.calls[2][0] as Request).headers.get('if-match')).toBe('"v1"');
  });
  it('returns an initial read for the exact authorized sheet, distinguishing absence from failure',async()=>{
    const signal=new AbortController().signal;
    const load=()=>initialElevation(sheet,scope.org,false,signal);
    expect(await load()).toEqual({...sheet,...empty,canEdit:false});
    send.mockResolvedValueOnce(new Response(JSON.stringify(elevation),{headers:{etag:'"v1"'}}));
    expect(await load()).toEqual({...sheet,...saved,canEdit:false});
    send.mockResolvedValueOnce(object(JSON.stringify(elevation),'W/"v1"'));
    expect(await load()).toBeUndefined();
    send.mockResolvedValueOnce(status(503));
    expect(await load()).toBeUndefined();
    expect(mocks.sign.mock.calls.every(([,args])=>args.method==='GET')).toBe(true);
    expect(send).toHaveBeenCalledTimes(4);
    for(const input of [{...sheet,assetId:''},{...sheet,page:0},{...sheet,owner:' a'},save]){
      expect(await initialElevation(input,scope.org,true,signal)).toBeUndefined();
    }
    expect(send).toHaveBeenCalledTimes(4);
  });
  it('cancels the optional initial read within 1200 ms even if the signer ignores cancellation',async()=>{
    vi.useFakeTimers();
    let resume!:(req:Request)=>void;
    mocks.sign.mockImplementationOnce(()=>new Promise<Request>(resolve=>{resume=resolve;}));
    const controller=new AbortController();
    const pending=initialElevation(sheet,scope.org,true,controller.signal);
    await vi.advanceTimersByTimeAsync(1199);
    const scopeSignal=mocks.sign.mock.calls[0][1].signal as AbortSignal;
    expect(scopeSignal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toBeUndefined();
    expect(scopeSignal.aborted).toBe(true);
    expect(controller.signal.aborted).toBe(false);
    resume(new Request('https://test.invalid/unreachable'));
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    expect(await initialElevation(sheet,scope.org,true,controller.signal)).toBeUndefined();
    expect(mocks.sign).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });
  it('releases a stalled initial response on navigation without a retry or an empty profile',async()=>{
    const controller=new AbortController(),cancel=vi.fn();
    let begin!:()=>void;
    const reading=new Promise<void>(resolve=>{begin=resolve;});
    send.mockImplementationOnce(async()=>{
      const body=new ReadableStream<Uint8Array>({
        start(stream){stream.enqueue(new TextEncoder().encode('{"ceiling":'));},
        pull(){begin();},cancel,
      });
      return new Response(body,{headers:{etag:'"v3"'}});
    });
    const pending=initialElevation(sheet,scope.org,true,controller.signal);
    await reading;
    controller.abort();
    expect(await pending).toBeUndefined();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('does not retry a contested, aborted or ambiguous write',async()=>{
    for(const code of [409,412,500,200]){
      send.mockResolvedValueOnce(status(404)).mockResolvedValueOnce(status(code));
      await check(request(save),code===409||code===412?409:503);
    }
    send.mockResolvedValueOnce(status(404)).mockRejectedValueOnce(new TypeError('offline'));
    await check(request(save),503);
    expect(send).toHaveBeenCalledTimes(10);
    expect(mocks.sign.mock.calls.filter(([,args])=>args.method==='PUT')).toHaveLength(5);
  });
  it('prevents a late write after client cancellation or a transport timeout',async()=>{
    const cancelled=new AbortController();cancelled.abort();
    await check(request(save,'application/json',cancelled.signal),503);
    expect(mocks.auth).not.toHaveBeenCalled();
    const abort=new AbortController();
    send.mockImplementationOnce(async()=>{abort.abort();return status(404);});
    await check(request(save,'application/json',abort.signal),503);
    vi.useFakeTimers();
    let resume!:(response:Response)=>void;
    send.mockImplementationOnce(()=>new Promise<Response>(resolve=>{resume=resolve;}));
    const pending=check(request(save),503);
    await vi.advanceTimersByTimeAsync(10000);await pending;
    resume(status(404));
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(writes).toHaveLength(0);
  });
});
