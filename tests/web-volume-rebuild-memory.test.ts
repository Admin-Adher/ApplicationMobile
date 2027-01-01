import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterEach,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import type {PlanMemory} from '../lib/copilot/plan-intelligence';

const mocks=vi.hoisted(()=>({service:vi.fn(),sign:vi.fn(),configured:vi.fn()}));
vi.mock('../vercel-app/lib/server-auth',()=>({createServiceClient:mocks.service}));
vi.mock('../vercel-app/lib/r2',()=>({isR2Configured:mocks.configured}));
vi.mock('../vercel-app/lib/r2-signing',()=>({r2Client:()=>({sign:mocks.sign})}));

const sheets=['a','b'].map(id=>({org:'private-org',site:'private-site',plan:'plan-'+id,asset:'asset-'+id}));
const key='1f'.repeat(32);
const polygon=[{x:10,y:15},{x:20,y:15},{x:20,y:25},{x:10,y:25}];
const first={kind:'room',label:'SALLE A',id:'local-a',x:15,y:20,polygon,originalPoint:{x:14,y:20},originalPolygon:[]};
const second={kind:'room',label:'SALLE B',id:'local-b',x:15,y:20,polygon,candidate:true,inferred:true,reference:'B.03'};
const expected=[
  {version:0,revisions:[],references:[first],metersPerWidth:14.25},
  {version:0,revisions:[],references:[second]},
];
const ok=(data:unknown)=>({status:200,data,error:null});
const failed=(status:number)=>({status,error:{message:'unavailable'},data:null});
type Read=(pair:typeof sheets,signal:AbortSignal,key:string)=>Promise<PlanMemory[]>;
type ResponseData=ReturnType<typeof ok>|ReturnType<typeof failed>;
let publicationMemory:Read;
const read=(signal=new AbortController().signal)=>publicationMemory(sheets,signal,key);

