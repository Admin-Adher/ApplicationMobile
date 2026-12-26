import { afterEach, describe, expect, it, vi } from 'vitest';
import { planFrame } from '../vercel-app/lib/plan-wire-server';
import { decodePlanResponse, maxPlanJPEG, planMediaType } from '../lib/copilot/plan-wire';

const request=new Request('https://reader.invalid',{headers:{Accept:planMediaType}});
async function fixture(size=8000) {
  const pixels=Buffer.alloc(size);
  for(let i=0;i<size;i++)pixels[i]=i%256;
  pixels.set([255,216,255]);
  const data={assetId:'sheet',title:'Étage 漢 %2F 🗺️',prepared:{assetId:'sheet',page:1,version:1,
    part:{images:['data:image/jpeg;base64,'+pixels.toString('base64')],pages:[],analysis:{features:[]}}}};
  const wire=new Uint8Array(await planFrame(request,data,{})!.arrayBuffer());
  return {data,wire};
}

function native(wire:Uint8Array,mode='ok') {
  const bytes:number[]=[], encodes:number[]=[], closed:number[]=[];
  class NativeBlob {
    constructor(readonly raw:Uint8Array,readonly type=''){}
    get size() {return this.raw.length;}
    slice(start:number,end:number,type?:string) {return new NativeBlob(this.raw.subarray(start,end),type);}
    close() {closed.push(this.size);}
  }
  class Reader {
    result:ArrayBuffer|string|null=null;
    onload?:()=>void;
    onabort?:()=>void;
    onerror?:()=>void;
    readAsArrayBuffer(blob:NativeBlob) {
      bytes.push(blob.size);
      this.result=blob.raw.slice().buffer;
      this.onload?.();
    }
    readAsDataURL(blob:NativeBlob) {
      encodes.push(blob.size);
      if(mode==='unsupported')throw Object.assign(Error(),{name:'NotSupportedError'});
      if(mode==='abort')return this.onabort?.();
      if(mode==='error')return this.onerror?.();
      const type=mode==='old-mime'?'application/octet-stream':blob.type;
      this.result='data:'+type+';base64,'+Buffer.from(blob.raw).toString('base64');
      if(mode==='short')this.result=this.result.slice(0,-4);
      if(mode==='padding')this.result=this.result.slice(0,-1)+'A';
      this.onload?.();
    }
  }
  vi.stubGlobal('navigator',{product:'ReactNative'});
  vi.stubGlobal('FileReader',Reader);
  const blob=vi.fn().mockResolvedValue(new NativeBlob(wire));
  const arrayBuffer=vi.fn().mockResolvedValue(wire.buffer);
  const response={ok:true,headers:new Headers({'content-type':planMediaType}),blob,arrayBuffer} as unknown as Response;
  return {response,bytes,encodes,closed,blob,arrayBuffer};
}
afterEach(()=>{ vi.unstubAllGlobals(); });

describe('native JPEG blob decoding',()=>{
  it.each([3,4,5,6145,maxPlanJPEG])('decodes %i JPEG bytes without a JS image buffer',async size=>{
    const {wire,data}=await fixture(size), probe=native(wire);
    const n=wire.length-size-12;
    vi.stubGlobal('TextDecoder',undefined);
    vi.stubGlobal('btoa',undefined);
    expect(await decodePlanResponse(probe.response)).toEqual(data);
    expect(probe.bytes).toEqual([12,n]);
    expect(probe.encodes).toEqual([size]);
    expect(probe.closed).toEqual([12,n,size,wire.length]);
    expect(probe.blob).toHaveBeenCalledTimes(1);
    expect(probe.arrayBuffer).toHaveBeenCalledTimes(0);
  });
  it.each(['old-mime','unsupported'])('uses the original blob if native encoding is %s',async mode=>{
    const {wire,data}=await fixture(), probe=native(wire,mode);
    const n=wire.length-8012;
    expect(await decodePlanResponse(probe.response)).toEqual(data);
    expect(probe.bytes).toEqual([12,n,wire.length]);
    expect(probe.closed).toEqual([12,n,8000,wire.length]);
    expect(probe.blob).toHaveBeenCalledTimes(1);
    expect(probe.arrayBuffer).toHaveBeenCalledTimes(0);
  });
  it.each(['abort','error','short','padding'])('releases all slices without retry on %s',async mode=>{
    const {wire}=await fixture(), probe=native(wire,mode);
    await expect(decodePlanResponse(probe.response)).rejects.toThrow();
    expect(probe.bytes).toEqual([12,wire.length-8012]);
    expect(probe.closed).toEqual([12,wire.length-8012,8000,wire.length]);
    expect(probe.blob).toHaveBeenCalledTimes(1);
    expect(probe.arrayBuffer).toHaveBeenCalledTimes(0);
  });
  it.each(['header','size','metadata','jpeg'])('refuses corrupt %s and frees native storage',async mode=>{
    const {wire}=await fixture(), n=wire.length-8012;
    if(mode==='header')wire[0]=0;
    if(mode==='size')wire[11]=0;
    if(mode==='metadata')wire[12]=0;
    if(mode==='jpeg')wire[12+n]=0;
    const probe=native(wire);
    await expect(decodePlanResponse(probe.response)).rejects.toThrow();
    const slices=mode==='jpeg'?[12,n,8000]:mode==='metadata'?[12,n]:[12];
    expect(probe.closed).toEqual([...slices,wire.length]);
    expect(probe.blob).toHaveBeenCalledTimes(1);
    expect(probe.arrayBuffer).toHaveBeenCalledTimes(0);
  });
  it.each(['unused','consumed','interrupted'])('handles a failing blob API on %s response',async mode=>{
    const {wire,data}=await fixture(), probe=native(wire);
    Object.defineProperty(probe.response,'bodyUsed',{value:mode==='consumed'});
    probe.blob.mockImplementation(async()=>{
      if(mode==='interrupted')throw TypeError('closed');
      throw Object.assign(Error(),{name:'NotSupportedError'});
    });
    if(mode==='unused')expect(await decodePlanResponse(probe.response)).toEqual(data);
    else await expect(decodePlanResponse(probe.response)).rejects.toThrow();
    expect(probe.blob).toHaveBeenCalledTimes(1);
    expect(probe.arrayBuffer).toHaveBeenCalledTimes(mode==='unused'?1:0);
  });
  it.each(['web','no-reader'])('keeps the original arrayBuffer path for %s',async mode=>{
    const {wire,data}=await fixture(), probe=native(wire);
    if(mode==='web')vi.stubGlobal('navigator',{product:'Gecko'});
    else vi.stubGlobal('FileReader',undefined);
    expect(await decodePlanResponse(probe.response)).toEqual(data);
    expect(probe.blob).toHaveBeenCalledTimes(0);
    expect(probe.arrayBuffer).toHaveBeenCalledTimes(1);
  });
});
