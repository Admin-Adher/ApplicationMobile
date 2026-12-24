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
    expect(mocks.authenticate).toHaveBeenCalledWith(expect.anything(),undefined,{checkMediaClient:true});
    expect(mocks.sign).toHaveBeenCalledWith(auth,['btmedia://example'],600);
    expect((await read()).status).toBe(426);
    expect((await read()).status).toBe(401);
    expect(mocks.authenticate).toHaveBeenCalledTimes(3);
    expect(mocks.sign).toHaveBeenCalledTimes(1);
    expect(mocks.gate).not.toHaveBeenCalled();
  });

  it('fails closed if the policy was unavailable during authentication',async()=>{
    mocks.authenticate.mockResolvedValue({authority:{userId:'owner'},supabase:{}});
    mocks.gate.mockResolvedValue({allowed:false,status:503});
    expect((await read()).status).toBe(503);
    expect(mocks.sign).not.toHaveBeenCalled();
  });
});
