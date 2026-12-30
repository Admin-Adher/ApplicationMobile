import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const stubs=vi.hoisted(()=>({head:vi.fn(),sign:vi.fn(),scoped:vi.fn(),server:vi.fn()}));
vi.mock('../vercel-app/lib/r2',()=>({headR2Object:stubs.head}));
vi.mock('../vercel-app/lib/private-media-server',()=>({signAuthorizedObject:stubs.sign}));
vi.mock('../vercel-app/lib/server-auth',()=>({
  verifiedBearer:()=>({client:{rpc:stubs.server},authUser:{id:'u'},token:'session'}),
  createUserScopedClient:()=>({rpc:stubs.scoped}),
  checkPrivateMediaClient:()=>({allowed:true}),
}));
vi.mock('../vercel-app/lib/copilot-model',()=>({modelConfigured:()=>true}));
vi.mock('../vercel-app/lib/rateLimit',()=>({checkRateLimit:()=>({allowed:true})}));

// Exercise prepared-response through its caller, where archive and access checks live.
const input={projectId:'s',planId:'p',lang:'fr',task:'plan'};
const req=new Request('https://test.invalid/api/copilot/file',{headers:{'x-buildtrack-prepared':'1'}});
const original='https://test.invalid/signed';
let open:(request:Request, params:typeof input, page:number)=>Promise<any>;
beforeAll(async()=>{
  const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/lib/copilot-opening.ts')).href;
  open=(await import(/* @vite-ignore */ url)).openPlanBundle;
});
const part={images:['data:image/jpeg;base64,/9j/'],pages:[{page:1,text:'Chambre 110'}],pageCount:2,
  analysis:{width:800,height:500,lines:[],features:[]}};
const compress=(raw:string)=>gzipSync(raw).toString('base64');
const stored={assetId:'asset',etag:'old',version:1,payload:compress(JSON.stringify(part))};
function fixture(status='ready',prepared=stored,uri='btmedia://asset',request=req){
  const plan={id:'p',uri,revision_number:2,uploaded_at:'today'};
  stubs.scoped.mockResolvedValue({data:{actor:'u',org:'o',site:{id:'s'},plan,plans:[plan],pins:[]}});
  stubs.server.mockResolvedValueOnce({data:{
    authority:{user_id:'u',organization_id:'o',membership_status:'active',role:'chef_equipe'},
    project:'s',plan:'p',uri,revision_number:2,uploaded_at:'today',prepared,
    candidates:[{organization_id:'o',resource_type:'site_plans',resource_id:'p',asset_id:'asset',
      status,provider:'r2',object_key:'private-object',legacy_url:'https://test.invalid/legacy'}],
  }});
  return open(request,input,1);
}
beforeEach(()=>{
  vi.resetAllMocks();
  stubs.sign.mockResolvedValue(original);
  stubs.head.mockResolvedValue({ok:true,etag:'old'});
});
describe('Prepared drawing response',()=>{
  it('returns the current authorized drawing without an extra storage round trip',async()=>{
    const {data}=await fixture();
    expect(data.prepared).toEqual({assetId:'asset',planId:'p',version:1,page:1,part});
    expect(data.url).toBe(original);
    expect(stubs.server).toHaveBeenCalledWith('server_open_prepared_plan',{p_site:'s',p_plan:'p',p_actor:'u',p_page:1});
    expect(stubs.head).not.toHaveBeenCalled();
  });
  it('only prunes unused data from a separately authorized comparison',async()=>{
    const second=new Request(req,{headers:{'x-buildtrack-prepared':'1','x-buildtrack-compare':'1'}});
    const {data}=await fixture('ready',stored,'btmedia://asset',second);
    expect(stubs.scoped).toHaveBeenCalledWith('plan_compare_visible',{p_site:'s',p_plan:'p'});
    expect(stubs.server).toHaveBeenCalledWith('server_compare_prepared_plan',{p_site:'s',p_plan:'p',p_actor:'u',p_page:1});
    expect(data.prepared.part).toEqual({...part,pages:[]});
    expect(data.url).toBe(original);
    expect(data.catalog).toBeUndefined();
  });
  it('keeps archive checks on comparison reads',async()=>{
    const second=new Request(req,{headers:{'x-buildtrack-prepared':'1','x-buildtrack-compare':'1'}});
    await expect(fixture('archived',stored,'btmedia://asset',second)).rejects.toThrow('FORBIDDEN');
    expect(stubs.sign).not.toHaveBeenCalled();
  });
  it('rejects archived assets before either signing or reading the derivative',async()=>{
    await expect(fixture('archived')).rejects.toThrow('FORBIDDEN');
    expect(stubs.sign).not.toHaveBeenCalled();
    expect(stubs.head).not.toHaveBeenCalled();
  });
  it.each([
    ['wrong asset',{assetId:'other'}],['wrong version',{version:2}],['missing identity',{etag:''}],
    ['bad gzip',{payload:'invalid'}],['bad JSON',{payload:compress('{')}],
    ['invalid page',{payload:compress(JSON.stringify({...part,pageCount:0}))}],
    ['oversized inflation',{payload:compress(JSON.stringify(part)+' '.repeat(2_000_000))}],
  ] as const)('uses the original on %s',async(_,patch)=>{
    const {data}=await fixture('ready',{...stored,...patch});
    expect(data.prepared).toBeUndefined();
    expect(data.url).toBe(original);
    expect(stubs.server).toHaveBeenCalledTimes(1);
  });
  it('confirms legacy identity even when linked by asset ID',async()=>{
    expect((await fixture('legacy')).data.prepared.part).toEqual(part);
    expect(stubs.head).toHaveBeenCalledWith('private-object');
  });
  it('requeues only the stale object version behind a replaceable URL',async()=>{
    stubs.head.mockResolvedValue({ok:true,etag:'new'});
    const {data}=await fixture('ready',stored,'https://test.invalid/legacy');
    expect(data.prepared).toBeUndefined();
    expect(data.url).toBe(original);
    expect(stubs.server).toHaveBeenLastCalledWith('server_requeue_plan_preparation',{
      p_site:'s',p_plan:'p',p_asset:'asset',p_old_etag:'old',
    });
  });
  it('keeps the original and does not invalidate on an unavailable storage check',async()=>{
    stubs.head.mockRejectedValue(new Error('offline'));
    const {data}=await fixture('legacy');
    expect(data.prepared).toBeUndefined();
    expect(data.url).toBe(original);
    expect(stubs.server).toHaveBeenCalledTimes(1);
  });
});

