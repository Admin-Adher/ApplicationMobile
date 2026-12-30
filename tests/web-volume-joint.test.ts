import {afterEach,describe,expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';

// Keep the app's native typecheck separate from web-only modules.
const web=(file:string)=>import(/* @vite-ignore */ pathToFileURL(resolve(import.meta.dirname,
  '../vercel-app/app/web/plan-reserve-workspace/'+file+'.ts')).href);
const scope={userId:'owner',projectId:'project',planId:'drawing',lang:'fr',revision:'btmedia://asset',version:'revision',page:1};
const sheet=createHash('sha256').update(JSON.stringify(['owner','project','drawing','btmedia://asset','revision','asset'])).digest('hex');
const file={url:'https://example.invalid/sheet',assetId:'asset',sheet,volumeChecks:{unit:1},volumeShapes:{models:[],contributed:false}};
const grant=async(change={},auth=vi.fn(async()=>({access_token:'session'})))=>{
  const {launchVolume}=await web('volume-launch');
  return launchVolume(scope,auth,async()=>({...file,...change}));
};
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();});

describe('joint PDF and volume opening',()=>{
  it('only prepares small, explicitly sized sheets',async()=>{
    const {smallSheet}=await web('split-pdf');
    for(const size of [1,8388608,'2048 Ko','8 MB',' 7,9 Mo ','0.1 MiB','1.2 KiB'])expect(smallSheet(size)).toBe(true);
    for(const size of [0,null,undefined,NaN,Infinity,-3,8388609,'1','8.1 MB','0 Ko','1 GB','10.1.3 KB'])expect(smallSheet(size)).toBe(false);
  });
  it('does not fetch unrecognized storage, and a transfer is scoped and one-shot',async()=>{
    const {splitPdf}=await web('split-pdf');
    const download=vi.fn(async()=>({data:new Uint8Array([1])}));
    const split=splitPdf({module:Promise.reject(Error('optional')),download,accepts:(url:string)=>url===file.url});
    const {signal}=new AbortController();
    split.authorized('https://other.invalid');
    expect(download).not.toHaveBeenCalled();
    split.authorized(file.url);split.authorized(file.url);
    expect(download).toHaveBeenCalledOnce();
    expect(split.takePdf('other',signal)).toBeUndefined();
    expect((await split.takePdf(file.url,signal)).data).toEqual(new Uint8Array([1]));
    expect(split.takePdf(file.url,signal)).toBeUndefined();
    split.close();
  });
  it('renews only after delivery and binds the second handoff to the new URL',async()=>{
    const {watchJointPlan}=await web('useJointPlan');
    const {launchVolume}=await web('volume-launch');
    const send=vi.fn().mockResolvedValueOnce(file).mockResolvedValueOnce({...file,url:file.url+'2'});
    const launch=launchVolume(scope,async()=>({access_token:'session'}),send);
    const {signal}=new AbortController();
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
    const events:any[]=[];
    const stop=watchJointPlan(launch,(e:unknown)=>events.push(e));
    try{
      await vi.waitFor(()=>expect(events[0]?.url).toBe(file.url));
      expect(launch.canRenew()).toBe(false);
      expect((await launch.take(scope,'session',signal)).volumeChecks).toEqual(file.volumeChecks);
      expect(launch.canRenew()).toBe(true);
      await vi.advanceTimersByTimeAsync(105000);
      expect(events[1]).toMatchObject({url:'',status:'resolving'});
      await vi.waitFor(()=>expect(events[2]?.url).toBe(file.url+'2'));
      await expect(launch.take({...scope,currentUrl:file.url},'session',signal)).rejects.toThrow('FORBIDDEN');
      expect((await launch.take({...scope,currentUrl:file.url+'2'},'session',signal)).url).toBe(file.url+'2');
      expect(send).toHaveBeenCalledTimes(2);
    }finally{stop();launch.dispose();}
  });
  it.each([{sheet:'wrong'},{assetId:'other'},{url:'http://example.invalid'}])('never downgrades a bad proof %#',async change=>{
    const {watchJointPlan}=await web('useJointPlan');
    const launch=await grant(change);
    const show=vi.fn(),stop=watchJointPlan(launch,show);
    try{
      await vi.waitFor(()=>expect(show).toHaveBeenCalledWith(expect.objectContaining({url:'',status:'error'})));
      expect(show).toHaveBeenCalledOnce();
    }finally{stop();launch.dispose();}
  });
  it('rejects a changed session and ignores a late grant after closing',async()=>{
    const {watchJointPlan}=await web('useJointPlan');
    const launch=await grant({},vi.fn().mockResolvedValueOnce({access_token:'one'}).mockResolvedValue({access_token:'two'}));
    await expect(launch.media()).rejects.toThrow('SESSION');
    launch.dispose();
    const next=await grant();
    const show=vi.fn(),stop=watchJointPlan(next,show);
    stop();next.dispose();
    await new Promise(resolve=>setTimeout(resolve,10));
    expect(show).not.toHaveBeenCalled();
  });
  it('falls back to separate authorization for older responses without a proof',async()=>{
    const {watchJointPlan}=await web('useJointPlan');
    const launch=await grant({sheet:undefined});
    const show=vi.fn(),stop=watchJointPlan(launch,show);
    try{
      await vi.waitFor(()=>expect(show).toHaveBeenCalledWith(undefined));
      const first=await launch.take(scope,'session',new AbortController().signal);
      expect(first.volumeChecks).toBeUndefined();
      expect(first.volumeShapes).toBeUndefined();
    }finally{stop();launch.dispose();}
  });
});

