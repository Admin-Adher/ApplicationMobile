import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { beforeAll, beforeEach, afterEach, expect, it, vi } from 'vitest';

const stubs=vi.hoisted(()=>({rpc:vi.fn(),sign:vi.fn(),prepare:vi.fn(),get:vi.fn()}));
vi.mock('../vercel-app/lib/server-auth',()=>({createServiceClient:()=>({rpc:stubs.rpc})}));
vi.mock('../vercel-app/lib/r2',()=>({presignR2Read:stubs.sign}));
vi.mock('../vercel-app/lib/plan-prepare-engine',()=>({preparePage:stubs.prepare}));

let post:(request:Request)=>Promise<Response>;
beforeAll(async()=>{
  const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/app/api/cron/plan-prepare/route.ts')).href;
  ({POST:post}=await import(/* @vite-ignore */ url));
});
const ticket='00000000-0000-4000-8000-000000000001';
const call=(data:unknown={ticket})=>post(new Request('https://test.invalid/',{method:'POST',body:JSON.stringify(data)}));
const job={provider:'r2',lease:'internal',object_key:'sheet',size:5,etag:'old'};
beforeEach(()=>{
  vi.resetAllMocks();
  vi.stubGlobal('fetch',stubs.get);
  vi.spyOn(console,'warn').mockImplementation(()=>{});
  vi.spyOn(console,'info').mockImplementation(()=>{});
  stubs.sign.mockResolvedValue({url:'https://test.invalid/private'});
  stubs.rpc.mockResolvedValueOnce({data:job}).mockResolvedValue({data:true});
  stubs.get.mockResolvedValue(new Response('%PDF-',{headers:{etag:'"old"'}}));
  stubs.prepare.mockResolvedValue({images:['example']});
});
afterEach(()=>{vi.unstubAllGlobals(); vi.restoreAllMocks();});
it('does not accept URLs, extra keys, truncated or large tickets',async()=>{
  for (const body of [{ticket,url:'https://test.invalid'},{ticket:ticket.slice(1)},{ticket:'a'.repeat(500)}])
    expect((await call(body)).status).toBe(400);
  expect(stubs.rpc).not.toHaveBeenCalled();
});
it('does not render a replayed notification',async()=>{
  stubs.rpc.mockReset().mockResolvedValue({data:null});
  expect((await call()).status).toBe(403);
  expect(stubs.sign).not.toHaveBeenCalled();
});
it('only returns a receipt, writing a compressed base sheet to the leased row',async()=>{
  const res=await call();
  expect(res.status).toBe(204);
  expect(await res.text()).toBe('');
  expect(stubs.rpc.mock.calls[0]).toEqual(['server_claim_plan_preparation',{p_ticket:ticket}]);
  const [name,args]=stubs.rpc.mock.calls[1];
  expect(name).toBe('server_finish_plan_preparation');
  expect(args).toMatchObject({p_lease:'internal',p_etag:'old',p_error:null});
  expect(JSON.parse(gunzipSync(Buffer.from(args.p_payload,'base64')).toString())).toEqual({images:['example']});
});
it('fails closed if storage bytes changed in place',async()=>{
  stubs.get.mockResolvedValue(new Response('%PDF-',{headers:{etag:'new'}}));
  expect((await call()).status).toBe(503);
  expect(stubs.prepare).not.toHaveBeenCalled();
  expect(stubs.rpc.mock.calls[1][1]).toMatchObject({p_error:'identity',p_payload:null});
});
it('does not record errors containing signed URLs',async()=>{
  stubs.prepare.mockRejectedValue(Error('https://test.invalid/private'));
  expect((await call()).status).toBe(503);
  expect(stubs.rpc.mock.calls[1][1]).toMatchObject({p_error:'renderer',p_payload:null});
  expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('private');
});
