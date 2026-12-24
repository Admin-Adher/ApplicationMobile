import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openingPlan } from '../lib/copilot/catalog';
import { pendingForegroundRead } from '../vercel-app/lib/plan-read-priority';

const raw=vi.hoisted(()=>vi.fn());
vi.mock('../vercel-app/app/web/copilot/read-file',()=>({originalPlan:raw}));
// Avoid pulling the browser-only PDF dependency into the Expo type check.
const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/app/web/copilot/plan-document.ts')).href;
const reader=()=>import(/* @vite-ignore */ url);
const headers={Authorization:'Bearer one'};
const input={projectId:'project',planId:'plan',task:'plan',page:1,lang:'fr'};
const signal=new AbortController().signal;
const scope={...input,assetId:'asset',pinLinks:true,roomExamples:true};
const part={images:['data:image/jpeg;base64,/9j/AAAA/9k='],pageCount:2,pages:[{page:1,text:'Chambre 110'}],
  analysis:{width:100,height:100,features:[],lines:[],zones:[],partial:false}};
const prepared={version:1,planId:'plan',assetId:'asset',page:1,part};
const file={assetId:'asset',url:'https://test.invalid/file',prepared,renderVersion:'r1',
  planPins:[{id:'one'}],catalog:openingPlan('plan','plan'),
  reviews:{...scope,owner:'user',memory:{version:12,revisions:[]}}};
const respond=(patch:object={})=>new Response(JSON.stringify({...file,...patch}));
afterEach(()=>{vi.unstubAllGlobals();vi.resetAllMocks();});

