import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

// Keep the Supabase SDK in the test. Only replace its network transport.
vi.mock('../vercel-app/lib/copilot-model',()=>({modelConfigured:()=>false}));
vi.mock('../vercel-app/lib/private-media-server',()=>({signAuthorizedObject:vi.fn()}));
vi.mock('../vercel-app/lib/rateLimit',()=>({checkRateLimit:()=>({allowed:true})}));
const transport = vi.fn<typeof fetch>();
const url = (file:string) => pathToFileURL(resolve(import.meta.dirname,'../vercel-app/lib/'+file+'.ts')).href;
const input = {projectId:'s',planId:'p',lang:'fr',task:'plan'};
const control = () => {
  const controller = new AbortController();
  const request = new Request('https://reader.invalid/api/copilot/file', {
    headers:{Authorization:'Bearer session'},signal:controller.signal,
  });
  return {request,controller};
};
let open: (req:Request, params:typeof input, page:number)=>Promise<unknown>;
let serviceClient: (signal:AbortSignal)=>{rpc:(name:string)=>{abortSignal:(s:AbortSignal)=>Promise<unknown>}};

beforeAll(async()=>{
  vi.stubGlobal('fetch',transport);
  ({openPlanBundle:open}=await import(/* @vite-ignore */ url('copilot-opening')));
  ({createServiceClient:serviceClient}=await import(/* @vite-ignore */ url('server-auth')));
});
beforeEach(()=>{
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://server.invalid');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','server-test');
  vi.stubGlobal('fetch',transport);
});
afterEach(()=>{
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  transport.mockReset();
});

it('does not start Auth for an abandoned plan', async()=>{
  const {request,controller}=control();
  controller.abort();
  await expect(open(request,input,1)).rejects.toThrow('NETWORK');
  expect(transport).not.toHaveBeenCalled();
});

it('cancels the live Auth fetch and ignores a late user before either RPC', async()=>{
  const {request,controller}=control();
  let release!:()=>void;
  transport.mockImplementationOnce(()=>new Promise<Response>(resolve=>{
    release=()=>resolve(Response.json({id:'u'}));
  }));
  const result=open(request,input,1);
  await vi.waitFor(()=>expect(transport).toHaveBeenCalledTimes(1));
  const [resource,init]=transport.mock.calls[0];
  const address=resource instanceof Request ? resource.url : String(resource);
  expect(new URL(address).pathname).toBe('/auth/v1/user');
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer session');
  expect(init?.signal?.aborted).toBe(false);
  controller.abort();
  release();
  await expect(result).rejects.toThrow('NETWORK');
  expect(init?.signal?.aborted).toBe(true);
  expect(transport).toHaveBeenCalledTimes(1);
});

it('leaves the RPC signal under SDK control', async()=>{
  const auth=new AbortController(),rpc=new AbortController();
  transport.mockResolvedValueOnce(Response.json({}));
  await serviceClient(auth.signal).rpc('server_plan_read_v2').abortSignal(rpc.signal);
  const signal=transport.mock.calls[0][1]?.signal;
  auth.abort();
  expect(signal?.aborted).toBe(false);
  rpc.abort();
  expect(signal?.aborted).toBe(true);
});
