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

// Hold both native callbacks explicitly. Independently ordered completion
// catches a fail-fast join releasing native storage under the other reader.
async function pendingSlices(mode='bytes') {
  const data=sheet(3), wire=new Uint8Array(await planFrame(request,data,{})!.arrayBuffer());
  const n=wire.length-15, closed:number[]=[], started:string[]=[];
  if(mode==='invalid')wire[wire.indexOf(0xc3)]=0xff;
  let metadata!:(abort?:boolean)=>void, image!:(abort?:boolean)=>void;
  class Slice {
    constructor(readonly raw:Uint8Array,readonly type=''){}
    get size() {return this.raw.length;}
    slice(start:number,end:number,type?:string){return new Slice(this.raw.subarray(start,end),type);}
    close(){closed.push(this.size);}
  }
  class Reader {
    result:ArrayBuffer|string|null=null;
    onload?:()=>void;
    onabort?:()=>void;
    complete(value:ArrayBuffer|string,abort=false){
      if(abort)return this.onabort?.();
      this.result=value;
      this.onload?.();
    }
    readAsArrayBuffer(part:Slice){
      if(part.size===12)return this.complete(part.raw.slice().buffer);
      if(part.size===wire.length){
        started.push('fallback');
        if(mode==='unsupported')throw Object.assign(Error(),{name:'NotSupportedError'});
        return this.complete(part.raw.slice().buffer);
      }
      started.push('bytes');
      metadata=abort=>this.complete(part.raw.slice().buffer,abort);
    }
    readAsText(part:Slice){
      started.push('text');
      metadata=abort=>this.complete(Buffer.from(part.raw).toString('utf8'),abort);
    }
    readAsDataURL(part:Slice){
      started.push('jpeg');
      if(mode==='unsupported')throw Object.assign(Error(),{name:'NotSupportedError'});
      image=abort=>this.complete('data:'+part.type+';base64,'+Buffer.from(part.raw).toString('base64'),abort);
    }
  }
  vi.stubGlobal('navigator',{product:'ReactNative'});
  vi.stubGlobal('FileReader',Reader);
  if(mode==='text')vi.stubGlobal('TextDecoder',undefined);
  if(mode==='invalid')vi.stubGlobal('TextDecoder',class {
    decode(bytes:Uint8Array){return Buffer.from(bytes).toString('utf8');}
  });
  const blob=vi.fn().mockResolvedValue(new Slice(wire)), post=vi.fn().mockResolvedValue(binary({blob}));
  intercept(post);
  let settled=false;
  const result=fetchPreparedSheet(url,init).finally(()=>{settled=true;});
  // Attach before releasing either callback, including on early rejection.
  void result.catch(()=>{});
  async function pending(){
    await new Promise(resolve=>setTimeout(resolve,0));
    expect(started).toEqual([mode==='text'?'text':'bytes','jpeg']);
    expect(closed).toEqual([12]);
    expect(settled).toBe(false);
  }
  function released(){
    expect(closed).toEqual([12,n,3,wire.length]);
    expect(blob).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
  }
  await pending();
  return {data,result,pending,released,started,metadata,image};
}

describe('parallel native plan slices',()=>{
  it.each(['bytes','text'])('starts the JPEG alongside %s and accepts either completion order',async mode=>{
    const x=await pendingSlices(mode);
    const [first,second]=mode==='text'?[x.image,x.metadata]:[x.metadata,x.image];
    first();
    await x.pending();
    second();
    expect(await x.result).toEqual(x.data);
    x.released();
  });
  it.each(['bytes','text','jpeg','invalid'])('waits for the sibling when %s fails',async mode=>{
    const x=await pendingSlices(mode);
    const [first,second]=mode==='jpeg'?[x.image,x.metadata]:[x.metadata,x.image];
    first(mode!=='invalid');
    await x.pending();
    second();
    await expect(x.result).rejects.toThrow('INVALID_RESPONSE');
    expect(x.started).toEqual([mode==='text'?'text':'bytes','jpeg']);
    x.released();
  });
  it.each([true,false])('does not replay a failed native response with bodyUsed=%s',async bodyUsed=>{
    vi.stubGlobal('navigator',{product:'ReactNative'});
    vi.stubGlobal('FileReader',class {readAsArrayBuffer(){} readAsDataURL(){}});
    const unsupported=async()=>{throw Object.assign(Error(),{name:'NotSupportedError'});};
    const arrayBuffer=vi.fn(unsupported), blob=vi.fn(unsupported);
    const post=vi.fn().mockResolvedValue(binary({bodyUsed,blob,arrayBuffer}));
    intercept(post);
    await expect(fetchPreparedSheet(url,init)).rejects.toThrow('INVALID_RESPONSE');
    expect(blob).toHaveBeenCalledTimes(1);
    expect(arrayBuffer).toHaveBeenCalledTimes(bodyUsed?0:1);
    expect(post).toHaveBeenCalledTimes(1);
  });
  it.each([true,false])('keeps unsupported readers local with metadata aborted=%s',async abort=>{
    const x=await pendingSlices('unsupported');
    x.metadata(abort);
    await expect(x.result).rejects.toThrow('INVALID_RESPONSE');
    expect(x.started).toEqual(abort?['bytes','jpeg']:['bytes','jpeg','fallback']);
    x.released();
  });
});