describe('explicit retry of the selected PDF and 3D view',()=>{
  afterEach(()=>vi.unstubAllGlobals());
  it.each([
    {status:500,resume:false,restoreView:false,expected:false},
    {status:503,resume:true,restoreView:false,expected:true},
    {status:503,resume:false,restoreView:true,expected:true},
  ])('reopens the exact upload with fresh authorization after a temporary failure %#',async scenario=>{
    const {watchJointPlan,retryJointPlan}=await web('useJointPlan');
    const {launchVolume}=await web('volume-launch');
    const {requestPlanFile}=await web('../copilot/plan-file-client');
    const auth=vi.fn().mockResolvedValueOnce({access_token:'before'}).mockResolvedValue({access_token:'after'});
    const post=vi.fn().mockResolvedValueOnce(Response.json({code:'UNAVAILABLE'},{status:scenario.status}))
      .mockResolvedValueOnce(Response.json(file));
    vi.stubGlobal('fetch',post);
    const open=(target:typeof scope,resume:boolean)=>Object.assign(launchVolume(target,auth,
      (selection:typeof scope,token:string,signal:AbortSignal)=>requestPlanFile({...selection,task:'plan'},
        {Authorization:'Bearer '+token,'X-BuildTrack-Joint':'1'},signal,false)),{resume});
    const first=open(scope,scenario.resume);
    const show=vi.fn();
    const stop=watchJointPlan(first,show);
    try{
      await vi.waitFor(()=>expect(show).toHaveBeenCalledWith(expect.objectContaining({
        status:'error',url:'',reason:'temporary_failure',
      })));
      expect(post).toHaveBeenCalledOnce();
      stop();
      first.dispose(); // Even after the one-time handoff has expired.
      const fresh=retryJointPlan(first,{...scope},show.mock.calls[0][0],scenario.restoreView,open);
      expect(fresh.resume).toBe(scenario.expected);
      const next=watchJointPlan(fresh,show);
      try{
        await vi.waitFor(()=>expect(show).toHaveBeenLastCalledWith(expect.objectContaining({status:'ready',url:file.url})));
        expect(post).toHaveBeenCalledTimes(2);
        const [endpoint,options]=post.mock.calls[1];
        expect(endpoint).toBe('/api/copilot/file');
        expect(options.headers).toMatchObject({Authorization:'Bearer after','X-BuildTrack-Joint':'1'});
        expect(JSON.parse(options.body)).toEqual({projectId:scope.projectId,planId:scope.planId,task:'plan',lang:'fr'});
        expect(await fresh.take(scope,'after',new AbortController().signal)).toMatchObject(file);
        expect(post).toHaveBeenCalledTimes(2);
      }finally{next();fresh.dispose();}
    }finally{stop();first.dispose();}
  });
  it('does not retry a different selection or an opening still in progress',async()=>{
    const {retryJointPlan}=await web('useJointPlan');
    const previous=await grant(),start=vi.fn();
    const error={status:'error',reason:'temporary_failure',url:'',managed:true};
    try{
      for(const change of [{planId:'other'},{userId:'other'},{projectId:'other'},{version:'next'},
        {revision:'other'},{page:2},{lang:'es'}]){
        expect(retryJointPlan(previous,{...scope,...change},error,false,start)).toBeUndefined();
      }
      expect(retryJointPlan(previous,scope,{...error,status:'resolving'},false,start)).toBeUndefined();
      expect(start).not.toHaveBeenCalled();
    }finally{previous.dispose();}
  });
  it.each([401,403,200])('keeps the reader closed on a denied or unsigned retry (%i)',async status=>{
    const {watchJointPlan,retryJointPlan,allowJointPreview}=await web('useJointPlan');
    const {launchVolume}=await web('volume-launch');
    const {requestPlanFile}=await web('../copilot/plan-file-client');
    const previous=await grant();
    previous.dispose();
    const post=vi.fn(async()=>Response.json({...file,sheet:undefined},{status}));
    vi.stubGlobal('fetch',post);
    const fresh=retryJointPlan(previous,scope,{status:'error'},false,()=>launchVolume(scope,
      async()=>({access_token:'session'}),(_:unknown,token:string,signal:AbortSignal)=>
        requestPlanFile({...scope,task:'plan'},{Authorization:'Bearer '+token},signal,false)));
    const show=vi.fn(),stop=watchJointPlan(fresh,show);
    try{
      expect(allowJointPreview(previous,{status:'error',reason:'temporary_failure'})).toBe(true);
      expect(allowJointPreview(fresh,{status:'resolving'})).toBe(false);
      await vi.waitFor(()=>expect(show).toHaveBeenCalledWith(expect.objectContaining({
        status:'error',url:'',reason:status===401?'session_required':'unavailable',
      })));
      expect(allowJointPreview(previous,show.mock.calls[0][0])).toBe(false);
      expect(show).toHaveBeenCalledOnce();
      expect(post).toHaveBeenCalledOnce();
    }finally{stop();fresh.dispose();}
  });
});
