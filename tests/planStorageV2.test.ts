import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { beforeAll, beforeEach, afterEach, expect, it, vi } from 'vitest';

const mocks=vi.hoisted(()=>({
  head:vi.fn(),put:vi.fn(),get:vi.fn(),remove:vi.fn(),rpc:vi.fn(),fetch:vi.fn(),
  kv:vi.fn(),kvPut:vi.fn(),kvGet:vi.fn(),kvRemove:vi.fn(),
}));
vi.mock('../vercel-app/lib/r2',()=>({
  isR2Configured:()=>true,presignR2Read:mocks.get,presignR2Upload:mocks.put,
  headR2Object:mocks.head,deleteR2Object:mocks.remove,
}));
vi.mock('../vercel-app/lib/plan-worker-v2',()=>({
  planKVEnabled:mocks.kv,putPlanKV:mocks.kvPut,readPlanKV:mocks.kvGet,deletePlanKV:mocks.kvRemove,
}));
type Fixture = {rpc:typeof mocks.rpc};
let storage:{
  planStorageV2Enabled():boolean;
  runPlanTransport(client:Fixture,ticket:string):Promise<number>;
  readPreparedV2(client:Fixture|null,stored:unknown,asset:unknown,site:string,plan:string,canonical:boolean,
    comparison:boolean,signal?:AbortSignal):Promise<{part:unknown}|undefined>;
};
beforeAll(async()=>{
  const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/lib/plan-storage-v2.ts')).href;
  storage=await import(/* @vite-ignore */ url);
});
const part={
  images:['data:image/jpeg;base64,/9j/'],pageCount:2,pages:[{page:1,text:'Chambre'}],
  analysis:{width:800,height:500,features:[{id:'room',kind:'room',x:10,y:15,label:'110'}],
    lines:[[10,15,'110']],partial:true,underlay:[[{x:20,y:25}]]},
};
const payload=(data:unknown)=>gzipSync(JSON.stringify(data)).toString('base64');
const lease='00000000-0000-4000-8000-000000000001';
const ticket='00000000-0000-4000-8000-000000000002';
const job={lease,store:'r2',site:'s',plan:'p',org:'o',asset:'a',etag:'etag',status:'ready',
  source:{provider:'r2',ref:'btmedia://a',key:'original'},payload:payload(part)};
const asset={asset_id:'a',resource_type:'site_plans',resource_id:'p',object_key:'original',
  status:'ready',provider:'r2',organization_id:'o'};
