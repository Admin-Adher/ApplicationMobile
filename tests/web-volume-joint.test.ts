import {afterEach,describe,expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';

// Keep the app's native typecheck separate from web-only modules.
const web=(file:string)=>import(/* @vite-ignore */ pathToFileURL(resolve(import.meta.dirname,
  '../vercel-app/app/web/plan-reserve-workspace/'+file+'.ts')).href);
const scope={userId:'owner',projectId:'project',planId:'drawing',lang:'fr',revision:'btmedia://asset',version:'revision',page:1};
const sheet=createHash('sha256').update(JSON.stringify(['owner','project','drawing','btmedia://asset','revision','asset'])).digest('hex');
const file={url:'https://example.invalid/sheet',assetId:'asset',sheet,volumeChecks:{unit:1}};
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
      expect((await launch.take(scope,'session',new AbortController().signal)).volumeChecks).toBeUndefined();
    }finally{stop();launch.dispose();}
  });
});
