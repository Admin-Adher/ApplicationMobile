import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