describe('Authorized Cloudflare layers',()=>{
  const domain='https://buildtrack-plan-layers-v1.example-test.workers.dev';
  const id='11002200-1234-4900-8900-001122334455';
  const web=(compare=false)=>new Request(req,{headers:{'x-buildtrack-prepared':'1','x-buildtrack-client':'web',
    ...(compare?{'x-buildtrack-compare':'1'}:{})}});
  const ref='btmedia://asset';
  const fetchLayer=vi.fn(),kv=vi.fn();
  const requestRead=(data:unknown,status='ready',uri=ref,compare=false)=>fixture(status,data as typeof stored,uri,web(compare));
  let bundle:any;
  let pieces:Record<string,Buffer>;
  beforeEach(async()=>{
    const {generateKeyPairSync,createHash}=await import('node:crypto');
    const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
    const key=privateKey.export({format:'der',type:'pkcs8'}).toString('base64');
    vi.stubEnv('VERCEL_ENV','production');
    vi.stubEnv('BT_PLAN_LAYER_READER',JSON.stringify({origin:domain,key}));
    const PUBLIC_KEY=publicKey.export({format:'der',type:'spki'}).toString('base64');
    const url=pathToFileURL(resolve(import.meta.dirname,'../cloudflare/plan-layers.mjs')).href;
    const worker=(await import(/* @vite-ignore */ url)).default;
    const hash=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
    const pack=(x:unknown)=>gzipSync(JSON.stringify(x));
    const {lines,...geometry}=part.analysis;
    pieces={image:Buffer.from([255,216,255]),geometry:pack({...geometry,pageCount:2}),detail:pack({lines,pages:part.pages})};
    const parts=Object.fromEntries(Object.entries(pieces).map(([k,b])=>[k,{sha256:hash(b),bytes:b.length}]));
    bundle={version:2,assetId:'asset',etag:'old',manifest:{...parts,id,version:2,store:'kv',
      binding:hash(JSON.stringify([2,'o','s','p','asset','old',1]))}};
    kv.mockImplementation((name:string)=>new Uint8Array(pieces[name.split('/').pop()!.split('.')[0]]).buffer);
    fetchLayer.mockImplementation((target:string,options:RequestInit)=>
      worker.fetch(new Request(target,options),{PUBLIC_KEY,ORIGIN:domain,PARTS:{get:kv}}));
    vi.stubGlobal('fetch',fetchLayer);
  });
  afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
  it.each([true,false])('uses one private request with a fresh grant (compare=%s)',async comparison=>{
    const {data,timing}=await requestRead(bundle,'ready',ref,comparison);
    expect(stubs.server).toHaveBeenCalledWith('server_plan_read_v2',{p_site:'s',p_plan:'p',p_actor:'u',p_page:1,p_compare:comparison});
    expect(stubs.scoped).toHaveBeenCalledWith(comparison?'plan_compare_visible':'plan_open_visible',{p_site:'s',p_plan:'p'});
    expect(stubs.head).not.toHaveBeenCalled();
    expect(data.prepared.part).toEqual(comparison?{...part,pages:[]}:part);
    expect(data.url).toBe(original);
    expect(timing).toContain('desc=kv');
    expect(JSON.stringify(data)).not.toContain(id);
    expect(fetchLayer).toHaveBeenCalledTimes(1);
    expect(kv).toHaveBeenCalledTimes(3);
    const [url,opts]=fetchLayer.mock.calls[0];
    expect(url).toBe(domain+'/v1/layers');
    expect(opts).toMatchObject({method:'POST',credentials:'omit',cache:'no-store',redirect:'error'});
    expect(Object.keys(opts.headers).sort()).toEqual(['X-BT-Group','X-BT-Sig','X-BT-Time']);
  });
  it('requires a current ETag on a replaceable plan before returning KV',async()=>{
    expect((await requestRead(bundle,'legacy')).data.prepared.part).toEqual(part);
    stubs.head.mockResolvedValue({ok:true,etag:'changed'});
    stubs.server.mockResolvedValue({data:null});
    expect((await requestRead(bundle,'legacy','https://test.invalid/legacy')).data.prepared).toBeUndefined();
    expect(stubs.server).toHaveBeenLastCalledWith('server_requeue_plan_preparation',expect.objectContaining({p_old_etag:'old'}));
  });
  it.each(['binding','group','asset','etag','oversize','store','missing'])('blocks invalid manifest %s before fetch',async kind=>{
    if(kind==='binding')bundle.manifest.binding='a'.repeat(64);
    if(kind==='group')bundle.manifest.id='../another';
    if(kind==='asset')bundle.assetId='other';
    if(kind==='etag')bundle.etag='stale';
    if(kind==='oversize')bundle.manifest.image.bytes=1_050_001;
    if(kind==='store')bundle.manifest.store='r2';
    if(kind==='missing')delete bundle.manifest.detail;
    expect((await requestRead(bundle)).data.prepared).toBeUndefined();
    expect(fetchLayer).not.toHaveBeenCalled();
  });
  it.each(['image','geometry','detail','missing','redirect','long','short','unavailable'])('falls back to the authorized PDF on %s',async failure=>{
    if(pieces[failure])pieces[failure][1]^=1;
    if(failure==='missing')kv.mockResolvedValueOnce(null);
    if(failure==='redirect')fetchLayer.mockResolvedValueOnce(Response.redirect('https://example.invalid'));
    if(failure==='long')pieces.detail=Buffer.concat([pieces.detail,Buffer.from('x')]);
    if(failure==='short')pieces.image=pieces.image.subarray(1);
    if(failure==='unavailable')fetchLayer.mockRejectedValueOnce(Error('down'));
    const {data,timing}=await requestRead(bundle);
    expect(data.prepared).toBeUndefined();
    expect(data.url).toBe(original);
    expect(timing).toContain('desc=original');
    expect(stubs.server).toHaveBeenCalledTimes(1);
  });
  it('does not contact the Worker on an archived asset or revoked access',async()=>{
    await expect(requestRead(bundle,'archived')).rejects.toThrow('FORBIDDEN');
    stubs.scoped.mockResolvedValueOnce({data:null});
    await expect(requestRead(bundle)).rejects.toThrow('FORBIDDEN');
    expect(stubs.sign).not.toHaveBeenCalled();
    expect(fetchLayer).not.toHaveBeenCalled();
  });
  it('does not enable the production reader on a preview or a mobile request',async()=>{
    await fixture();
    vi.stubEnv('VERCEL_ENV','preview');
    await requestRead(stored);
    expect(fetchLayer).not.toHaveBeenCalled();
    expect(stubs.server.mock.calls.map(x=>x[0])).toEqual(['server_open_prepared_plan','server_open_prepared_plan']);
  });
});