describe('encrypted shared plan memory for a private publication',()=>{
  let cache:Uint8Array<ArrayBuffer>|undefined;
  const get=vi.fn<(request:Request)=>Promise<Response>>();
  const write=vi.fn<(request:Request)=>Promise<Response>>();
  const reply=vi.fn<(name:string,plan:string,signal:AbortSignal)=>ResponseData|Promise<ResponseData>>();
  const rpc=vi.fn((name:string,args:Record<string,string>)=>({
    abortSignal:(signal:AbortSignal)=>reply(name,args.p_plan,signal),
  }));
  function normal(name:string,plan:string){
    const a=plan===sheets[0].plan;
    if(name==='plan_review_memory')return ok({version:4,revisions:[{action:'reject',pin:'personal'}],
      ...(a?{metersPerWidth:14.25}:{})});
    return ok([{source_plan:'other',features:[{kind:'note',label:'other page'}]},
      {source_plan:plan,features:[{...(a?first:second),notes:'personal',owner:'personal',pins:[{}]}]}]);
  }
  beforeAll(async()=>{
    const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/lib/volume-rebuild-memory.ts')).href;
    publicationMemory=(await import(/* @vite-ignore */ url)).publicationMemory;
  });
  beforeEach(()=>{
    cache=undefined;
    vi.clearAllMocks();
    vi.stubEnv('VERCEL_ENV','production');
    vi.stubEnv('R2_ACCOUNT_ID','a'.repeat(32));
    vi.stubEnv('R2_BUCKET','test-bucket');
    mocks.configured.mockReturnValue(true);
    mocks.service.mockReturnValue({rpc});
    mocks.sign.mockImplementation((url,init)=>new Request(url,init));
    reply.mockImplementation(normal);
    get.mockImplementation(async()=>cache?new Response(cache,{headers:{etag:'"v1"'}}):new Response(null,{status:404}));
    write.mockImplementation(async req=>{
      cache=new Uint8Array(await req.arrayBuffer());
      return new Response(null,{status:200,headers:{etag:'"v1"'}});
    });
    vi.stubGlobal('fetch',async(req:Request)=>{
      if(!(req instanceof Request)||!['GET','PUT'].includes(req.method))throw Error('unsigned');
      return req.method==='GET'?get(req):write(req);
    });
  });
  afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();vi.unstubAllGlobals();});

  it('uses only exact active local rows and anonymous calibration, projecting out personal feedback',async()=>{
    expect(await read()).toEqual(expected);
    expect(rpc).toHaveBeenCalledTimes(4);
    for(const {org,site,asset,plan} of sheets){
      const params={p_org:org,p_site:site,p_plan:plan,p_asset:asset,p_page:1};
      expect(rpc).toHaveBeenCalledWith('plan_room_candidates',params);
      expect(rpc).toHaveBeenCalledWith('plan_review_memory',{...params,
        p_owner:'00000000-0000-0000-0000-000000000000',p_version:null,p_review:null});
    }
    const req=write.mock.calls[0][0];
    expect(req.url).toMatch(/\/private\/volume-rebuild-v1\/[a-f0-9]{64}\.bin$/);
    expect(req.headers.get('if-none-match')).toBe('*');
    expect(req.headers.get('cache-control')).toBe('private, no-store');
    expect(req.headers.get('content-type')).toBe('application/octet-stream');
    for(const value of [first.label,second.id,key,'personal',...Object.values(sheets[0])]){
      expect(req.url).not.toContain(value);
      expect(Buffer.from(cache!).includes(value)).toBe(false);
    }
    expect(await read()).toEqual(expected);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('updates both sheets together with the prior ETag, and never retries a competing write',async()=>{
    await read();
    const before=cache;
    reply.mockImplementation((name,plan)=>name==='plan_room_candidates'&&plan===sheets[0].plan
      ?ok([{source_plan:plan,features:[{...first,label:'SALON'}]}]):normal(name,plan));
    write.mockResolvedValueOnce(new Response(null,{status:412}));
    await expect(read()).rejects.toThrow();
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1][0].headers.get('if-match')).toBe('"v1"');
    expect(cache).toBe(before);
    const changed=await read();
    expect(changed[0].references?.[0].label).toBe('SALON');
    expect(cache).not.toEqual(before);
    reply.mockReturnValue(failed(522));
    expect(await read()).toEqual(changed);
    expect(write).toHaveBeenCalledTimes(3);
  });

  it('serves the last entire pair on temporary outages, without mixing a partially updated result',async()=>{
    reply.mockReturnValue(failed(504));
    await expect(read()).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
    reply.mockImplementation(normal);
    await read();
    reply.mockImplementation((name,plan)=>plan===sheets[0].plan?failed(504):
      name==='plan_review_memory'?ok({metersPerWidth:25}):normal(name,plan));
    expect(await read()).toEqual(expected);
    vi.useFakeTimers();
    reply.mockImplementation(()=>new Promise(()=>{}));
    const pending=read();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await pending).toEqual(expected);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('fails closed on revocation, missing references, invalid geometry or configuration even during another timeout',async()=>{
    await read();
    const local=(features:unknown[])=>ok([{source_plan:sheets[0].plan,features}]);
    for(const bad of [failed(403),failed(500),ok([]),ok([{source_plan:'another',features:[first]}]),
      local([]),local([first,first]),local([{...first,kind:'note'}]),local([{...first,polygon:[{x:0,y:0}]}]),
      local([{...first,x:101}]),local([{...first,originalPoint:null}])]){
      reply.mockImplementation((name,plan)=>plan!==sheets[0].plan?failed(522):
        name==='plan_room_candidates'?bad:normal(name,plan));
      await expect(read()).rejects.toThrow('PUBLICATION_SOURCE');
    }
    reply.mockImplementation(name=>name==='plan_review_memory'?ok({code:'FORBIDDEN'}):failed(522));
    await expect(read()).rejects.toThrow('PUBLICATION_SOURCE');
    mocks.service.mockReturnValue(null);
    await expect(read()).rejects.toThrow();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('rejects altered ciphertext, wrong keys and copied objects from a different asset or environment',async()=>{
    await read();
    const different=[sheets[0],{...sheets[1],asset:'replaced'}];
    await expect(publicationMemory(different,new AbortController().signal,key)).rejects.toThrow('PUBLICATION_STORAGE');
    await expect(publicationMemory(sheets,new AbortController().signal,'ad'.repeat(32))).rejects.toThrow('PUBLICATION_STORAGE');
    vi.stubEnv('VERCEL_ENV','development');
    await expect(read()).rejects.toThrow('PUBLICATION_STORAGE');
    vi.stubEnv('VERCEL_ENV','production');
    cache![20]^=1;
    await expect(read()).rejects.toThrow('PUBLICATION_STORAGE');
    expect(write).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledTimes(4);
  });

  it('rejects partial, oversized or unavailable R2 reads instead of blind replacement',async()=>{
    for(const bad of [new Response(null,{status:503}),new Response(null,{status:206}),
      new Response('missing etag'),new Response(new Uint8Array(421000),{headers:{etag:'"ok"'}}),
      new Response('wrong length',{headers:{etag:'"ok"','content-length':'609'}})]){
      get.mockResolvedValueOnce(bad);
      await expect(read()).rejects.toThrow();
    }
    expect(write).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('requires two distinct authorized scopes, a 256-bit secret and a live cancellation signal',async()=>{
    const controller=new AbortController();
    await expect(publicationMemory([sheets[0]],controller.signal,key)).rejects.toThrow();
    await expect(publicationMemory([sheets[0],sheets[0]],controller.signal,key)).rejects.toThrow();
    await expect(publicationMemory(sheets,controller.signal,'short')).rejects.toThrow();
    controller.abort();
    await expect(read(controller.signal)).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });
});
