import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { planMediaType } from '../lib/copilot/plan-wire';
import { fetchCopilotJson, previewPlanPage, selectedPlanReader, type PlanReader } from '../lib/copilot/mobileService';
import { pinsForPage, previewSummary } from '../lib/copilot/planPinView';
import { recentPages } from '../lib/copilot/plan-page-cache';

// Exercise the real imperative reader. A non-null job would mount a WebView.
const stubs = vi.hoisted(() => ({ setJob:vi.fn() }));
vi.mock('react',()=>({
  default:{}, forwardRef:(component:unknown)=>component, useEffect:vi.fn(),
  useRef:(value:unknown)=>({current:value}), useState:()=>[null,stubs.setJob],
  useImperativeHandle:(ref:{current:unknown},read:()=>unknown)=>{ ref.current=read(); },
}));
vi.mock('react/jsx-dev-runtime',()=>({jsxDEV:vi.fn()}));
vi.mock('react/jsx-runtime',()=>({jsx:vi.fn(),jsxs:vi.fn()}));
vi.mock('react-native',()=>({ View:'View', Image:'Image', Platform:{} }));
vi.mock('react-native-webview',()=>({ default:'WebView' }));
vi.mock('expo-image-manipulator',()=>({}));
vi.mock('expo-crypto',()=>({randomUUID:()=> 'opaque'}));
vi.mock('../lib/supabaseRest',()=>({getSupabaseAuthenticatedSession:async()=>({userId:'owner',accessToken:'token'})}));
vi.mock('../lib/clientVersion',()=>({privateMediaClientHeaders:()=>({})}));
vi.mock('../lib/apiBase',()=>({canonicalApiBaseUrl:()=> 'https://test.invalid'}));
vi.mock('../lib/media',()=>({currentMediaCacheUserId:()=> 'owner'}));

