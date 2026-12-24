import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestFile, requestPlanFile } from '../vercel-app/app/web/copilot/plan-file-client';
import { viewerPdf } from '../vercel-app/app/web/copilot/viewer-pdf';
import { foregroundRead } from '../vercel-app/lib/plan-read-priority';
import { readWorkspacePages } from '../vercel-app/lib/workspace-pages';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const input={task:'plan' as const,projectId:'one',lang:'fr' as const,planId:'two',page:3,question:'private'};
const headers={Authorization:'Bearer test'};
const response=()=>new Response(JSON.stringify({url:'https://test.invalid/media',assetId:'three'}));

describe('web reader opening',()=>{
  it('uses one fresh request per opening, with no draft and an exact page for the optional reviews',async()=>{
    const send=vi.fn(async (_url:string,_init:RequestInit)=>response());
    vi.stubGlobal('fetch',send);
    const {signal}=new AbortController();
    await requestPlanFile(input,headers,signal,true);
    await requestPlanFile({...input,page:1},headers,signal,false);
    await requestFile(input,headers,signal);
    expect(send).toHaveBeenCalledTimes(3);
    const [main,compare,ordinary]=send.mock.calls.map(([,init])=>init);
    expect(main).toMatchObject({method:'POST',cache:'no-store',signal,redirect:'error',headers:{
      ...headers,'X-BuildTrack-Plan-Catalog':'1','X-BuildTrack-Plan-Reviews':'3',
    }});
    expect(JSON.parse(String(main.body))).toEqual({projectId:'one',task:'plan',planId:'two',lang:'fr'});
    expect(compare.headers).toMatchObject({'X-BuildTrack-Plan-Reviews':'1'});
    expect(compare.headers).not.toHaveProperty('X-BuildTrack-Plan-Catalog');
    expect(ordinary.headers).not.toHaveProperty('X-BuildTrack-Plan-Reviews');
  });
  it('keeps denied access terminal',async()=>{
    const send=vi.fn(async()=>new Response('',{status:403}));
    vi.stubGlobal('fetch',send);
    await expect(requestPlanFile(input,headers,new AbortController().signal,true)).rejects.toThrow('FORBIDDEN');
    expect(send).toHaveBeenCalledOnce();
  });
  it('can read the complete mounted viewer when it becomes available mid-sync',async()=>{
    vi.useFakeTimers();
    const source=viewerPdf(), local=new Blob(['%PDF-']);
    const waiting=source.currentPdf();
    await vi.advanceTimersByTimeAsync(800);
    source.update(async()=>local);
    expect(await waiting).toBe(local);
    expect(vi.getTimerCount()).toBe(0);
    source.update(undefined);
    const abandoned=source.currentPdf();
    source.clear();
    expect(await abandoned).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    const late=source.currentPdf();
    await vi.advanceTimersByTimeAsync(6_001);
    source.update(async()=>local);
    expect(await late).toBeUndefined();
  });
});

describe('web sync with a foreground sheet',()=>{
  const rows=Array.from({length:460},(_,id)=>({id}));
  const query=async (_signal:AbortSignal,from:number,to:number)=>({data:rows.slice(from,to+1),error:null});
  it('leaves the first page active, defers one heavy continuation and preserves overlap',async()=>{
    vi.useFakeTimers();
    let release!:()=>void;
    const opening=foregroundRead(()=>new Promise<void>(done=>{release=done;}));
    const read=vi.fn(query);
    const page=readWorkspacePages('reserves',read);
    await vi.advanceTimersByTimeAsync(500);
    expect(read).toHaveBeenCalledOnce();
    release(); await opening;
    expect(await page).toEqual(rows);
    expect(read.mock.calls.map(([,from])=>from)).toEqual([0,199,399]);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('caps the entire pause even if the request stalls and handles account switch immediately',async()=>{
    vi.useFakeTimers();
    let release!:()=>void;
    const opening=foregroundRead(()=>new Promise<void>(done=>{release=done;}));
    const control=new AbortController();
    const aborted=readWorkspacePages('photos',query,{signal:control.signal});
    const page=readWorkspacePages('messages',query);
    await vi.advanceTimersByTimeAsync(1);
    control.abort();
    await expect(aborted).rejects.toMatchObject({name:'AbortError'});
    await vi.advanceTimersByTimeAsync(4000);
    expect(await page).toEqual(rows);
    release(); await opening;
    expect(vi.getTimerCount()).toBe(0);
  });
});
