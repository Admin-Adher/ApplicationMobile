import { createHash, createHmac } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { beforeAll, beforeEach, afterEach, expect, it, vi } from 'vitest';

const mocks=vi.hoisted(()=>({
  head:vi.fn(),put:vi.fn(),get:vi.fn(),remove:vi.fn(),rpc:vi.fn(),fetch:vi.fn(),
  kv:vi.fn(),kvPut:vi.fn(),kvGet:vi.fn(),kvRemove:vi.fn(),isolated:vi.fn(),
}));
vi.mock('../vercel-app/lib/r2',()=>({
  isR2Configured:()=>true,presignR2Read:mocks.get,presignR2Upload:mocks.put,
  headR2Object:mocks.head,deleteR2Object:mocks.remove,
}));
vi.mock('../vercel-app/lib/plan-worker-v2',()=>({
  planKVEnabled:mocks.kv,putPlanKV:mocks.kvPut,readPlanKV:mocks.kvGet,deletePlanKV:mocks.kvRemove,readPackedPlanKV:mocks.isolated,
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
  vi.stubEnv('PLAN_KV_LAYOUT',undefined);
  vi.stubEnv('PLAN_READER_V3_KV_LAYOUT',undefined);
  vi.stubEnv('BUILDTRACK_PLAN_PACKED_SECRET',undefined);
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

const packedKey=prefix+'packed-v1.bin';
async function freezeKV(){
  const stored=await publish('kv');
  const data=Buffer.concat(['image.jpg','geometry.json.gz','detail.json.gz'].map(n=>objects.get(prefix+n)!));
  objects.set(packedKey,data);
  vi.stubEnv('PLAN_KV_LAYOUT','packed-v1');
  mocks.rpc.mockClear();
  const open=(compare=false)=>storage.readPreparedV2(client,stored,asset,'s','p',true,compare);
  return {stored,data,open};
}

function scopePacked(){
  vi.stubEnv('PLAN_KV_LAYOUT',undefined);
  vi.stubEnv('PLAN_READER_V3_KV_LAYOUT','packed-v1');
  vi.stubEnv('BUILDTRACK_PLAN_PACKED_SECRET','d'.repeat(64));
  vi.stubEnv('PLAN_READER_V3_MODE','active');
  vi.stubEnv('PLAN_READER_V3_SITE','s');
  vi.stubEnv('PLAN_READER_V3_ORG','o');
}

it('keeps split reads and shared KV and R2 conversions live alongside delegated packed reads',async()=>{
  const {stored,data,open}=await freezeKV();
  scopePacked();
  mocks.isolated.mockImplementation(()=>new Response(new Uint8Array(data)));
  const delegated=(compare=false)=>storage.readPreparedV2(null,stored,asset,'s','p',true,compare);
  const [pilot,other,comparison]=await Promise.all([delegated(),open(),delegated(true)]);
  expect(pilot?.part).toEqual(part);
  expect(other?.part).toEqual(part);
  expect(comparison?.part).toMatchObject({pages:[]});
  expect(mocks.isolated.mock.calls.map(args=>args[0])).toEqual([packedKey,packedKey]);
  expect(mocks.kvGet.mock.calls.map(args=>args[0])).toEqual(['image.jpg','geometry.json.gz','detail.json.gz'].map(n=>prefix+n));
  mocks.kvPut.mockClear();
  await publish('kv');
  await publish('r2');
  expect(mocks.kvPut).toHaveBeenCalledTimes(3);
  expect(mocks.put).toHaveBeenCalledTimes(3);
});

it('denies scope drift, mixed modes, corrupt data and a missing isolated service without any split read',async()=>{
  const {stored,data}=await freezeKV();
  const open=()=>storage.readPreparedV2(null,stored,asset,'s','p',true,false);
  for(const [key,value] of [['PLAN_READER_V3_SITE','other'],['PLAN_READER_V3_ORG','other'],
    ['PLAN_READER_V3_MODE','shadow'],['PLAN_KV_LAYOUT','packed-v1'],['PLAN_READER_V3_KV_LAYOUT','bad']]){
    scopePacked();
    vi.stubEnv(key,value);
    expect(await open()).toBeUndefined();
  }
  scopePacked();
  vi.stubEnv('PLAN_READER_V3_KV_LAYOUT',undefined);
  expect(await open()).toBeUndefined();
  expect(mocks.isolated).not.toHaveBeenCalled();
  scopePacked();
  const bad=new Uint8Array(data);
  bad[bad.length-1]^=1;
  mocks.isolated.mockResolvedValueOnce(new Response(bad)).mockRejectedValueOnce(Error('unavailable'));
  expect(await open()).toBeUndefined();
  expect(await open()).toBeUndefined();
  expect(mocks.isolated).toHaveBeenCalledTimes(2);
  expect(mocks.kvGet).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('signs the isolated GET with a separate key on the pinned store and disallows mixed operations',async()=>{
  const worker=await vi.importActual<typeof import('../vercel-app/lib/plan-worker-v2')>('../vercel-app/lib/plan-worker-v2');
  const signal=new AbortController().signal;
  scopePacked();
  vi.stubEnv('BUILDTRACK_PLAN_STORE_SECRET','a'.repeat(64));
  vi.stubEnv('BUILDTRACK_PLAN_READER_SECRET','b'.repeat(64));
  mocks.fetch.mockResolvedValue(new Response(null));
  await worker.readPackedPlanKV(packedKey,signal);
  await worker.readPlanKV(prefix+'image.jpg',signal);
  const [url,init]=mocks.fetch.mock.calls[0];
  expect(new URL(url).hostname.split('.')[0]).toBe('buildtrack-plan-packed');
  expect(new URL(url).origin).not.toBe(new URL(mocks.fetch.mock.calls[1][0]).origin);
  expect(init).toMatchObject({method:'GET',redirect:'error',cache:'no-store'});
  expect(init.headers['X-BT-Sig']).toBe(createHmac('sha256','d'.repeat(64))
    .update(['GET','/'+packedKey,init.headers['X-BT-Time'],'-'].join('\n')).digest('hex'));
  await expect(worker.readPackedPlanKV(prefix+'image.jpg',signal)).rejects.toThrow('STORE');
  await expect(worker.readPlanKV(packedKey,signal)).rejects.toThrow('STORE');
  await expect(worker.deletePlanKV(packedKey,signal)).rejects.toThrow('STORE');
  for(const secret of ['a'.repeat(64),'b'.repeat(64),'bad',undefined]){
    vi.stubEnv('BUILDTRACK_PLAN_PACKED_SECRET',secret);
    await expect(worker.readPackedPlanKV(packedKey,signal)).rejects.toThrow('STORE');
  }
  expect(mocks.fetch).toHaveBeenCalledTimes(2);
});

it('reads one bounded packed KV object in exact layer order for either view',async()=>{
  const {open}=await freezeKV();
  expect((await open())?.part).toEqual(part);
  const {width,height,features,partial}=part.analysis;
  expect((await open(true))?.part).toEqual({...part,pages:[],analysis:{width,height,features,partial,lines:[]}});
  expect(mocks.kvGet.mock.calls.map(args=>args[0])).toEqual([packedKey,packedKey]);
  expect(mocks.get).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('authenticates every packed slice even for comparison, but never inflates comparison detail',async()=>{
  const {open,stored,data}=await freezeKV();
  const start=stored.manifest.image.bytes+stored.manifest.geometry.bytes;
  for(const at of [0,stored.manifest.image.bytes,start]){
    const bad=Buffer.from(data);
    bad[at]^=1;
    objects.set(packedKey,bad);
    expect(await open(true)).toBeUndefined();
  }
  const invalidDetail=Buffer.alloc(stored.manifest.detail.bytes);
  stored.manifest.detail.sha256=createHash('sha256').update(invalidDetail).digest('hex');
  objects.set(packedKey,Buffer.concat([data.subarray(0,start),invalidDetail]));
  expect(await open(true)).toBeDefined();
  expect(await open()).toBeUndefined();
  expect(mocks.kvGet).toHaveBeenCalledTimes(5);
});

it('rejects missing, truncated, oversized and misaligned packed data without fallback',async()=>{
  const {stored,data,open}=await freezeKV();
  mocks.kvGet.mockResolvedValueOnce(new Response(null,{status:404}));
  expect(await open()).toBeUndefined();
  for(const body of [data.subarray(1),Buffer.concat([data,Buffer.of(1)])]){
    objects.set(packedKey,body);
    expect(await open()).toBeUndefined();
  }
  mocks.kvGet.mockResolvedValueOnce(new Response(new Uint8Array(data),{headers:{'content-length':String(data.length+1)}}));
  expect(await open()).toBeUndefined();
  objects.set(packedKey,data);
  stored.manifest.geometry.bytes++;
  stored.manifest.detail.bytes--;
  expect(await open()).toBeUndefined();
  stored.manifest.detail.bytes=2_000_000;
  expect(await open(true)).toBeUndefined();
  expect(mocks.kvGet.mock.calls.map(args=>args[0])).toEqual(Array(5).fill(packedKey));
  expect(mocks.get).not.toHaveBeenCalled();
});

it.each(['packed-v1','','packed-v2'])('freezes transport before leasing and keeps R2 reads independent of layout %j',async layout=>{
  const r2=await publish();
  const {stored}=await freezeKV();
  vi.stubEnv('PLAN_KV_LAYOUT',layout);
  expect(await storage.runPlanTransport(client,ticket)).toBe(403);
  expect((await storage.readPreparedV2(client,r2,asset,'s','p',true,false))?.part).toEqual(part);
  mocks.head.mockResolvedValue({ok:true,etag:'changed'});
  expect(await storage.readPreparedV2(client,stored,asset,'s','p',false,false)).toBeUndefined();
  expect(mocks.kvGet).not.toHaveBeenCalled();
  expect(mocks.head).toHaveBeenCalledTimes(layout==='packed-v1'?1:0);
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('authorizes only the canonical signed GET under the packed layout',async()=>{
  const worker=await vi.importActual<typeof import('../vercel-app/lib/plan-worker-v2')>('../vercel-app/lib/plan-worker-v2');
  const signal=new AbortController().signal,secret='b'.repeat(64);
  vi.stubEnv('BUILDTRACK_PLAN_STORE_SECRET',secret);
  await expect(worker.readPlanKV(packedKey,signal)).rejects.toThrow('STORE');
  vi.stubEnv('PLAN_KV_LAYOUT','packed-v1');
  for(const path of [prefix+'image.jpg',packedKey+'?x=1',prefix+'../packed-v1.bin']){
    await expect(worker.readPlanKV(path,signal)).rejects.toThrow('STORE');
  }
  for(const path of [packedKey,prefix+'detail.json.gz']){
    await expect(worker.putPlanKV(path,new Uint8Array(1),signal)).rejects.toThrow('STORE');
    await expect(worker.deletePlanKV(path,signal)).rejects.toThrow('STORE');
  }
  await worker.readPlanKV(packedKey,signal);
  const [url,init]=mocks.fetch.mock.calls[0];
  expect(new URL(url).pathname).toBe('/'+packedKey);
  expect(init.method).toBe('GET');
  expect(init.headers['X-BT-Sig']).toBe(createHmac('sha256',secret)
    .update(['GET','/'+packedKey,init.headers['X-BT-Time'],'-'].join('\n')).digest('hex'));
  vi.stubEnv('PLAN_KV_LAYOUT','unknown');
  await expect(worker.readPlanKV(packedKey,signal)).rejects.toThrow('STORE');
  await expect(worker.readPlanKV(prefix+'image.jpg',signal)).rejects.toThrow('STORE');
  expect(mocks.fetch).toHaveBeenCalledOnce();
});