const client={rpc:mocks.rpc};
const objects=new Map<string,Uint8Array>();
const prefix='private/plan-v2/'+lease+'/';
beforeEach(()=>{
  vi.resetAllMocks();
  vi.stubEnv('PLAN_READER_V2','1');
  vi.stubEnv('VERCEL_ENV','production');
  vi.stubGlobal('fetch',mocks.fetch);
  objects.clear();
  mocks.kv.mockReturnValue(true);
  mocks.kvPut.mockImplementation(async (path,body)=>{objects.set(path,body);});
  mocks.kvGet.mockImplementation(async path=>new Response(new Uint8Array(objects.get(path)!)));
  mocks.put.mockImplementation(async path=>({uploadUrl:'https://test.invalid/'+path}));
  mocks.get.mockImplementation(async path=>({url:'https://test.invalid/'+path}));
  mocks.remove.mockResolvedValue({ok:true});
  mocks.head.mockResolvedValue({ok:true,etag:'etag'});
  mocks.fetch.mockImplementation(async (url,options)=>{
    const path=new URL(url).pathname.slice(1);
    expect(options).toMatchObject({cache:'no-store',redirect:'error'});
    if (options.method==='PUT') {
      objects.set(path,options.body);
      return new Response(null,{status:200});
    }
    return objects.has(path) ? new Response(new Uint8Array(objects.get(path)!)) : new Response(null,{status:404});
  });
  mocks.rpc.mockResolvedValue({data:true});
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
async function publish(store='r2') {
  mocks.rpc.mockResolvedValueOnce({data:{...job,store}});
  expect(await storage.runPlanTransport(client,ticket)).toBe(204);
  const [name,args]=mocks.rpc.mock.calls.at(-1)!;
  expect(name).toBe('server_finish_plan_transport');
  expect(args.p_lease).toBe(lease);
  return {version:2,assetId:'a',etag:'etag',manifest:args.p_manifest};
}

it('keeps the transport off by default, including other preview branches',async()=>{
  vi.stubEnv('PLAN_READER_V2','0');
  vi.stubEnv('VERCEL_ENV','preview');
  vi.stubEnv('VERCEL_GIT_COMMIT_REF','main');
  expect(await storage.runPlanTransport(client,ticket)).toBe(403);
  expect(mocks.rpc).not.toHaveBeenCalled();
  vi.stubEnv('VERCEL_GIT_COMMIT_REF','perf/mobile-drawing-refresh-pressure');
  expect(storage.planStorageV2Enabled()).toBe(true);
});
it.each(['r2','kv'])('round-trips the page through %s and fetches two objects for comparison',async store=>{
  const stored=await publish(store);
  expect([...objects.keys()].sort()).toEqual(['detail.json.gz','geometry.json.gz','image.jpg'].map(n=>prefix+n));
  expect(Array.from(objects.get(prefix+'image.jpg')!)).toEqual([255,216,255]);
  expect(stored.manifest.store).toBe(store);
  const page=await storage.readPreparedV2(client,stored,asset,'s','p',true,false);
  expect(page).toEqual({version:1,planId:'p',assetId:'a',page:1,part});
  const get=store==='kv'?mocks.kvGet:mocks.get;
  expect(get).toHaveBeenCalledTimes(3);
  get.mockClear();
  const other=await storage.readPreparedV2(client,stored,asset,'s','p',true,true);
  expect(get.mock.calls.map(args=>args[0]).sort()).toEqual([prefix+'geometry.json.gz',prefix+'image.jpg']);
  const {width,height,features,partial}=part.analysis;
  expect(other?.part).toEqual({...part,pages:[],analysis:{width,height,features,partial,lines:[]}});
  expect(mocks.head).not.toHaveBeenCalled();
  expect(store==='kv'?mocks.put:mocks.kvPut).not.toHaveBeenCalled();
});
it('rejects crossed sites, organizations, assets, etags, paths and interrupted reads before fetching',async()=>{
  const stored=await publish();
  const open=(s=stored,a=asset,site='s')=>storage.readPreparedV2(client,s,a,site,'p',true,false);
  expect(await open(stored,asset,'other')).toBeUndefined();
  expect(await open(stored,{...asset,organization_id:'other'})).toBeUndefined();
  expect(await open(stored,{...asset,status:'archived'})).toBeUndefined();
  expect(await open({...stored,assetId:'other'})).toBeUndefined();
  expect(await open({...stored,etag:'changed'})).toBeUndefined();
  expect(await open({...stored,manifest:{...stored.manifest,id:'../../original'}})).toBeUndefined();
  expect(await storage.readPreparedV2(client,stored,asset,'s','p',true,false,AbortSignal.abort())).toBeUndefined();
  expect(mocks.get).not.toHaveBeenCalled();
});
it('verifies replaceable sources and only requeues the stale revision',async()=>{
  const stored=await publish();
  mocks.head.mockResolvedValue({ok:true,etag:'replaced'});
  expect(await storage.readPreparedV2(client,stored,{...asset,status:'legacy'},'s','p',true,false)).toBeUndefined();
  expect(mocks.get).not.toHaveBeenCalled();
  expect(mocks.rpc).toHaveBeenLastCalledWith('server_requeue_plan_preparation',{
    p_site:'s',p_plan:'p',p_asset:'a',p_old_etag:'etag',
  });
});
it('rejects a stale delegated source without an SQL requeue or private part read',async()=>{
  const stored=await publish();
  mocks.rpc.mockClear();
  mocks.head.mockResolvedValue({ok:true,etag:'replaced'});
  expect(await storage.readPreparedV2(null,stored,{...asset,status:'legacy'},'s','p',true,false)).toBeUndefined();
  expect(mocks.head).toHaveBeenCalledOnce();
  expect(mocks.get).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});
it('returns no page on a corrupted or missing object, including eventual KV visibility',async()=>{
  const stored=await publish();
  objects.set(prefix+'image.jpg',new Uint8Array([0,0,0]));
  expect(await storage.readPreparedV2(client,stored,asset,'s','p',true,false)).toBeUndefined();
  const kv=await publish('kv');
  mocks.kvGet.mockResolvedValue(new Response(null,{status:404}));
  expect(await storage.readPreparedV2(client,kv,asset,'s','p',true,false)).toBeUndefined();
});
it('refuses dynamic overlays and never publishes partial uploads',async()=>{
  const bad={...part,analysis:{...part.analysis,features:[{...part.analysis.features[0],pins:[12]}]}};
  mocks.rpc.mockResolvedValueOnce({data:{...job,payload:payload(bad)}}).mockResolvedValueOnce({data:job});
  expect(await storage.runPlanTransport(client,ticket)).toBe(503);
  expect(mocks.put).not.toHaveBeenCalled();
  mocks.fetch.mockResolvedValueOnce(new Response(null,{status:503}));
  expect(await storage.runPlanTransport(client,ticket)).toBe(503);
  expect(mocks.rpc.mock.calls.map(args=>args[0])).toEqual(['server_claim_plan_transport','server_claim_plan_transport']);
});
it.each(['r2','kv'])('removes only the three orphaned files in their original %s backend',async store=>{
  mocks.rpc.mockResolvedValueOnce({data:{lease:ticket,remove:lease,store}});
  expect(await storage.runPlanTransport(client,ticket)).toBe(204);
  const remove=store==='kv'?mocks.kvRemove:mocks.remove;
  expect(remove.mock.calls.map(a=>a[0]).sort()).toEqual(['detail.json.gz','geometry.json.gz','image.jpg'].map(n=>prefix+n));
  expect(mocks.rpc).toHaveBeenLastCalledWith('server_finish_plan_transport',{p_lease:ticket,p_manifest:null});
});