describe('prepared web drawing',()=>{
  it('uses a single fresh request for the drawing, catalog, pins and scoped personal memory',async()=>{
    const {openPlan}=await reader();
    const send=vi.fn(async(_url:string,_init:RequestInit)=>respond());
    vi.stubGlobal('fetch',send);
    const menu=vi.fn(),ready=vi.fn(),currentPdf=vi.fn(),count=vi.fn();
    const read=await openPlan({...input,question:'private'},headers,signal,menu,'user',ready,currentPdf);
    const page=await read(1,signal,count);
    expect(menu).toHaveBeenCalledWith(file.catalog);
    expect(ready).toHaveBeenCalledOnce();
    const reviews=ready.mock.calls[0][2];
    expect(reviews('user',scope)).toEqual(file.reviews.memory);
    expect(reviews('user',scope)).toBeUndefined();
    expect(page).toMatchObject({analysis:part.analysis,image:part.images[0],planPins:file.planPins});
    expect(count).toHaveBeenCalledWith(2);
    expect(send).toHaveBeenCalledOnce();
    const request=send.mock.calls[0][1];
    expect(request).toMatchObject({priority:'high',cache:'no-store',redirect:'error'});
    expect(request.headers).toMatchObject({'X-BuildTrack-Prepared':'1','X-BuildTrack-Plan-Reviews':'1'});
    expect(request.body).not.toContain('private');
    expect(currentPdf).not.toHaveBeenCalled();
    expect(raw).not.toHaveBeenCalled();
    const question=page.prepare({...input,question:'Chambre 110'});
    expect(question).toMatchObject({images:part.images,pages:part.pages,pageCount:2,assetId:'asset'});
    expect(question.analysis).not.toHaveProperty('zones');
    expect(question).not.toHaveProperty('planPins');
    expect(()=>page.prepare({...input,planId:'other'})).toThrow('INPUT');
    const second=vi.fn();
    send.mockResolvedValueOnce(respond({planPins:[]}));
    const other=await openPlan(input,headers,signal,undefined,'other',second);
    expect(second.mock.calls[0][2]).toBeUndefined();
    expect((await other(1,signal,count)).planPins).toEqual([]);
    send.mockResolvedValueOnce(new Response('',{status:403}));
    await expect(openPlan(input,headers,signal,undefined,'user',ready)).rejects.toThrow('FORBIDDEN');
    expect(ready).toHaveBeenCalledOnce();
  });

  it('keeps foreground priority through the body and discards a late response after cancellation',async()=>{
    const {openPlan}=await reader();
    const controller=new AbortController(),ready=vi.fn();
    let finish!:(value:unknown)=>void;
    const body=new Promise(resolve=>{finish=resolve;});
    vi.stubGlobal('fetch',async()=>({status:200,ok:true,json:()=>body}));
    const opened=openPlan(input,headers,controller.signal,undefined,'user',ready);
    await Promise.resolve();await Promise.resolve();
    expect(pendingForegroundRead()).toBeDefined();
    controller.abort();finish(file);
    await expect(opened).rejects.toHaveProperty('name','AbortError');
    expect(pendingForegroundRead()).toBeUndefined();
    expect(ready).not.toHaveBeenCalled();
    expect(raw).not.toHaveBeenCalled();
  });

  it.each(['missing','other asset','corrupt','later page'])('keeps the existing signed PDF fallback for %s',async reason=>{
    const {openPlan}=await reader();
    const page=reason==='later page'?2:1;
    const data=reason==='missing'?undefined:reason==='other asset'?{...prepared,assetId:'old'}:prepared;
    if(reason==='corrupt')vi.stubGlobal('Image',class { async decode(){throw Error('JPEG');} });
    const send=vi.fn(async(_url:string,_init:RequestInit)=>respond({prepared:data}));
    vi.stubGlobal('fetch',send);
    const original=vi.fn();
    raw.mockReturnValue(original);
    expect(await openPlan({...input,page},headers,signal,undefined,'user')).toBe(original);
    expect(send).toHaveBeenCalledOnce();
    if(page===2) expect(send.mock.calls[0][1].headers).not.toHaveProperty('X-BuildTrack-Prepared');
    expect(raw.mock.calls[0][1].url).toBe(file.url);
  });

  it.each([401,403])('stops the trial before any PDF read when renewed access returns %i',async status=>{
    const {openPlan}=await reader();
    const send=vi.fn(async()=>respond());
    vi.stubGlobal('fetch',send);
    const read=await openPlan(input,headers,signal,undefined,'user');
    send.mockResolvedValueOnce(new Response('',{status}));
    await expect(read(1,signal,vi.fn(),undefined,true)).rejects.toThrow(status===401?'SESSION':'FORBIDDEN');
    expect(send).toHaveBeenCalledTimes(2);
    expect(raw).not.toHaveBeenCalled();
  });

  it('renews links on demand, rejects changed versions and keeps trial reads out of normal pages',async()=>{
    const {openPlan}=await reader();
    const send=vi.fn(async(_url:string,_init:RequestInit)=>respond());
    vi.stubGlobal('fetch',send);
    const original=vi.fn(async()=>({image:'original'}));
    raw.mockReturnValue(original);
    const renew=vi.fn(async()=>({Authorization:'Bearer two'}));
    const read=await openPlan(input,headers,signal,undefined,'user',undefined,undefined,renew);
    const count=vi.fn();
    expect((await read(1,signal,count)).image).toBe(part.images[0]);
    expect(renew).not.toHaveBeenCalled();
    send.mockResolvedValueOnce(respond({renderVersion:'r2'}));
    await expect(read(2,signal,count)).rejects.toThrow('FORBIDDEN');
    expect(raw).not.toHaveBeenCalled();
    send.mockResolvedValueOnce(respond({url:'https://test.invalid/new'}));
    expect((await read(1,signal,count,undefined,true)).image).toBe('original');
    expect(original).toHaveBeenCalledWith(1,signal,count,undefined,true);
    expect(raw.mock.calls[0][1].url).toBe('https://test.invalid/new');
    expect(send.mock.calls[2][1].headers).toMatchObject({Authorization:'Bearer two'});
    expect(send.mock.calls[2][1].headers).not.toHaveProperty('X-BuildTrack-Prepared');
    expect((await read(2,signal,count)).image).toBe('original');
    expect((await read(1,signal,count)).image).toBe(part.images[0]);
    expect(send).toHaveBeenCalledTimes(3);
  });
});
