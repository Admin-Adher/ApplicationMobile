import {createHash} from 'node:crypto';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {readEuManifest} from '../vercel-app/lib/eu-replica';

const env:NodeJS.ProcessEnv={
  NODE_ENV:'test',VERCEL_ENV:'preview',VERCEL_GIT_COMMIT_REF:'perf/mobile-drawing-refresh-pressure',
  BT_EU_MODE:'preview',BT_EU_ACCOUNT:'a'.repeat(32),BT_EU_PLANS:'drawings',BT_EU_MEDIA:'media',
  BT_EU_ACCESS_KEY_ID:'c'.repeat(32),BT_EU_SECRET_ACCESS_KEY:'d'.repeat(64),
};
const live='b'.repeat(64);
const body='[2, "'+live+'", {"id": "résumé", "store": "kv", "version": 2}]';
const proofFor=(data:string|Uint8Array)=>({live,digest:createHash('sha256').update(data).digest('hex')});
const proof=proofFor(body);
const signal=new AbortController().signal;
const read=()=>readEuManifest(proof,signal,env);
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});

describe('private EU manifest bound to fresh source proof',()=>{
  it('authenticates the exact PostgreSQL bytes across a UTF-8 chunk boundary, with no public URL',async()=>{
    const bytes=new TextEncoder().encode(body);
    const split=bytes.indexOf(195)+1;
    const fetcher=vi.fn(async(request:Request,init:RequestInit)=>{
      expect(request.url).toBe('https://'+env.BT_EU_ACCOUNT+'.eu.r2.cloudflarestorage.com/drawings/private/pr197/bindings-v2/'+live+'/'+proof.digest+'.json');
      expect(request.method).toBe('GET');
      expect(request.headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 /);
      expect(init).toMatchObject({redirect:'error',cache:'no-store',credentials:'omit'});
      return new Response(new ReadableStream({start(c){
        c.enqueue(bytes.slice(0,split));c.enqueue(bytes.slice(split));c.close();
      }}),{headers:{'content-length':String(bytes.length)}});
    });
    vi.stubGlobal('fetch',fetcher);
    expect(await read()).toEqual({id:'résumé',store:'kv',version:2});
    expect(await read()).toEqual({id:'résumé',store:'kv',version:2});
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('rejects invalid proof, scope or credentials before the request',async()=>{
    const send=vi.fn();vi.stubGlobal('fetch',send);
    for(const delta of [{VERCEL_ENV:'production',BT_EU_MODE:'active'},{VERCEL_GIT_COMMIT_REF:'main'},
      {BT_EU_MODE:'off'},{BT_EU_MODE:'bogus'},{BT_EU_SECRET_ACCESS_KEY:'invalid'},
      {BT_EU_ACCESS_KEY_ID:''},{R2_ACCOUNT_ID:env.BT_EU_ACCOUNT},{BT_EU_PLANS:'media'}]){
      expect(await readEuManifest(proof,signal,{...env,...delta})).toBeUndefined();
    }
    for(const key of ['live','digest'])for(const value of [live.toUpperCase(),live.slice(1),'../x',live+'?',null,[live]]){
      expect(await readEuManifest({...proof,[key]:value},signal,env)).toBeUndefined();
    }
    expect(await readEuManifest(proof,AbortSignal.abort(),env)).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });
  it('refuses injected bytes and stale or otherwise invalid envelopes',async()=>{
    for(const bad of [body+' ',body.replace('résumé','another'),body.replace(live,'f'.repeat(64))]){
      vi.stubGlobal('fetch',async()=>new Response(bad));
      expect(await read()).toBeUndefined();
    }
    for(const bad of [body.replace(live,'f'.repeat(64)),body.replace('[2','[1'),body.replace('kv','r2'),
      body.replace('version": 2','version": 3'),body.replace('}]','}, {}]'),'{}','[','null']){
      vi.stubGlobal('fetch',async()=>new Response(bad));
      expect(await readEuManifest(proofFor(bad),signal,env)).toBeUndefined();
    }
    const invalid=new TextEncoder().encode(body);
    invalid[invalid.indexOf(195)]=255;
    vi.stubGlobal('fetch',async()=>new Response(invalid));
    expect(await readEuManifest(proofFor(invalid),signal,env)).toBeUndefined();
  });
  it('fails closed on transport, redirects, truncation and stale statuses',async()=>{
    for(const response of [new Response(body,{status:302}),new Response(body,{status:403}),
      new Response(body,{status:404}),new Response(body,{status:503}),new Response(body,{status:206}),
      Object.defineProperty(new Response(body),'redirected',{value:true}),
      new Response(body,{headers:{'content-encoding':'gzip'}}),new Response(body,{headers:{'content-range':'bytes 0-122/230'}}),
      new Response(body,{headers:{'content-length':'2049'}}),new Response(body,{headers:{'content-length':'19'}})]){
      const send=vi.fn(async()=>response);vi.stubGlobal('fetch',send);
      expect(await read()).toBeUndefined();
      expect(send).toHaveBeenCalledOnce();
    }
    vi.stubGlobal('fetch',async()=>{throw Error('offline');});
    expect(await read()).toBeUndefined();
  });
  it('caps undeclared bytes while reading, not after buffering',async()=>{
    const cancel=vi.fn();
    vi.stubGlobal('fetch',async()=>new Response(new ReadableStream({
      start(c){c.enqueue(new Uint8Array(2048));c.enqueue(new Uint8Array(1));},cancel,
    })));
    expect(await read()).toBeUndefined();
    expect(cancel).toHaveBeenCalledOnce();
    for(const n of [2048,2049]){
      const raw=body.padEnd(n-2); // two extra UTF-8 bytes
      vi.stubGlobal('fetch',async()=>new Response(raw));
      expect(!!(await readEuManifest(proofFor(raw),signal,env))).toBe(n===2048);
    }
  });
  it('cancels a stalled stream immediately when the caller disconnects',async()=>{
    const controller=new AbortController(),cancel=vi.fn();
    let started!:()=>void;
    const ready=new Promise<void>(resolve=>{started=resolve;});
    vi.stubGlobal('fetch',async()=>new Response(new ReadableStream({pull:started,cancel})));
    const task=readEuManifest(proof,controller.signal,env);
    await ready;controller.abort();
    expect(await task).toBeUndefined();
    expect(cancel).toHaveBeenCalledOnce();
  });
  it('bounds an uncooperative transport at two seconds',async()=>{
    vi.useFakeTimers();
    let start!:()=>void;
    const entered=new Promise<void>(resolve=>{start=resolve;});
    vi.stubGlobal('fetch',()=>{start();return new Promise(()=>{});});
    const task=read();
    await entered;
    await vi.advanceTimersByTimeAsync(2000);
    expect(await task).toBeUndefined();
  });
});
