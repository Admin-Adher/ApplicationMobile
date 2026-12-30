import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const stubs = vi.hoisted(() => ({
  auth:vi.fn(), scoped:vi.fn(), server:vi.fn(), sign:vi.fn(), limit:vi.fn(), heights:vi.fn(),
}));
// Expo and Next install separate copies of the SDK. Inject the transport at
// the server boundary so neither dependency tree can make a network request.
vi.mock('@supabase/supabase-js',()=>({createClient:vi.fn()}));
vi.mock('../vercel-app/lib/server-auth',async (load)=>{
  const actual = await load<{verifiedBearer:(req:Request,client:unknown,options:unknown)=>Promise<unknown>}>();
  return {
    ...actual,
    createUserScopedClient:(token:string)=>token==='session' ? {rpc:stubs.scoped} : null,
    verifiedBearer:(request:Request,_client:unknown,options:unknown)=>
      actual.verifiedBearer(request,{auth:{getUser:stubs.auth},rpc:stubs.server},options),
  };
});
vi.mock('../vercel-app/lib/copilot-model',()=>({modelConfigured:()=>true}));
vi.mock('../vercel-app/lib/private-media-server',()=>({signAuthorizedObject:stubs.sign}));
vi.mock('../vercel-app/lib/rateLimit',()=>({checkRateLimit:stubs.limit}));
vi.mock('../vercel-app/lib/volume-elevation-store',()=>({initialElevation:stubs.heights}));

