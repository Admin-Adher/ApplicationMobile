import {describe,expect,it,vi} from 'vitest';
import {resolve} from 'node:path';
import {readFileSync} from 'node:fs';
import {sheetDigest} from '../vercel-app/lib/cloudflare-sheet';
import {launchVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-launch';
import {overlapsSync} from '../vercel-app/app/web/plan-reserve-workspace/plan-timing';
import {supabaseUrl} from '../vercel-app/lib/supabase-public-config';

const plan={id:'sheet',uri:'https://buildtrack-files.example.workers.dev/test',uploaded_at:'t',revision_number:2};
const request={userId:'owner',projectId:'site',planId:plan.id,lang:'fr' as const,page:1,
  revision:plan.uri,version:JSON.stringify(['t',2])};
const file={url:'https://example.invalid/signed',assetId:'asset',sheet:sheetDigest('owner','site',plan,'asset'),planPins:[],planPinsPartial:false};
const auth=async()=>({access_token:'current'});
const signal=new AbortController().signal;
describe('fresh joint sheet grant',()=>{
  it('uses one request, two consumers and no second take',async()=>{
    const send=vi.fn(async()=>file);
    const open=launchVolume(request,auth,send);
    expect(await open.media()).toBe(file.url);
    expect(await open.take(request,'current',signal)).toBe(file);
    expect(open.take(request,'current',signal)).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
    open.dispose();
  });
  it.each(['userId','projectId','planId','version','revision'])('rejects mismatched %s',async field=>{
    const open=launchVolume({...request,[field]:'changed'},auth,async()=>file);
    await expect(open.media()).rejects.toThrow('FORBIDDEN');
    open.dispose();
  });
  it('rejects a token change and never reuses a denial',async()=>{
    let n=0;
    const open=launchVolume(request,async()=>({access_token:String(n++)}),async()=>file);
    await expect(open.media()).rejects.toThrow('SESSION');
    open.dispose();
    const denied=launchVolume(request,auth,async()=>{throw Error('FORBIDDEN');});
    await expect(denied.media()).rejects.toThrow('FORBIDDEN');
    denied.dispose();
  });
  it('never promotes an ordinary file to a combined grant',async()=>{
    const open=launchVolume(request,auth,async()=>({...file,sheet:undefined}));
    expect(await open.media()).toBeUndefined();
    open.dispose();
  });
  it('keeps registry verification server-only and in the same snapshot as the linked revision',()=>{
    const sql=readFileSync(resolve(import.meta.dirname,'../supabase/migrations/20261230084142_server_cloudflare_sheet_v1.sql'),'utf8');
    expect(sql).toContain('stable security invoker');
    expect(sql).toContain("set search_path = ''");
    expect(sql).toContain('public.server_plan_read_v2(p_actor,p_site,p_plan,1,false)');
    expect(sql).toContain("public.server_get_media_candidates(p_actor,array[sheet->>'uri'])");
    expect(sql).toContain('bool_and(to_jsonb(x)=item)');
    expect(sql).toContain('links not between 1 and 250 or identical is not true');
    expect(sql).toContain('from public, anon, authenticated;');
    expect(sql.match(/grant execute .* to .+;/g)).toEqual([
      'grant execute on function public.server_cloudflare_sheet_v1(uuid,text,text) to service_role;']);
  });
  it('only counts sync reads actually overlapping a paint window',()=>{
    const read=(host:string,path:string,at:number)=>
      overlapsSync([{name:host+'/rest/v1/'+path,startTime:at,duration:100} as PerformanceEntry],100,200);
    expect(read(supabaseUrl,'rpc/mobile_sync_visible_v2',65)).toBe(true);
    expect(read(supabaseUrl,'companies?select=*',165)).toBe(true);
    expect(read(supabaseUrl,'companies',0)).toBe(false);
    expect(read(supabaseUrl,'companies',200)).toBe(false);
    expect(read(supabaseUrl,'rpc/plan_open_visible',120)).toBe(false);
    expect(read('https://external.invalid','companies',120)).toBe(false);
  });
});

describe('overlap empty PDF worker with the two live checks',()=>{
  function fake() {
    const destroy=vi.fn();
    class FakeWorker { promise=Promise.resolve(); destroy=destroy; }
    const module=Promise.resolve({PDFWorker:FakeWorker}) as unknown as NonNullable<Parameters<typeof launchVolume>[3]>['module'];
    const download=vi.fn(async(_url:string,_signal:AbortSignal)=>({data:new Uint8Array([19])}));
    return {options:{module,download},destroy,download};
  }
  it('only starts bytes after a valid grant and hands off both resources once',async()=>{
    const {options,download,destroy}=fake();
    const open=launchVolume(request,auth,async()=>file,options);
    await options.module;
    expect(download).not.toHaveBeenCalled();
    await Promise.all([open.media(),open.media()]);
    expect(download).toHaveBeenCalledTimes(1);
    expect(open.pdf?.takePdf(file.url+'other',signal)).toBeUndefined();
    expect((await open.pdf?.takePdf(file.url,signal))?.data[0]).toBe(19);
    expect(open.pdf?.takePdf(file.url,signal)).toBeUndefined();
    const worker=open.pdf?.takeWorker();
    expect(open.pdf?.takeWorker()).toBeUndefined();
    open.dispose();
    expect(destroy).not.toHaveBeenCalled();
    worker!.destroy();
    expect(destroy).toHaveBeenCalledTimes(1);
  });
  it.each(['denied','signed-out','invalid','unconfirmed'])('never reads a PDF when %s', async mode=>{
    const {options,download,destroy}=fake();
    let turn=0;
    const open=launchVolume(request,async()=>({access_token:mode==='signed-out'?String(++turn):'ok'}),async()=>{
      if(mode==='denied')throw Error('FORBIDDEN');
      return {...file,sheet:mode==='unconfirmed'?undefined:mode==='invalid'?'wrong':file.sheet};
    },options);
    if(mode==='unconfirmed')expect(await open.media()).toBeUndefined();
    else await expect(open.media()).rejects.toThrow(mode==='signed-out'?'SESSION':'FORBIDDEN');
    open.dispose();
    expect(download).not.toHaveBeenCalled();
    expect(destroy).toHaveBeenCalledTimes(1);
  });
  it('cancels the unclaimed response and destroys a worker exactly once on close',async()=>{
    const {options,download,destroy}=fake();
    const open=launchVolume(request,auth,async()=>file,options);
    await open.media();
    open.dispose();open.dispose();
    expect(download.mock.calls[0][1].aborted).toBe(true);
    expect(open.pdf?.takePdf(file.url,signal)).toBeUndefined();
    expect(destroy).toHaveBeenCalledTimes(1);
  });
  it('hands cancellation to the mounted reader and propagates transfer failures without replay',async()=>{
    const {options,download}=fake();
    const open=launchVolume(request,auth,async()=>file,options);
    download.mockRejectedValueOnce(Error('broken'));
    await open.media();
    const reader=new AbortController();
    const pending=open.pdf!.takePdf(file.url,reader.signal)!;
    reader.abort();
    await expect(pending).rejects.toThrow('broken');
    expect(download.mock.calls[0][1].aborted).toBe(true);
    expect(download).toHaveBeenCalledTimes(1);
    open.dispose();
  });
});

describe('slow or interrupted joint grants',()=>{
  it('accepts a live late response with all guards and discards an unused response',async()=>{
    vi.useFakeTimers();
    try{
      const slow=async()=>{await new Promise(resolve=>setTimeout(resolve,28500));return file;};
      const open=launchVolume(request,auth,slow);
      const pending=open.media();
      const orphan=launchVolume(request,auth,slow);
      await vi.advanceTimersByTimeAsync(28500);
      expect(await pending).toBe(file.url);
      expect(await open.take(request,'current',signal)).toBe(file);
      expect(orphan.take(request,'current',signal)).toBeUndefined();
      open.dispose();orphan.dispose();
      expect(vi.getTimerCount()).toBe(0);
    }finally{vi.useRealTimers();}
  });
  it('still cancels a hung server read and releases its worker',async()=>{
    vi.useFakeTimers();
    try{
      const open=launchVolume(request,auth,(_,__,active)=>new Promise((_,reject)=>{
        active.addEventListener('abort',()=>reject(active.reason),{once:true});
      }));
      const result=expect(open.media()).rejects.toMatchObject({name:'AbortError'});
      await vi.advanceTimersByTimeAsync(32000);
      await result;
      expect(open.take(request,'current',signal)).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    }finally{vi.useRealTimers();}
  });
  it.each(['TIMEOUT','PLAN_GATEWAY'])('retries %s once with a live session, then shares that single result',async kind=>{
    const send=vi.fn().mockRejectedValueOnce(Object.assign(Error(kind),{code:kind})).mockResolvedValue(file);
    const open=launchVolume(request,auth,send);
    expect(await Promise.all([open.media(),open.media()])).toEqual([file.url,file.url]);
    expect(await open.take(request,'current',signal)).toBe(file);
    expect(send).toHaveBeenCalledTimes(2);
    open.dispose();
  });
  it.each(['FORBIDDEN','SESSION','UNAVAILABLE','RATE','TIMEOUT'])('never retries %s after refusal or across sessions',async code=>{
    const send=vi.fn().mockRejectedValue(Error(code));
    let calls=0;
    const open=launchVolume(request,async()=>({access_token:String(calls++)}),send);
    await expect(open.media()).rejects.toThrow(code==='TIMEOUT'?'SESSION':code);
    expect(send).toHaveBeenCalledTimes(1);
    open.dispose();
  });
  it('bounds a persistent transient error to one retry',async()=>{
    const send=vi.fn().mockRejectedValue(Error('TIMEOUT'));
    const open=launchVolume(request,auth,send);
    await expect(open.media()).rejects.toThrow('TIMEOUT');
    expect(send).toHaveBeenCalledTimes(2);
    open.dispose();
  });
});
