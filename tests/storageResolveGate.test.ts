import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks=vi.hoisted(() => ({authenticate:vi.fn(),gate:vi.fn(),sign:vi.fn()}));
vi.mock('next/server',()=>({NextResponse:Response}));
vi.mock('@/lib/server-auth',()=>({authenticateRequest:mocks.authenticate,enforcePrivateMediaClient:mocks.gate}));
vi.mock('@/lib/private-media-server',()=>({resolveAuthorizedMediaRefs:mocks.sign}));
vi.mock('@/lib/rateLimit',()=>({checkRateLimit:()=>({allowed:true})}));

let handle:(request:Request)=>Promise<Response>;
beforeAll(async()=>{
  const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/app/api/storage/resolve/route.ts')).href;
  handle=(await import(/* @vite-ignore */ url)).POST;
});
beforeEach(()=>{ vi.resetAllMocks(); });
const read=()=>handle(new Request('https://test.invalid/api/storage/resolve',{
  method:'POST',body:JSON.stringify({refs:['btmedia://example']}),
}));

describe('Private PDF and media resolution',()=>{
  it('requires a new successful policy check with each authenticated request',async()=>{
    const user={authority:{userId:'owner'},supabase:{}};
    const auth={...user,mediaGate:{allowed:true,status:200}};
    mocks.authenticate.mockResolvedValueOnce(auth)
      .mockResolvedValueOnce({...user,mediaGate:{allowed:false,status:426,reason:'upgrade'}})
      .mockResolvedValueOnce(null);
    mocks.sign.mockResolvedValue([]);
    expect((await read()).status).toBe(200);
    expect(mocks.authenticate).toHaveBeenCalledWith(expect.anything(),undefined,{
      checkMediaClient:true,reportUnavailable:true,combineMediaChecks:true,readMediaRefs:expect.any(Function),
    });
    expect(mocks.sign).toHaveBeenCalledWith(auth,['btmedia://example'],600);
    expect((await read()).status).toBe(426);
    expect((await read()).status).toBe(401);
    expect(mocks.authenticate).toHaveBeenCalledTimes(3);
    expect(mocks.sign).toHaveBeenCalledTimes(1);
    expect(mocks.gate).not.toHaveBeenCalled();
  });

  it('bounds and normalizes references once for the verified user and the resolver',async()=>{
    const auth={authority:{userId:'owner'},supabase:{},mediaGate:{allowed:true,status:200}};
    let loaded:string[] = [];
    mocks.authenticate.mockImplementationOnce(async (_req,_client,opts)=>{
      loaded=await opts.readMediaRefs('owner');
      return auth;
    });
    const refs = [' ref ','ref',...Array.from({length:105},(_,i)=>String(i))];
    mocks.sign.mockResolvedValue([]);
    const result=await handle(new Request('https://test.invalid/api/storage/resolve',{
      method:'POST',body:JSON.stringify({refs,planHint:'unused'}),
    }));
    expect(result.status).toBe(200);
    expect(loaded).toHaveLength(100);
    expect(loaded.slice(0,2)).toEqual(['ref','0']);
    expect(mocks.sign).toHaveBeenCalledWith(auth,loaded,600);
  });

  it('fails closed if the policy was unavailable during authentication',async()=>{
    mocks.authenticate.mockResolvedValue({authority:{userId:'owner'},supabase:{}});
    mocks.gate.mockResolvedValue({allowed:false,status:503});
    expect((await read()).status).toBe(503);
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('does not request token renewal during an outage and recovers on the next read',async()=>{
    mocks.authenticate.mockRejectedValueOnce(new Error('internal detail'))
      .mockResolvedValueOnce({authority:{userId:'owner'},mediaGate:{allowed:true,status:200}});
    const unavailable=await read();
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get('cache-control')).toBe('private, no-store');
    expect(await unavailable.text()).not.toContain('internal detail');
    expect(mocks.sign).not.toHaveBeenCalled();
    mocks.sign.mockResolvedValue([]);
    expect((await read()).status).toBe(200);
    expect(mocks.sign).toHaveBeenCalledTimes(1);
  });

  it('does not report an auth outage for an abandoned request',async()=>{
    const stop=new AbortController();
    mocks.authenticate.mockImplementationOnce(async()=>{
      stop.abort();
      throw Error('aborted');
    });
    const response=await handle(new Request('https://test.invalid/api/storage/resolve',{
      method:'POST',signal:stop.signal,body:JSON.stringify({refs:['ref']}),
    }));
    expect(response.status).toBe(499);
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('only predicts a lookup for a single valid plan identifier',async()=>{
    const auth={authority:{userId:'owner'},supabase:{},mediaGate:{allowed:true,status:200}};
    mocks.authenticate.mockResolvedValue(auth);
    mocks.sign.mockResolvedValue([]);
    const run=(refs:string[],planHint:string)=>handle(new Request('https://test.invalid/api/storage/resolve',{
      method:'POST',body:JSON.stringify({refs,planHint}),
    }));
    await run(['ref'],'PLAN-abc');
    expect(mocks.sign).toHaveBeenLastCalledWith(auth,['ref'],600,{id:'PLAN-abc'});
    await run(['ref','photo'],'PLAN-abc');
    expect(mocks.sign).toHaveBeenLastCalledWith(auth,['ref','photo'],600);
    await run(['ref'],'a,b');
    expect(mocks.sign).toHaveBeenLastCalledWith(auth,['ref'],600);
    mocks.authenticate.mockResolvedValue(null);
    expect((await run(['ref'],'PLAN-abc')).status).toBe(401);
    expect(mocks.sign).toHaveBeenCalledTimes(3);
  });
  it('does not request an abandoned PDF after authentication',async()=>{
    const stop=new AbortController();
    mocks.authenticate.mockImplementationOnce(async()=>{
      stop.abort();
      return {authority:{userId:'owner'},mediaGate:{allowed:true,status:200}};
    });
    const res=await handle(new Request('https://test.invalid/api/storage/resolve',{
      signal:stop.signal,method:'POST',body:JSON.stringify({refs:['ref'],planHint:'PLAN-abc'}),
    }));
    expect(res.status).toBe(499);
    expect(mocks.sign).not.toHaveBeenCalled();
  });
});
