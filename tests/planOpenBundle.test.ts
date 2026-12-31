import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const stubs = vi.hoisted(() => ({
  auth:vi.fn(), scoped:vi.fn(), server:vi.fn(), sign:vi.fn(), limit:vi.fn(), heights:vi.fn(),
  shapes:vi.fn(), store:vi.fn(), presign:vi.fn(), read:vi.fn(),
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
vi.mock('../vercel-app/lib/volume-opening-shapes',()=>({openingShapes:stubs.shapes}));
vi.mock('../vercel-app/lib/volume-profile-store',()=>({volumeProfileStore:stubs.store}));

const req = new Request('https://test.invalid/api/copilot/file',{headers:{
  Authorization:'Bearer session','x-buildtrack-client':'android','x-buildtrack-build':'3',
  'x-buildtrack-media-protocol':'1','x-buildtrack-plan-catalog':'1',
}});
const input = {projectId:'s',planId:'p',lang:'fr',task:'plan'};
let open: (req:Request, params:typeof input, page:number, ready?:(file:unknown,timing:string)=>void)=>Promise<any>;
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
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
describe('One authenticated plan opening',()=>{
  const model=()=>{
    const request=new Request(req);
    request.headers.delete('x-buildtrack-plan-catalog');
    request.headers.set('x-buildtrack-elevation','1');
    request.headers.set('x-buildtrack-client','web');
    request.headers.set('x-buildtrack-client-version','web-current');
    return request;
  };
  describe('Opening the web PDF and model together',()=>{
    const joint=()=>{
      const request=model();
      request.headers.set('x-buildtrack-joint','1');
      request.headers.set('x-buildtrack-prepared','1');
      return request;
    };
    const stored=(mask:string)=>new Response(mask,{headers:{etag:'"v1"','content-length':'2'}});
    beforeEach(()=>{
      vi.stubGlobal('fetch',stubs.read);
      stubs.store.mockReturnValue({
        url:({family}: {family:string})=>'https://test.invalid/'+family,
        client:{sign:stubs.presign},
      });
      stubs.presign.mockImplementation((url:string,options:RequestInit)=>new Request(url,options));
      stubs.read.mockImplementation(async (request:Request)=>request.url.endsWith('/unit')?
        new Response(null,{status:404}):stored(request.url.endsWith('/detached')?'ff':'12'));
    });
    it.each(['ok','revoked','unsigned','other-revision','other-org','non-r2','mobile'])(
      'announces only an independently authorized web PDF (%s)',async mode=>{
        const {visible,service}=fixture();
        const ready=vi.fn();
        const request=joint();
        request.headers.set('x-buildtrack-volume-extras','1');
        if(mode==='revoked')visible.plans=[];
        if(mode==='unsigned')stubs.sign.mockResolvedValueOnce(null);
        if(mode==='other-revision')service.revision_number++;
        if(mode==='other-org')service.candidates[0].organization_id='other';
        if(mode==='non-r2')service.candidates[0].provider='supabase';
        if(mode==='mobile')request.headers.set('x-buildtrack-client','android');
        const result=open(request,input,1,ready);
        if(['revoked','unsigned','other-revision','other-org'].includes(mode))await expect(result).rejects.toThrow();
        else await result;
        if(mode!=='ok')expect(ready).not.toHaveBeenCalled();
        else {
          const {url,assetId,sheet}=(await result).data;
          expect(ready).toHaveBeenCalledExactlyOnceWith({url,assetId,sheet},expect.stringContaining('sign;dur='));
          expect(stubs.sign.mock.invocationCallOrder[0]).toBeLessThan(ready.mock.invocationCallOrder[0]);
        }
      });
    it.each(['canonical','legacy'])('binds the signed %s PDF and reads all byte masks alongside heights',async kind=>{
      const {service,visible}=fixture();
      if(kind==='legacy'){
        service.uri=visible.plan.uri=service.candidates[0].legacy_url+'?rev=1';
        service.candidates[0].status='legacy';
      }
      let finish!:()=>void;
      stubs.heights.mockImplementationOnce(()=>new Promise(resolve=>{finish=()=>resolve({revision:'tag'});}));
      const pending=open(joint(),input,1);
      await vi.waitFor(()=>expect(stubs.read).toHaveBeenCalledTimes(3));
      expect(stubs.store).toHaveBeenCalledWith('o','u');
      expect(stubs.sign.mock.invocationCallOrder[0]).toBeLessThan(stubs.store.mock.invocationCallOrder[0]);
      expect(stubs.limit.mock.calls).toEqual([['copilot:u',45,60000],['volume-profile:u',45,60000]]);
      for(const [request,options] of stubs.read.mock.calls){
        expect(request.method).toBe('GET');
        expect(request.headers.get('accept-encoding')).toBe('identity');
        expect(options).toMatchObject({redirect:'error',cache:'no-store'});
      }
      finish();
      const {data,timing}=await pending;
      expect(timing).toMatch(/heights;dur=\d+;desc=bundled, checks;dur=\d+;desc=bundled/);
      const digest=createHash('sha256').update(JSON.stringify(['u','s','p',visible.plan.uri,
        JSON.stringify(['today',2]),'asset'])).digest('hex');
      expect(data.sheet).toBe(digest);
      expect(data.volumeElevation).toEqual({revision:'tag'});
      expect(data.volumeChecks).toEqual({collective:18,unit:0,detached:255});
      expect(JSON.stringify(data)).not.toContain('private-object');
    });
    it.each([true,false])('loads the initial shape aggregate for a signed live model (joint=%s)',async shared=>{
      fixture();
      const request=joint();
      if(!shared)request.headers.delete('x-buildtrack-joint');
      request.headers.set('x-buildtrack-volume-extras','1');
      const projection={models:[],contributed:false};
      stubs.shapes.mockResolvedValue(projection);
      const {data,timing}=await open(request,input,1);
      expect(stubs.shapes).toHaveBeenCalledWith('u','s','o',request.signal);
      expect(stubs.sign.mock.invocationCallOrder[0]).toBeLessThan(stubs.shapes.mock.invocationCallOrder[0]);
      expect(stubs.limit).toHaveBeenCalledWith('volume-shapes:read:u',30,60000);
      expect(data.volumeShapes).toEqual(projection);
      expect(data.volumeChecks).toEqual({collective:18,unit:0,detached:255});
      expect(!!data.sheet).toBe(shared);
      expect(timing).toMatch(/shapes;dur=\d+;desc=bundled/);
    });
    it.each(['revoked','media','disabled','mobile','catalog','unsigned','quota','failed'])(
      'keeps shape access restricted and optional (%s)',async mode=>{
        const {visible}=fixture();
        const request=joint();
        if(mode!=='disabled')request.headers.set('x-buildtrack-volume-extras','1');
        if(mode==='revoked')visible.org='other';
        if(mode==='media')visible.plan.revision_number++;
        if(mode==='mobile')request.headers.set('x-buildtrack-client','android');
        if(mode==='catalog')request.headers.set('x-buildtrack-plan-catalog','1');
        if(mode==='unsigned')stubs.sign.mockResolvedValueOnce(null);
        if(mode==='quota')stubs.limit.mockImplementation(key=>({allowed:!key.startsWith('volume-shapes:')}));
        stubs.shapes.mockRejectedValue(Error('Unavailable'));
        const pending=open(request,input,1);
        if(['revoked','media','unsigned'].includes(mode))await expect(pending).rejects.toThrow();
        else{
          const {data}=await pending;
          expect(data).not.toHaveProperty('volumeShapes');
          expect(data.url).toBe('https://test.invalid/signed');
        }
        expect(stubs.shapes).toHaveBeenCalledTimes(mode==='failed'?1:0);
      });
    it.each(['noFlag','noHeights','compare','catalog','nextPage','image','undated'])(
      'skips both the handoff and preferences for %s',async mode=>{
        const request=joint();
        const {visible,service}=fixture();
        if(mode==='noFlag')request.headers.delete('x-buildtrack-joint');
        if(mode==='noHeights')request.headers.delete('x-buildtrack-elevation');
        if(mode==='compare')request.headers.set('x-buildtrack-compare','1');
        if(mode==='catalog')request.headers.set('x-buildtrack-plan-catalog','1');
        if(mode==='image')visible.plans[0].file_type='image';
        if(mode==='undated')service.uploaded_at=visible.plan.uploaded_at='';
        const {data}=await open(request,input,mode==='nextPage'?2:1);
        expect(data).not.toHaveProperty('sheet');
        expect(data).not.toHaveProperty('volumeChecks');
        expect(stubs.limit).toHaveBeenCalledTimes(1);
        expect(stubs.store).not.toHaveBeenCalled();
      });
    it('never obtains preferences for an invalid link or an unsigned PDF',async()=>{
      fixture().visible.plan.revision_number++;
      await expect(open(joint(),input,1)).rejects.toThrow('FORBIDDEN');
      fixture();
      stubs.sign.mockResolvedValueOnce(null);
      await expect(open(joint(),input,1)).rejects.toThrow('UNAVAILABLE');
      expect(stubs.store).not.toHaveBeenCalled();
      expect(stubs.read).not.toHaveBeenCalled();
    });
    it.each(['quota','unconfigured','corrupt','offline'])('omits all masks but keeps the PDF on %s',async mode=>{
      fixture();
      if(mode==='quota')stubs.limit.mockImplementation(key=>({allowed:!key.startsWith('volume-profile:')}));
      if(mode==='unconfigured')stubs.store.mockReturnValueOnce(undefined);
      if(mode==='corrupt')stubs.read.mockResolvedValueOnce(stored('!z'));
      if(mode==='offline')stubs.read.mockRejectedValueOnce(Error('unavailable'));
      const {data,timing}=await open(joint(),input,1);
      expect(data.sheet).toMatch(/^[a-f0-9]{64}$/);
      expect(timing).toMatch(/checks;dur=\d+;desc=fallback/);
      expect(data).not.toHaveProperty('volumeChecks');
      if(mode==='quota'||mode==='unconfigured')expect(stubs.read).not.toHaveBeenCalled();
      else expect(stubs.read).toHaveBeenCalledTimes(3);
    });
    it('bounds the entire optional read to 800 ms even if the signer ignores abort',async()=>{
      const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/lib/volume-opening-checks.ts')).href;
      const {openingChecks}=await import(/* @vite-ignore */ url);
      vi.useFakeTimers();
      stubs.presign.mockReturnValue(new Promise(()=>{}));
      const done=vi.fn();
      const pending=openingChecks('u','s','o',new AbortController().signal).then(done);
      await vi.advanceTimersByTimeAsync(799);
      expect(stubs.presign).toHaveBeenCalledTimes(3);
      expect(done).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(done).toHaveBeenCalledWith(undefined);
      expect(stubs.read).not.toHaveBeenCalled();
      expect(stubs.presign.mock.calls.every(([,options])=>options.signal.aborted)).toBe(true);
    });
    it('cancels the optional GETs on a sheet switch without replying with an old plan',async()=>{
      fixture();
      const controller=new AbortController();
      stubs.read.mockReturnValue(new Promise(()=>{}));
      const pending=open(new Request(joint(),{signal:controller.signal}),input,1);
      await vi.waitFor(()=>expect(stubs.read).toHaveBeenCalledTimes(3));
      controller.abort();
      await expect(pending).rejects.toThrow('NETWORK');
      expect(stubs.read.mock.calls.every(([,options])=>options.signal.aborted)).toBe(true);
    });
  });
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
  it('keeps supplementary reads behind the completed signature even on a prepared request',async()=>{
    fixture();
    let release!:()=>void;
    stubs.sign.mockImplementationOnce(()=>new Promise(resolve=>{release=()=>resolve('https://test.invalid/signed');}));
    const request=model();
    request.headers.set('x-buildtrack-prepared','1');
    const pending=open(request,input,1);
    await vi.waitFor(()=>expect(stubs.sign).toHaveBeenCalledOnce());
    expect(stubs.heights).not.toHaveBeenCalled();
    release();
    await pending;
    expect(stubs.heights).toHaveBeenCalledOnce();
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