type Ref = { current:PlanReader|null };
let mount:(props:object,ref:Ref)=>void;
beforeAll(async()=>{
  const url=pathToFileURL(resolve(import.meta.dirname,'../components/copilot/CopilotReader.tsx')).href;
  mount=(await import(/* @vite-ignore */ url)).default;
});
afterEach(()=>{
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  recentPages.clear();
});
const scope={projectId:'s',planId:'p',page:1,lang:'fr' as const};
const analysis={width:100,height:100,features:[],lines:[],partial:false};
const part={pageCount:2,pages:[{page:1,text:'Hall'}],images:['data:image/jpeg;base64,/9j/AAAA/9k='],analysis};
function file(version=1) {
  return {
    assetId:'asset',url:'https://test.invalid/private',
    planPins:[{number:version,x:10,y:15,status:'open',title:'now'}],
    prepared:{version:1,assetId:'asset',planId:'p',page:1,part},
    reviews:{...scope,owner:'owner',assetId:'asset',memory:{version,revisions:[]}},
  };
}
function start() {
  const ref:Ref={current:null};
  mount({},ref);
  return (controller=new AbortController(),page=1,trial=false,comparison=false,local=false)=>
    previewPlanPage('owner',{...scope,page},controller,ref,undefined,undefined,
      trial ? {assetId:'asset',pageCount:2} : undefined,vi.fn(),comparison?'comparison':local?'viewingLocal':undefined);
}
describe('Prepared mobile sheet',()=>{
  it('opens the exact page without mounting a renderer and always gets current pins, reviews and access',async()=>{
    const post=vi.fn().mockResolvedValueOnce(Response.json(file(1)))
      .mockResolvedValueOnce(Response.json(file(2))).mockResolvedValueOnce(new Response(null,{status:403}));
    vi.stubGlobal('fetch',post);
    const read=start();
    for (const version of [1,2]) {
      const result=await read();
      expect(result).toMatchObject({...part,layer:{planPins:[{number:version}]}});
      expect(result.initial?.('owner',{...scope,assetId:'asset',pinLinks:true,roomExamples:true})?.version).toBe(version);
    }
    await expect(read()).rejects.toThrow('FORBIDDEN');
    expect(post).toHaveBeenCalledTimes(3);
    for(const [url,init] of post.mock.calls){
      expect(url).toBe('https://test.invalid/api/copilot/file');
      expect(init.headers).toMatchObject({'X-BuildTrack-Prepared':'1','X-BuildTrack-Plan-Reviews':'1'});
      expect(init.headers['X-BuildTrack-Compare']).toBeUndefined();
    }
    expect(stubs.setJob.mock.calls.some(([job])=>!!job)).toBe(false);
  });
  it('uses the reduced projection only for B, without contaminating the main page or reusing its rights',async()=>{
    const b={...file(),renderVersion:'rev',planPins:undefined};
    b.prepared.part={...part,pages:[]};
    const a={...file(2),renderVersion:'rev'};
    a.prepared.part={...part,pages:[{page:1,text:'Full question text'}]};
    const post=vi.fn().mockResolvedValueOnce(Response.json(b)).mockResolvedValueOnce(Response.json(a))
      .mockResolvedValueOnce(new Response(null,{status:403}));
    vi.stubGlobal('fetch',post);
    const read=start();
    const put=vi.spyOn(recentPages,'put');
    try {
      const reduced=await read(undefined,1,false,true);
      expect(reduced.pages).toEqual([]);
      expect(reduced.layer.planPins).toBeUndefined();
      expect(reduced.initial?.('owner',{...scope,assetId:'asset',pinLinks:true,roomExamples:true})?.version).toBe(1);
      expect(post.mock.calls[0][1].headers).toMatchObject({
        'X-BuildTrack-Compare':'1','X-BuildTrack-Prepared':'1','X-BuildTrack-Plan-Reviews':'1',
      });
      expect(put).not.toHaveBeenCalled();
      const full=await read();
      expect(full.pages?.[0].text).toBe('Full question text');
      expect(full.layer.planPins?.[0].number).toBe(2);
      expect(post.mock.calls[1][1].headers['X-BuildTrack-Compare']).toBeUndefined();
      await expect(read(undefined,1,false,true)).rejects.toThrow('FORBIDDEN');
      expect(post).toHaveBeenCalledTimes(3);
    } finally {put.mockRestore();}
  });
  it.each(['missing','wrong-asset','page-2','trial','comparison','comparison-page-2','comparison-trial'])('uses a fresh renderer for %s',async mode=>{
    const data=file();
    if(mode==='wrong-asset')data.prepared.assetId='different';
    const post=vi.fn().mockResolvedValue(Response.json(mode==='missing'||mode==='comparison'?{...data,prepared:undefined}:data));
    vi.stubGlobal('fetch',post);
    const c=new AbortController();
    const later=mode.endsWith('page-2'),trial=mode.endsWith('trial');
    const response=start()(c,later?2:1,trial,mode.startsWith('comparison')).catch(e=>e.message);
    await vi.waitFor(()=>expect(stubs.setJob.mock.calls.some(([job])=>!!job?.script)).toBe(true));
    c.abort();
    expect(await response).toBe('NETWORK');
    const headers=post.mock.calls[0][1].headers;
    expect(headers['X-BuildTrack-Prepared']).toBe(later||trial?undefined:'1');
    expect(headers['X-BuildTrack-Compare']).toBe(mode==='comparison'?'1':undefined);
  });
});

