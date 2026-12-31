import {describe,it,expect,vi} from 'vitest';
import {beginJointTransfer,readJointTransfer} from '../vercel-app/lib/joint-transfer';

const file={assetId:'asset',sheet:'synthetic',url:'https://test.invalid/fixture'};
const headers={'Cache-Control':'private, no-store'};
const full={data:{...file,prepared:{label:'Étage'}},timing:'ok'};

describe('Parallel R2 and model reads',()=>{
  it('delivers only the signed PDF grant before the full model',async()=>{
    let release!:()=>void;
    const pending=new Promise<void>(resolve=>{release=resolve;});
    const result=await beginJointTransfer(async ready=>{
      ready(file,'auth;dur=7');
      await pending;
      return full;
    },headers);
    if(!(result instanceof Response))throw Error('Missing stream');
    expect(result.headers.get('cache-control')).toBe('private, no-store');
    expect(result.headers.get('server-timing')).toBe('auth;dur=7, joint;dur=0');
    expect(JSON.stringify([...result.headers])).not.toContain(file.url);
    const start=vi.fn(async()=>{});
    const paint=vi.fn();
    const read=readJointTransfer(result,start).then(paint);
    await vi.waitFor(()=>expect(start).toHaveBeenCalledExactlyOnceWith(file));
    expect(paint).not.toHaveBeenCalled();
    release();
    await read;
    expect(paint).toHaveBeenCalledExactlyOnceWith(full.data);
  });
  it('retains the original response and denial paths when there is no announcement',async()=>{
    expect(await beginJointTransfer(async()=>full,headers)).toEqual(full);
    expect(await beginJointTransfer(async()=>undefined,headers)).toBeUndefined();
    await expect(beginJointTransfer(async()=>{throw Error('FORBIDDEN');},headers)).rejects.toThrow('FORBIDDEN');
  });
  it('accepts a prefix and multibyte model split across arbitrary packets',async()=>{
    const bytes=new TextEncoder().encode(JSON.stringify(file)+'\n'+JSON.stringify(full.data));
    const response=new Response(new ReadableStream({start(c){
      for(const b of bytes)c.enqueue(Uint8Array.of(b));
      c.close();
    }}));
    const ready=vi.fn(async()=>{});
    expect(await readJointTransfer(response,ready)).toEqual(full.data);
    expect(ready).toHaveBeenCalledExactlyOnceWith(file);
  });
  it.each([{url:'changed'},{sheet:'changed'},{assetId:'changed'}])('rejects a different final grant %j',async change=>{
    const response=new Response(JSON.stringify(file)+'\n'+JSON.stringify({...file,...change}));
    await expect(readJointTransfer(response,async()=>{})).rejects.toThrow('FORBIDDEN');
  });
  it('stops on an invalid prefix, a truncated response or a cancellation',async()=>{
    const start=vi.fn(async()=>{});
    for(const bad of ['x'.repeat(8193),'{}\n{}',JSON.stringify(file)]){
      await expect(readJointTransfer(new Response(bad),start)).rejects.toThrow();
    }
    await expect(readJointTransfer(new Response(JSON.stringify(file)+'\n{}'),start,AbortSignal.abort())).rejects.toThrow();
    expect(start).not.toHaveBeenCalled();
    await expect(readJointTransfer(new Response(JSON.stringify(file)+'\n{'),start)).rejects.toThrow();
  });
});
