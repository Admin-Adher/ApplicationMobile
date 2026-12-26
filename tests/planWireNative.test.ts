import { afterEach, describe, expect, it, vi } from 'vitest';
import { planFrame } from '../vercel-app/lib/plan-wire-server';
import { decodePlanResponse, planMediaType } from '../lib/copilot/plan-wire';
import { fetchPreparedSheet } from '../lib/copilot/mobileService';

vi.mock('react-native',()=>({Image:{},Platform:{}}));
vi.mock('expo-image-manipulator',()=>({}));
vi.mock('../lib/supabaseRest',()=>({}));
vi.mock('../lib/media',()=>({}));
vi.mock('../lib/clientVersion',()=>({}));
vi.mock('../lib/apiBase',()=>({}));
vi.mock('../lib/copilot/mobileModel',()=>({}));

const url='https://test.invalid/api/copilot/file';
const init={method:'POST',headers:{'X-BuildTrack-Prepared':'1','X-BuildTrack-Compare':'1',
  Authorization:'Bearer synthetic'},body:'{}'};
const request=new Request(url,{headers:{Accept:planMediaType}});
function sheet(n=6145) {
  const pixels=Buffer.alloc(n);
  for(let i=0;i<n;i++)pixels[i]=i%256;
  pixels.set([255,216,255]);
  const image='data:image/jpeg;base64,'+pixels.toString('base64');
  return {assetId:'asset',title:'Étage 漢 🗺️ %20 100% '+ 'à😀'.repeat(1200),prepared:{
    page:1,version:1,assetId:'asset',part:{images:[image],pages:[],analysis:{features:[]}}
  }};
}
function binary(body:object) {
  return {ok:true,status:200,headers:new Headers({'content-type':planMediaType}),...body} as Response;
}
function intercept(post:ReturnType<typeof vi.fn>) {
  vi.stubEnv('EXPO_PUBLIC_PLAN_READER_V2','1');
  vi.stubGlobal('fetch',post);
}
afterEach(()=>{ vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('React Native plan transport',()=>{
  it.each([3,4,5,6143,6144,6145,1049982])('reads %i bytes without btoa, TextDecoder or large calls',async n=>{
    const data=sheet(n), response=planFrame(request,data,{})!;
    vi.stubGlobal('btoa',undefined);
    vi.stubGlobal('TextDecoder',undefined);
    expect(await decodePlanResponse(response)).toEqual(data);
  });
  it('handles a decoder that ignores subarray offsets and a native decoder rejecting options',async()=>{
    const Decoder=TextDecoder, data=sheet();
    vi.stubGlobal('TextDecoder',class { decode(bytes:Uint8Array){return new Decoder().decode(bytes.buffer);} });
    expect(await decodePlanResponse(planFrame(request,data,{})!)).toEqual(data);
    vi.stubGlobal('TextDecoder',class { constructor(){throw TypeError('unsupported');} });
    expect(await decodePlanResponse(planFrame(request,data,{})!)).toEqual(data);
  });
  it('uses the same response blob if the direct body reader is absent',async()=>{
    const data=sheet(),blob=await planFrame(request,data,{})!.blob();
    const post=vi.fn().mockResolvedValue(binary({blob:async()=>blob}));
    intercept(post);
    expect(await fetchPreparedSheet(url,init)).toEqual(data);
    expect(post).toHaveBeenCalledTimes(1);
  });
  it('supports a FileReader-only native blob and releases it after use',async()=>{
    const data=sheet(), result=await planFrame(request,data,{})!.arrayBuffer();
    const close=vi.fn();
    vi.stubGlobal('FileReader',class {
      result=result;
      onload?:()=>void;
      readAsArrayBuffer(){this.onload?.();}
    });
    expect(await decodePlanResponse(binary({blob:async()=>({close})}))).toEqual(data);
    expect(close).toHaveBeenCalledTimes(1);
  });
  it('selects JSON up front on a runtime with no binary reader',async()=>{
    const data=sheet(), post=vi.fn().mockResolvedValue(Response.json(data));
    intercept(post);
    vi.stubGlobal('Response',class {});
    expect(await fetchPreparedSheet(url,init)).toEqual(data);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][1].headers.Accept).toBe('application/json');
  });
  it('allows one JSON read for unavailable readers, keeping scope, credentials and cancellation',async()=>{
    const data=sheet(),post=vi.fn().mockResolvedValueOnce(binary({})).mockResolvedValueOnce(Response.json(data));
    intercept(post);
    expect(await fetchPreparedSheet(url,init)).toEqual(data);
    expect(post).toHaveBeenCalledTimes(2);
    const first=post.mock.calls[0][1],second=post.mock.calls[1][1];
    expect(first.headers.Accept).toBe(planMediaType);
    expect(second).toEqual({...first,headers:{...init.headers,Accept:'application/json'}});
    expect(second.signal).toBe(first.signal);
  });
  it('never retries unavailable readers twice',async()=>{
    const post=vi.fn().mockResolvedValue(binary({}));
    intercept(post);
    await expect(fetchPreparedSheet(url,init)).rejects.toThrow('INVALID_RESPONSE');
    expect(post).toHaveBeenCalledTimes(2);
  });
  it.each([401,403,429])('does not renegotiate status %i',async status=>{
    const post=vi.fn().mockResolvedValue(binary({ok:false,status,json:async()=>({})}));
    intercept(post);
    await expect(fetchPreparedSheet(url,init)).rejects.toThrow();
    expect(post).toHaveBeenCalledTimes(1);
  });
  it('does not renegotiate on cancellation',async()=>{
    const controller=new AbortController();
    const post=vi.fn().mockImplementation(async()=>{controller.abort();return binary({});});
    intercept(post);
    await expect(fetchPreparedSheet(url,{...init,signal:controller.signal})).rejects.toThrow('NETWORK');
    expect(post).toHaveBeenCalledTimes(1);
  });
  it('does not repeat malformed, incomplete, or interrupted binary bodies',async()=>{
    const data=sheet(), frame=new Uint8Array(await planFrame(request,data,{})!.arrayBuffer());
    const corrupt=frame.slice();corrupt[12]=0;
    for(const body of [async()=>corrupt.buffer,async()=>frame.slice(0,-1).buffer,async()=>{throw TypeError('closed');}]) {
      const post=vi.fn().mockResolvedValue(binary({arrayBuffer:body}));
      intercept(post);
      await expect(fetchPreparedSheet(url,init)).rejects.toThrow('INVALID_RESPONSE');
      expect(post).toHaveBeenCalledTimes(1);
    }
  });
});