const req = new Request('https://test.invalid/api/copilot/file',{headers:{
  Authorization:'Bearer session','x-buildtrack-client':'android','x-buildtrack-build':'3',
  'x-buildtrack-media-protocol':'1','x-buildtrack-plan-catalog':'1',
}});
const input = {projectId:'s',planId:'p',lang:'fr',task:'plan'};
let open: (req:Request, params:typeof input, page:number)=>Promise<any>;
beforeAll(async()=>{
  const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/lib/copilot-opening.ts')).href;
  open=(await import(/* @vite-ignore */ url)).openPlanBundle;
});
function fixture(){
  const plan={id:'p',uri:'btmedia://asset',revision_number:2,uploaded_at:'today'};
  const visible={site:{id:'s',name:'Project'},actor:'u',org:'o',plan,
    plans:[{id:'p',file_type:'pdf',revision_number:2},{id:'r',file_type:'pdf',revision_number:1}],
    pins:[{plan_id:'p',plan_number:7,plan_x:1,plan_y:2,title:'test'}]};
  const service={
    authority:{user_id:'u',organization_id:'o',membership_status:'active',role:'chef_equipe',permissions_override:{canCreate:false}},
    control:{enabled:true,details:{minimum_android_build:1}},enabled:true,plan:'p',project:'s',
    uri:plan.uri,revision_number:2,uploaded_at:'today',
    review:{page:1,asset:'asset',memory:{version:2,revisions:[],metersPerWidth:43},references:[
      {source_plan:'r',features:[{id:'allowed'}]},{source_plan:'invisible',features:[{id:'hidden'}]}],examples:[]},
    candidates:[{organization_id:'o',resource_type:'site_plans',resource_id:'p',asset_id:'asset',
      status:'ready',object_key:'private-object',legacy_url:'https://test.invalid/legacy',provider:'r2'}],
  };
  stubs.scoped.mockResolvedValue({data:visible});
  stubs.server.mockResolvedValue({data:service});
  return {visible,service};
}
beforeEach(()=>{
  vi.resetAllMocks();
  stubs.auth.mockResolvedValue({data:{user:{id:'u'}}});
  stubs.limit.mockReturnValue({allowed:true});
  stubs.sign.mockResolvedValue('https://test.invalid/signed');
});
describe('One authenticated plan opening',()=>{
  const model=()=>{
    const request=new Request(req);
    request.headers.delete('x-buildtrack-plan-catalog');
    request.headers.set('x-buildtrack-elevation','1');
    request.headers.set('x-buildtrack-client','web');
    request.headers.set('x-buildtrack-client-version','web-current');
    return request;
  };
  it('only reads floor dimensions after an authorized and signed 3D opening',async()=>{
    const {service}=fixture();
    const request=model();
    const sheet={owner:'u',projectId:'s',planId:'p',page:3,assetId:'asset'};
    const profile={...sheet,revision:'',elevation:null,canEdit:false};
    stubs.heights.mockResolvedValue(profile);
    expect((await open(req,input,1)).data.volumeElevation).toBeUndefined();
    expect(stubs.heights).not.toHaveBeenCalled();
    expect((await open(request,input,3)).data.volumeElevation).toEqual(profile);
    expect(stubs.heights).toHaveBeenCalledWith(sheet,'o',false,request.signal);
    expect(stubs.sign.mock.invocationCallOrder[1]).toBeLessThan(stubs.heights.mock.invocationCallOrder[0]);
    service.authority.role='admin';
    service.authority.permissions_override.canCreate=true;
    stubs.heights.mockRejectedValueOnce(Error('UNAVAILABLE'));
    expect((await open(request,input,3)).data.volumeElevation).toBeUndefined();
    expect(stubs.heights).toHaveBeenLastCalledWith(sheet,'o',true,request.signal);
    Object.assign(service.authority.permissions_override,{canEdit:false});
    await open(request,input,3);
    expect(stubs.heights).toHaveBeenLastCalledWith(sheet,'o',false,request.signal);
  });
  it('never accesses heights for an archived asset, a failed grant or a different organization',async()=>{
    const request=model();
    fixture().service.candidates[0].status='archived';
    await expect(open(request,input,1)).rejects.toThrow('FORBIDDEN');
    fixture().visible.org='other';
    await expect(open(request,input,1)).rejects.toThrow('FORBIDDEN');
    fixture();
    stubs.sign.mockResolvedValueOnce(null);
    await expect(open(request,input,1)).rejects.toThrow('UNAVAILABLE');
    expect(stubs.heights).not.toHaveBeenCalled();
  });
  it('starts two independent reads, waits for both and exposes only visible sources',async()=>{
    const {visible}=fixture();
    let release!:()=>void;
    stubs.scoped.mockImplementation(()=>new Promise(resolve=>{release=()=>resolve({data:visible});}));
    const pending=open(req,input,1);
    await vi.waitFor(()=>expect(stubs.server).toHaveBeenCalledTimes(1));
    expect(stubs.sign).not.toHaveBeenCalled();
    release();
    const {data}=await pending;
    expect(stubs.auth).toHaveBeenCalledTimes(1);
    expect(stubs.scoped).toHaveBeenCalledWith('plan_open_visible',{p_plan:'p',p_site:'s'});
    expect(stubs.server).toHaveBeenCalledWith('server_plan_open',{p_actor:'u',p_plan:'p',p_site:'s',p_page:1});
    expect(stubs.limit).toHaveBeenCalledTimes(1);
    expect(data).toMatchObject({assetId:'asset',planPins:[{number:7}],catalog:{canCreate:false,canExport:false},
      reviews:{owner:'u',assetId:'asset',page:1,planId:'p',projectId:'s',lang:'fr',
        memory:{version:2,metersPerWidth:43,references:[{id:'allowed'}]}}});
    expect(JSON.stringify(data)).not.toMatch(/hidden|private-object|membership_status|authority/);
    expect(stubs.sign).toHaveBeenCalledTimes(1);
  });
  it('cancels both pending transports when switching sheets, without retrying the original',async()=>{
    fixture();
    const control=new AbortController();
    const signals:AbortSignal[]=[];
    const pending=()=>({
      abortSignal(signal:AbortSignal) {
        signals.push(signal);
        return new Promise(resolve=>signal.addEventListener('abort',()=>{
          resolve({error:{code:'PGRST202'}});
        },{once:true}));
      },
    });
    stubs.scoped.mockImplementationOnce(pending);
    stubs.server.mockImplementationOnce(pending);
    const request=new Request(req,{signal:control.signal});
    const result=open(request,input,1);
    await vi.waitFor(()=>expect(signals.length).toBe(2));
    expect(signals.every(s=>s===request.signal)).toBe(true);
    control.abort();
    await expect(result).rejects.toThrow('NETWORK');
    expect(stubs.sign).not.toHaveBeenCalled();
  });
  it('checks a legacy link without setting a content version',async()=>{
    const {visible,service}=fixture();
    service.uri=visible.plan.uri=service.candidates[0].legacy_url+'?v=1';
    service.candidates[0].status='legacy';
    expect((await open(req,input,1)).data.renderVersion).toBeUndefined();
  });
  it('rejects invalid sessions before querying either database role',async()=>{
    stubs.auth.mockResolvedValue({data:{user:null}});
    await expect(open(req,input,1)).rejects.toThrow('SESSION');
    expect(stubs.server).not.toHaveBeenCalled();
    expect(stubs.scoped).not.toHaveBeenCalled();
  });
  it.each(['org','actor','status','gate','project','revision','target','ref','link','asset','duplicate','pins','menu','role'])(
    'does not sign when %s fails',async mode=>{
      const {visible:v,service:s}=fixture();
      if(mode==='org')v.org='foreign';
      if(mode==='actor')v.actor='somebody';
      if(mode==='status')s.authority.membership_status='disabled';
      if(mode==='gate')s.control.details.minimum_android_build=10;
      if(mode==='project')s.project='other';
      if(mode==='revision')v.plan.revision_number++;
      if(mode==='target')v.plan.id='different';
      if(mode==='ref')v.plan.uri='btmedia://wrong';
      if(mode==='link')s.candidates[0].resource_id='different';
      if(mode==='asset')s.candidates[0].asset_id='wrong';
      if(mode==='duplicate')s.candidates.push(s.candidates[0]);
      if(mode==='pins')v.pins[0].plan_id='different';
      if(mode==='menu')v.plans.shift();
      if(mode==='role')s.authority.role='external';
      await expect(open(req,input,1)).rejects.toThrow('FORBIDDEN');
      expect(stubs.sign).not.toHaveBeenCalled();
    });
  it('keeps the normal paginated path beyond either bound',async()=>{
    const {visible}=fixture();
    visible.pins=Array(501).fill(visible.pins[0]);
    expect(await open(req,input,1)).toBeUndefined();
    expect(stubs.sign).not.toHaveBeenCalled();
  });
  it('keeps review reload available when page or file identity differs',async()=>{
    const {service}=fixture();
    service.review.asset='old';
    expect((await open(req,input,1)).data.reviews).toBeUndefined();
    service.review.asset='asset';
    expect((await open(req,input,2)).data.reviews).toBeUndefined();
  });
  it('only falls back on missing functions, never on a failed policy read',async()=>{
    fixture();
    stubs.scoped.mockResolvedValue({error:{code:'PGRST202'}});
    expect(await open(req,input,1)).toBeUndefined();
    stubs.scoped.mockResolvedValue({error:{code:'42501'}});
    await expect(open(req,input,1)).rejects.toThrow('UNAVAILABLE');
    expect(stubs.sign).not.toHaveBeenCalled();
  });
});