describe('Recovering a first-page transfer',()=>{
  afterEach(()=>{ vi.useRealTimers(); });
  it.each([408,502,503,504,0])('recovers once from a short interruption (%i)',async status=>{
    vi.useFakeTimers();
    const post=vi.fn();
    if (status) post.mockResolvedValueOnce(new Response(null,{status}));
    else post.mockRejectedValueOnce(new TypeError('Network request failed'));
    post.mockResolvedValueOnce(Response.json(file(2)));
    vi.stubGlobal('fetch',post);
    const result=start()();
    await vi.advanceTimersByTimeAsync(1199);
    expect(post).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await result).layer.planPins?.[0].number).toBe(2);
    expect(post).toHaveBeenCalledTimes(2);
  });
  it('only retries an interrupted body, not invalid JSON',async()=>{
    vi.useFakeTimers();
    const post=vi.fn().mockResolvedValueOnce({ok:true,status:200,json:async()=>{throw new TypeError('closed')} })
      .mockResolvedValueOnce(Response.json(file())).mockResolvedValueOnce(new Response('{'));
    vi.stubGlobal('fetch',post);
    const read=start();
    const result=read();
    await vi.advanceTimersByTimeAsync(1200);
    expect((await result).pageCount).toBe(2);
    await expect(read()).rejects.toThrow('INVALID_RESPONSE');
    expect(post).toHaveBeenCalledTimes(3);
  });
  it.each([403,429,413])('does not retry a refused file (%i)',async status=>{
    const post=vi.fn().mockResolvedValue(new Response(null,{status}));
    vi.stubGlobal('fetch',post);
    await expect(start()()).rejects.toThrow();
    expect(post).toHaveBeenCalledTimes(1);
  });
  it('honors server backoff and cancels delayed work on a page switch',async()=>{
    vi.useFakeTimers();
    const post=vi.fn().mockResolvedValueOnce(new Response(null,{status:503,headers:{'retry-after':'30'}}))
      .mockRejectedValueOnce(new TypeError('offline'));
    vi.stubGlobal('fetch',post);
    const read=start();
    await expect(read()).rejects.toThrow('UNAVAILABLE');
    const stop=new AbortController();
    const result=expect(read(stop)).rejects.toThrow('NETWORK');
    await vi.advanceTimersByTimeAsync(500);
    stop.abort();
    await vi.advanceTimersByTimeAsync(3000);
    await result;
    expect(post).toHaveBeenCalledTimes(2);
  });
  it('counts only visible pins from the current sheet, without guessing unknown states',()=>{
    const pin=file().planPins[0];
    const layer=pinsForPage({planPins:[pin,{...pin,number:2,status:'closed'},
      {...pin,number:3,status:'open'},{...pin,number:4,page:2},{...pin,number:5,status:'toString'},
      {...pin,number:6,x:-1}]},1,2);
    expect(previewSummary(layer.items,'fr')).toBe('Ouverte (2) · Clôturée (1)');
  });

  it('accepts a delayed authorized sheet once, while a mounted preview remains interactive',async()=>{
    vi.useFakeTimers();
    const post=vi.fn().mockImplementationOnce(()=>new Promise(resolve=>setTimeout(()=>resolve(Response.json(file(3))),39100)));
    vi.stubGlobal('fetch',post);
    const pending=start()(new AbortController(),1,false,false,true);
    await vi.advanceTimersByTimeAsync(39100);
    expect((await pending).layer.planPins?.[0].number).toBe(3);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each(['stop','refuse','timeout','no-image'])('respects %s while waiting for the opening',async mode=>{
    vi.useFakeTimers();
    const post=vi.fn().mockImplementationOnce(()=>new Promise(resolve=>{
      if(mode==='refuse') setTimeout(()=>resolve(new Response(null,{status:403})),26000);
    }));
    vi.stubGlobal('fetch',post);
    const stop=new AbortController();
    const result=expect(start()(stop,1,false,false,mode!=='no-image')).rejects
      .toThrow(mode==='stop'?'NETWORK':mode==='refuse'?'FORBIDDEN':'TIMEOUT');
    await vi.advanceTimersByTimeAsync(mode==='no-image'?20000:26000);
    if(mode==='stop') stop.abort();
    if(mode==='timeout') await vi.advanceTimersByTimeAsync(34000);
    await result;
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('does not mask the comparison timeout as a change of selection',async()=>{
    vi.useFakeTimers();
    const post=vi.fn().mockImplementationOnce(()=>new Promise(()=>{})).mockResolvedValueOnce(Response.json(file()));
    vi.stubGlobal('fetch',post);
    const read=start();
    const stop=new AbortController();
    const outcome=expect(read(stop,1,false,true)).rejects.toThrow('TIMEOUT');
    await vi.advanceTimersByTimeAsync(20000);
    await outcome;
    expect(stop.signal.aborted).toBe(false);
    expect(post.mock.calls[0][1].signal.aborted).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);
    expect((await read()).pageCount).toBe(2);
  });
});

describe('Explicit PDF selection to native reader', () => {
  const plan = {
    id:'p', chantierId:'s', uri:'btmedia://asset', fileType:'pdf' as const,
    name:'Plan', uploadedAt:'1', revisionNumber:2,
  };
  function picker() {
    const selection = selectedPlanReader('owner','s','fr');
    const ref:Ref = {current:null};
    mount({selection}, ref);
    return {
      selection,
      read:(controller = new AbortController()) =>
        previewPlanPage('owner',scope,controller,ref,vi.fn(),undefined,undefined,vi.fn()),
    };
  }
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
  it('negotiates the new representation only for enabled prepared file reads', async () => {
    const post=vi.fn().mockImplementation(async()=>Response.json(file()));
    vi.stubGlobal('fetch',post);
    const init={method:'POST',headers:{'X-BuildTrack-Prepared':'1'}};
    const endpoint='https://test.invalid/api/copilot/file';
    vi.stubEnv('EXPO_PUBLIC_PLAN_READER_V2','0');
    await fetchCopilotJson(endpoint,init);
    vi.stubEnv('EXPO_PUBLIC_PLAN_READER_V2','1');
    await fetchCopilotJson(endpoint,{method:'POST',headers:{}});
    await fetchCopilotJson('https://test.invalid/api/copilot',init);
    await fetchCopilotJson(endpoint,init);
    expect(post.mock.calls.map(args=>args[1].headers.Accept)).toEqual([undefined,undefined,undefined,planMediaType]);
    expect(init.headers).toEqual({'X-BuildTrack-Prepared':'1'});
  });
  it('uses the single authorized POST already running for the tapped page and releases it after settlement',async()=>{
    vi.useFakeTimers();
    let finish!: (response:Response)=>void;
    const post=vi.fn().mockImplementationOnce(()=>new Promise<Response>(resolve=>{ finish=resolve; }))
      .mockResolvedValueOnce(Response.json(file(2)));
    vi.stubGlobal('fetch',post);
    const {selection,read}=picker();
    expect(post).not.toHaveBeenCalled();
    selection.select(plan);
    selection.select({...plan});
    await vi.advanceTimersByTimeAsync(1);
    expect(post).toHaveBeenCalledTimes(1);
    expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({projectId:'s',task:'plan',planId:'p',lang:'fr'});
    const display=selection.display('owner',plan.uri);
    const pending=read();
    await vi.advanceTimersByTimeAsync(1);
    expect(post).toHaveBeenCalledTimes(1);
    finish(Response.json(file(1)));
    expect((await pending).layer.planPins?.[0].number).toBe(1);
    expect(await display).toBe(file().url);
    expect(await selection.display('owner',plan.uri)).toBeUndefined();
    expect((await read()).layer.planPins?.[0].number).toBe(2);
    expect(post).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('ignores implicit, stale and cross-project selections and stops on a revision change',async()=>{
    vi.useFakeTimers();
    const post=vi.fn(()=>new Promise<Response>(()=>{}));
    vi.stubGlobal('fetch',post);
    const {selection}=picker();
    selection.retain(plan);
    selection.select({...plan,chantierId:'other'});
    selection.select({...plan,isLatestRevision:false});
    selection.select({...plan,fileDeletedAt:'today'});
    selection.select({...plan,uri:'file://local'});
    await vi.advanceTimersByTimeAsync(1);
    expect(post).not.toHaveBeenCalled();
    selection.select(plan);
    await vi.advanceTimersByTimeAsync(1);
    const signal=(post.mock.calls[0] as unknown as [string,RequestInit])[1].signal;
    selection.retain({...plan,revisionNumber:3});
    expect(signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('never promotes an already settled response into a new reader session',async()=>{
    vi.useFakeTimers();
    const post=vi.fn().mockResolvedValueOnce(Response.json(file()))
      .mockResolvedValueOnce(new Response(null,{status:403}));
    vi.stubGlobal('fetch',post);
    const {selection,read}=picker();
    selection.select(plan);
    await vi.advanceTimersByTimeAsync(5);
    await expect(read()).rejects.toThrow('FORBIDDEN');
    expect(post).toHaveBeenCalledTimes(2);
  });
  it('rejects a replaced session, never hands a URL to another account, and aborts an abandoned read',async()=>{
    vi.useFakeTimers();
    const post=vi.fn().mockImplementation(()=>new Promise<Response>(()=>{}));
    vi.stubGlobal('fetch',post);
    const {selection}=picker();
    selection.select(plan);
    await vi.advanceTimersByTimeAsync(1);
    const [url,init]=post.mock.calls[0];
    expect(await selection.display('other',plan.uri)).toBeUndefined();
    expect(await selection.display('owner','btmedia://other')).toBeUndefined();
    expect(selection.take('owner',url,{...init,signal:new AbortController().signal,
      headers:{...init.headers,Authorization:'Bearer changed'}})).toBeUndefined();
    expect(init.signal.aborted).toBe(true);
    selection.select(plan);
    await vi.advanceTimersByTimeAsync(5001);
    expect(post.mock.calls[1][1].signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
