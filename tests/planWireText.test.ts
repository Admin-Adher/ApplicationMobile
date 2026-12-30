import { afterEach, describe, expect, it, vi } from 'vitest';
import { planFrame } from '../vercel-app/lib/plan-wire-server';
import { decodePlanResponse, planMediaType } from '../lib/copilot/plan-wire';

const request=new Request('https://reader.invalid',{headers:{Accept:planMediaType}});
async function sample(mode='normal') {
  const title='Étage 漢 %2F 🗺️ '+'A'.repeat(200_000)+(mode==='literal'?'�':'');
  const data={assetId:'sheet',title,url:'https://test.invalid/a%20b?sig=%2B%2F',prepared:{
    assetId:'sheet',page:1,version:1,part:{images:['data:image/jpeg;base64,/9j/'],pages:[],analysis:{features:[]}}
  }};
  const wire=new Uint8Array(await planFrame(request,data,{})!.arrayBuffer());
  const n=wire.length-15;
  if(mode==='invalid')wire[wire.indexOf(0xc3)]=0xff;
  const buffers:number[]=[], texts:number[]=[], closed:number[]=[];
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
    onerror?:()=>void;
    readAsArrayBuffer(blob:Slice){
      buffers.push(blob.size);
      this.result=blob.raw.slice().buffer;
      this.onload?.();
    }
    readAsText(blob:Slice,encoding:string) {
      texts.push(blob.size);
      if(encoding!=='utf-8')throw Error('encoding');
      if(mode==='unsupported')throw Object.assign(Error(),{name:'NotSupportedError'});
      if(mode==='abort')return this.onabort?.();
      if(mode==='error')return this.onerror?.();
      this.result=Buffer.from(blob.raw).toString('utf8');
      if(mode==='truncated')this.result=this.result.replace('Étage','tage');
      this.onload?.();
    }
    readAsDataURL(blob:Slice){
      this.result='data:'+blob.type+';base64,'+Buffer.from(blob.raw).toString('base64');
      this.onload?.();
    }
  }
  vi.stubGlobal('navigator',{product:'ReactNative'});
  vi.stubGlobal('FileReader',Reader);
  if(mode==='legacy')vi.stubGlobal('TextDecoder',class { constructor(){throw TypeError('unsupported');} });
  else if(mode!=='native')vi.stubGlobal('TextDecoder',undefined);
  const blob=vi.fn().mockResolvedValue(new Slice(wire));
  const response={ok:true,headers:new Headers({'content-type':planMediaType}),blob} as unknown as Response;
  return {response,data,n,buffers,texts,closed,blob};
}

afterEach(()=>{ vi.unstubAllGlobals(); });
describe('native plan metadata',()=>{
  it('only reads the twelve header bytes as an array, preserving Unicode and signed URLs',async()=>{
    const x=await sample();
    expect(await decodePlanResponse(x.response)).toEqual(x.data);
    expect(x.buffers).toEqual([12]);
    expect(x.texts).toEqual([x.n]);
    expect(x.closed).toEqual([12,x.n,3,x.n+15]);
  });
  it('leaves a working native TextDecoder on its existing byte path',async()=>{
    const x=await sample('native');
    expect(await decodePlanResponse(x.response)).toEqual(x.data);
    expect(x.buffers).toEqual([12,x.n]);
    expect(x.texts).toEqual([]);
  });
  it('uses the native text reader if the decoder rejects constructor options',async()=>{
    const x=await sample('legacy');
    expect(await decodePlanResponse(x.response)).toEqual(x.data);
    expect(x.buffers).toEqual([12]);
    expect(x.texts).toEqual([x.n]);
  });
  it.each(['unsupported','literal','truncated'])('uses only the original bytes with a %s reader',async mode=>{
    const x=await sample(mode);
    expect(await decodePlanResponse(x.response)).toEqual(x.data);
    expect(x.buffers).toEqual([12,x.n]);
    expect(x.blob).toHaveBeenCalledTimes(1);
    expect(x.closed).toEqual([12,x.n,3,x.n+15]);
  });
  it.each(['abort','error','invalid'])('closes all slices on %s without retrying the request',async mode=>{
    const x=await sample(mode);
    await expect(decodePlanResponse(x.response)).rejects.toThrow();
    expect(x.buffers).toEqual(mode==='invalid'?[12,x.n]:[12]);
    expect(x.blob).toHaveBeenCalledTimes(1);
    expect(x.closed).toEqual([12,x.n,3,x.n+15]);
  });
});
