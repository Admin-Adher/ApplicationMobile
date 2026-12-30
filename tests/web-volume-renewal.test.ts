import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {sheetDigest} from '../vercel-app/lib/cloudflare-sheet';
import {launchVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-launch';
import {watchSheet} from '../vercel-app/app/web/plan-reserve-workspace/useCloudflareSheet';

const plan={id:'drawing',uri:'btmedia://revision',uploaded_at:'t',revision_number:4};
const request={userId:'owner',projectId:'site',planId:plan.id,lang:'fr' as const,page:1,
  revision:plan.uri,version:JSON.stringify(['t',4])};
const digest=sheetDigest('owner','site',plan,'revision');
const file=(n:number)=>({url:'https://example.invalid/'+n,assetId:'revision',sheet:digest,
  planPins:[],planPinsPartial:false,volumeChecks:{unit:n}});
const signal=new AbortController().signal;
const auth=async()=>({access_token:'session'});
type Send=Parameters<typeof launchVolume>[2];

async function mounted(next:Send,check=auth,renew=true){
  const send=vi.fn<Send>().mockResolvedValueOnce(file(1)).mockImplementation(next);
  const launch=launchVolume(request,check,send);
  const publish=vi.fn();
  const stop=watchSheet(launch,renew,publish);
  await vi.waitFor(()=>expect(publish).toHaveBeenCalledOnce());
  expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({status:'ready',url:file(1).url}));
  expect(await launch.take(request,'session',signal)).toEqual(file(1));
  return {launch,send,publish,stop};
}

describe('joint grant renewal',()=>{
  beforeEach(()=>{vi.useFakeTimers();});
  afterEach(()=>{vi.useRealTimers();});
  it('drops the URL at 105s and shares one newly authorized read per turn',async()=>{
    let counter=1;
    const {launch,send,publish,stop}=await mounted(async()=>file(++counter));
    for(let n=2;n<=3;n++){
      await vi.advanceTimersToNextTimerAsync();
      expect(publish).toHaveBeenNthCalledWith(n*2-2,{url:'',managed:true,status:'resolving'});
      await vi.waitFor(()=>expect(publish).toHaveBeenLastCalledWith({url:file(n).url,managed:true,status:'ready'}));
      expect(send).toHaveBeenCalledTimes(n);
      await expect(launch.take({...request,currentUrl:file(n-1).url},'session',signal)).rejects.toThrow('FORBIDDEN');
      const current={...request,currentUrl:file(n).url};
      expect(await launch.take(current,'session',signal)).toEqual(file(n));
      expect(launch.take(current,'session',signal)).toBeUndefined();
    }
    stop();launch.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each(['denial','revoked','invalid','missing','changed-session'])('ends without a fallback on %s',async mode=>{
    let count=0;
    const {launch,send,publish,stop}=await mounted(async()=>{
      if(mode==='denial')throw Error('FORBIDDEN');
      if(mode==='revoked')throw Error('SESSION');
      if(mode==='invalid')return {...file(2),sheet:'another'};
      if(mode==='missing')return {...file(2),sheet:undefined};
      return file(2);
    },async()=>({access_token:++count===4?'another':'session'}));
    await vi.advanceTimersToNextTimerAsync();
    await vi.waitFor(()=>expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({status:'error',url:''})));
    await vi.advanceTimersByTimeAsync(210000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(launch.take(request,'session',signal)).toBeUndefined();
    expect(publish).toHaveBeenCalledTimes(3);
    stop();launch.dispose();
  });
  it('aborts an in-flight renewal when the selection changes',async()=>{
    let finish!:(value:ReturnType<typeof file>)=>void;
    const {send,publish,stop}=await mounted(()=>new Promise(resolve=>{finish=resolve;}));
    await vi.advanceTimersToNextTimerAsync();
    expect(send).toHaveBeenCalledTimes(2);
    stop();
    expect(send.mock.calls[1][2].aborted).toBe(true);
    finish(file(2));
    await vi.advanceTimersByTimeAsync(210000);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('keeps the normal expiry outside the opt-in picker',async()=>{
    const {launch,send,publish,stop}=await mounted(async()=>file(2),auth,false);
    await vi.advanceTimersToNextTimerAsync();
    expect(publish).toHaveBeenLastCalledWith();
    expect(send).toHaveBeenCalledOnce();
    stop();launch.dispose();
  });
});
