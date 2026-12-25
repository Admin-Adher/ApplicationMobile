import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LocatedFeature } from '../lib/copilot/plan-intelligence';
import { recentPages } from '../lib/copilot/plan-page-cache';
import { indexElements } from '../vercel-app/app/web/copilot/plan-explorer-index';

const original = vi.hoisted(()=>vi.fn());
vi.mock('../vercel-app/app/web/copilot/read-file',()=>({originalPlan:original}));
const url = pathToFileURL(resolve(import.meta.dirname,'../vercel-app/app/web/copilot/plan-document.ts')).href;
const reader = ()=>import(/* @vite-ignore */ url);
const signal = new AbortController().signal;
const headers = {Authorization:'Bearer user'};
const input = {projectId:'site',planId:'B',task:'plan',lang:'fr',page:1};
const part = {images:['data:image/jpeg;base64,/9j/AAAA/9k='],pageCount:2,pages:[],
  analysis:{width:100,height:100,features:[],lines:[]}};
const file = {assetId:'asset',url:'https://test.invalid/file',renderVersion:'r1',
  prepared:{version:1,assetId:'asset',page:1,planId:'B',part}};
afterEach(()=>{vi.unstubAllGlobals();vi.resetAllMocks();recentPages.clear();});

describe('Explore and compare',()=>{
  it('orders candidate zones with rooms but counts each in only one filter',()=>{
    const row=(id:string,kind:LocatedFeature['kind'],x:number,y:number):LocatedFeature=>({id,kind,label:id,x,y,pins:[]});
    const items=[row('N','network',0,0),row('E','equipment',5,0),row('R','room',2,1),
      {...row('Z','room',1,1),candidate:true as const},row('A','room',99,0)];
    const before=[...items];
    const {all,groups}=indexElements(items);
    expect(items).toEqual(before);
    expect(all.map(item=>item.id)).toEqual(['A','Z','R','E','N']);
    expect(groups.get('room')).toEqual([items[4],items[2]]);
    expect(groups.get('zone')).toEqual([items[3]]);
    expect(groups.get('symbol')).toBeUndefined();
  });

  it('requests a slim second sheet once and never shares it with the editor',async()=>{
    const {openPlan}=await reader();
    const send=vi.fn(async(_url:string,_init:RequestInit)=>Response.json(file));
    vi.stubGlobal('fetch',send);
    const open=()=>openPlan(input,headers,signal,undefined,'user',undefined,undefined,undefined,'comparison');
    const read=await open();
    const item=await read(1,signal,vi.fn());
    expect(item.image).toBe(part.images[0]);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][1].headers).toMatchObject({
      'X-BuildTrack-Compare':'1','X-BuildTrack-Prepared':'1','X-BuildTrack-Plan-Reviews':'1'});
    expect(original).not.toHaveBeenCalled();
    expect(recentPages.hasSelection('user',{...input,task:'plan',lang:'fr'},1)).toBe(false);
    await openPlan(input,headers,signal,undefined,'user');
    expect(send.mock.calls[1][1].headers).not.toHaveProperty('X-BuildTrack-Compare');
    send.mockResolvedValueOnce(new Response('',{status:403}));
    await expect(open()).rejects.toThrow('FORBIDDEN');
  });

  it('falls back to the full file on other pages and never requests a trimmed catalog',async()=>{
    const {openPlan}=await reader();
    const send=vi.fn(async(_url:string,_init:RequestInit)=>Response.json(file));
    vi.stubGlobal('fetch',send);
    await openPlan({...input,page:2},headers,signal,undefined,'user',undefined,undefined,undefined,'comparison');
    expect(original).toHaveBeenCalledOnce();
    await openPlan(input,headers,signal,vi.fn(),'user',undefined,undefined,undefined,'comparison');
    expect(send.mock.calls[1][1].headers).toMatchObject({'X-BuildTrack-Plan-Catalog':'1'});
    for (const [,init] of send.mock.calls) expect(init.headers).not.toHaveProperty('X-BuildTrack-Compare');
  });
});
