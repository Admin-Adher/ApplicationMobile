import { describe, it, expect, vi } from 'vitest';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

vi.mock('@supabase/supabase-js',()=>({createClient:vi.fn()}));

const url = pathToFileURL(resolve(import.meta.dirname, '../vercel-app/lib/server-auth.ts')).href;
const request = new Request('https://test.invalid/api/copilot/file',{headers:{
  Authorization:'Bearer dummy','x-buildtrack-client':'android','x-buildtrack-build':'1','x-buildtrack-media-protocol':'1',
}});

describe('Independent reader policy checks',()=>{
  it('starts both checks after session validation and preserves a rejected build',async()=>{
    const { authenticateRequest }=await import(/* @vite-ignore */ url);
    const calls:string[]=[];
    const client={
      auth:{getUser:async()=>{calls.push('session');return {data:{user:{id:'me'}}};}},
      rpc:async(name:string)=>{
        calls.push(name);
        if(name==='get_authorization_context_for_user'){
          await Promise.resolve();
          calls.push('membership received');
          return {data:{role:'admin',membership_status:'active'}};
        }
        return {data:{enabled:true,details:{minimum_android_build:2}}};
      },
    };
    const auth=await authenticateRequest(request,client,{checkMediaClient:true});
    expect(calls).toEqual(['session','get_authorization_context_for_user','server_get_private_media_storage_status','membership received']);
    expect(auth.mediaGate).toMatchObject({allowed:false,status:426});
  });
  it.each([undefined,0,408,429,500,504])('reports temporary Auth failure (%s) before reading policy',async status=>{
    const { authenticateRequest }=await import(/* @vite-ignore */ url);
    const client={auth:{getUser:async()=>({data:{user:null},error:{status}})},rpc:vi.fn()};
    await expect(authenticateRequest(request,client,{checkMediaClient:true,reportUnavailable:true}))
      .rejects.toThrow('Authentication service unavailable');
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it('distinguishes a genuine session rejection from a failed membership check',async()=>{
    const { authenticateRequest }=await import(/* @vite-ignore */ url);
    const options={checkMediaClient:true,reportUnavailable:true};
    const client={auth:{getUser:vi.fn()
      .mockResolvedValueOnce({data:{user:null},error:{status:401}})
      .mockResolvedValueOnce({data:{user:{id:'me'}}})},
      rpc:vi.fn(async(name:string)=>name==='get_authorization_context_for_user'
        ? {error:{message:'unavailable'}} : {data:{enabled:true}})};
    expect(await authenticateRequest(request,client,options)).toBeNull();
    expect(client.rpc).not.toHaveBeenCalled();
    await expect(authenticateRequest(request,client,options)).rejects.toThrow('Authorization service unavailable');
  });

  it('does not read the control plane with an invalid session',async()=>{
    const { authenticateRequest }=await import(/* @vite-ignore */ url);
    const client={auth:{getUser:async()=>({data:{user:null}})},rpc:vi.fn()};
    expect(await authenticateRequest(request,client,{checkMediaClient:true})).toBeNull();
    expect(client.rpc).not.toHaveBeenCalled();
  });
});

describe('Private storage policy in one read', () => {
  const options = {checkMediaClient:true, reportUnavailable:true, combineMediaChecks:true};
  const data = {
    authority: {user_id:'me', role:'chef_equipe', membership_status:'active'},
    control: {enabled:true, details:{minimum_android_build:2}},
  };
  const makeClient = () => ({
    auth: {getUser:vi.fn(async () => ({data:{user:{id:'me'}}}))},
    rpc: vi.fn(),
  });

  it('reads the requested registry batch with the two checks for the verified owner only', async () => {
    const { authenticateRequest }=await import(/* @vite-ignore */ url);
    const client = makeClient();
    const readMediaRefs = vi.fn(async () => ['ref']);
    client.auth.getUser.mockRejectedValueOnce(new Error('offline'));
    await expect(authenticateRequest(request,client,{...options,readMediaRefs})).rejects.toThrow('offline');
    expect(readMediaRefs).not.toHaveBeenCalled();
    expect(client.rpc).not.toHaveBeenCalled();
    client.rpc.mockResolvedValueOnce({data:{...data,control:{enabled:false},candidates:[]}})
      .mockResolvedValueOnce({data:{...data,candidates:[{}]}});
    const auth = await authenticateRequest(request,client,{...options,readMediaRefs});
    expect(readMediaRefs).toHaveBeenCalledWith('me');
    expect(client.rpc).toHaveBeenCalledTimes(1);
    expect(client.rpc).toHaveBeenCalledWith('server_read_media_batch',{p_user_id:'me',p_refs:['ref']});
    expect(auth.mediaBatch).toEqual({owner:'me',refs:['ref'],candidates:[]});
    const denied = await authenticateRequest(request,client,{...options,readMediaRefs});
    expect(denied.mediaBatch).toBeUndefined();
    expect(denied.mediaGate).toMatchObject({allowed:false,status:426});
  });
  it('requires an explicit overflow signal to retry the bounded registry read', async () => {
    const { authenticateRequest }=await import(/* @vite-ignore */ url);
    const client = makeClient();
    const opts = {...options,readMediaRefs:async () => ['ref']};
    const valid = {...data,control:{enabled:false}};
    client.rpc.mockResolvedValueOnce({data:{...valid,overflow:true}})
      .mockResolvedValueOnce({data:valid})
      .mockResolvedValueOnce({error:{code:'57014'}});
    const overflow = await authenticateRequest(request,client,opts);
    expect(overflow.mediaBatch).toBeUndefined();
    expect(overflow.mediaGate.allowed).toBe(true);
    await expect(authenticateRequest(request,client,opts)).rejects.toThrow('Media registry unavailable');
    await expect(authenticateRequest(request,client,opts)).rejects.toThrow('Authorization service unavailable');
    expect(client.rpc).toHaveBeenCalledTimes(3);
  });

  it('makes one fresh call per validated session and keeps the upgrade gate', async () => {
    const { authenticateRequest }=await import(/* @vite-ignore */ url);
    const client = makeClient();
    client.rpc.mockResolvedValueOnce({data})
      .mockResolvedValueOnce({data:{...data,control:{enabled:false}}});
    const first = await authenticateRequest(request,client,options);
    expect(first.authority).toMatchObject({userId:'me',role:'chef_equipe'});
    expect(first.mediaGate).toMatchObject({allowed:false,status:426});
    const second = await authenticateRequest(request,client,options);
    expect(second.mediaGate).toMatchObject({allowed:true,status:200});
    expect(client.auth.getUser).toHaveBeenCalledTimes(2);
    expect(client.rpc).toHaveBeenCalledTimes(2);
    expect(client.rpc).toHaveBeenCalledWith('server_read_media_access',{p_user_id:'me'});
  });
  it('rejects a missing membership or missing storage status', async () => {
    const { authenticateRequest }=await import(/* @vite-ignore */ url);
    const client = makeClient();
    client.rpc.mockResolvedValueOnce({data:{...data,authority:null}})
      .mockResolvedValueOnce({data:{authority:data.authority}});
    expect(await authenticateRequest(request,client,options)).toBeNull();
    expect((await authenticateRequest(request,client,options)).mediaGate)
      .toMatchObject({allowed:false,status:503});
    expect(client.rpc).toHaveBeenCalledTimes(2);
  });
  it.each([{error:{code:'57014'}}, {data:{}}, {data:{...data,authority:{user_id:'other'}}}])(
    'rejects malformed or unavailable reads without replay', async result => {
      const { authenticateRequest }=await import(/* @vite-ignore */ url);
      const client = makeClient();
      client.rpc.mockResolvedValueOnce(result);
      await expect(authenticateRequest(request,client,options))
        .rejects.toThrow('Authorization service unavailable');
      expect(client.rpc).toHaveBeenCalledTimes(1);
    });
  it('uses the original checks only when the RPC is missing during rollout', async () => {
    const { authenticateRequest }=await import(/* @vite-ignore */ url);
    const client = makeClient();
    client.rpc.mockResolvedValueOnce({error:{code:'PGRST202'}})
      .mockResolvedValueOnce({data:[data.authority]})
      .mockResolvedValueOnce({data:data.control});
    const result = await authenticateRequest(request,client,options);
    expect(result.mediaGate).toMatchObject({allowed:false,status:426});
    expect(client.rpc.mock.calls.map(([name])=>name)).toEqual([
      'server_read_media_access','get_authorization_context_for_user','server_get_private_media_storage_status',
    ]);
  });
});

describe('Preview with separate installed private media reads', () => {
  const preview=async(operation:()=>Promise<void>)=>{
    vi.stubEnv('VERCEL_ENV','preview');
    vi.stubEnv('BT_EU_MODE','preview');
    vi.stubEnv('BT_MEDIA_ACCESS_MODE','separate');
    try { await operation(); } finally { vi.unstubAllEnvs(); }
  };
  const make=()=>{
    const refs=vi.fn(async()=>['ref']);
    const membership={user_id:'me',role:'chef_equipe',membership_status:'active'};
    const client={auth:{getUser:vi.fn(async()=>({data:{user:{id:'me'}}}))},rpc:vi.fn()};
    const options={checkMediaClient:true,combineMediaChecks:true,readMediaRefs:refs,reportUnavailable:true};
    return {membership,client,options,refs};
  };
  it('charges each batch and checks membership and client policy anew before the scoped registry lookup',async()=>preview(async()=>{
    const { authenticateRequest }=await import(/* @vite-ignore */ url);
    const {membership,client,options,refs}=make();
    client.rpc.mockResolvedValueOnce({data:[membership]}).mockResolvedValueOnce({data:{enabled:true}})
      .mockResolvedValueOnce({data:[membership]}).mockResolvedValueOnce({data:{enabled:true,details:{minimum_android_build:2}}})
      .mockResolvedValueOnce({data:[membership]}).mockResolvedValueOnce({error:{code:'57014'}});
    const result=await authenticateRequest(request,client,options);
    expect(result.mediaGate.allowed).toBe(true);
    expect(result.mediaBatch).toBeUndefined();
    expect((await authenticateRequest(request,client,options)).mediaGate.status).toBe(426);
    expect((await authenticateRequest(request,client,options)).mediaGate.status).toBe(503);
    expect(refs).toHaveBeenCalledTimes(3);
    expect(client.auth.getUser).toHaveBeenCalledTimes(3);
    expect(client.rpc.mock.calls.map(([n])=>n)).toEqual(Array(3).fill([
      'get_authorization_context_for_user','server_get_private_media_storage_status']).flat());
  }));
  it('does not use missing, mismatched or ambiguous authority and never retries a timeout',async()=>preview(async()=>{
    const {authenticateRequest}=await import(/* @vite-ignore */ url);
    const {client,options,membership}=make();
    client.rpc.mockResolvedValueOnce({data:[]}).mockResolvedValueOnce({data:{enabled:true}});
    expect(await authenticateRequest(request,client,options)).toBeNull();
    for(const result of [{data:[{...membership,user_id:'other'}]},{data:[membership,membership]},{error:{code:'57014'}}]){
      client.rpc.mockResolvedValueOnce(result).mockResolvedValueOnce({data:{enabled:true}});
      await expect(authenticateRequest(request,client,options)).rejects.toThrow();
    }
    expect(client.rpc).toHaveBeenCalledTimes(8);
  }));
  it('keeps the normal RPC for iOS and for production',async()=>preview(async()=>{
    const {authenticateRequest}=await import(/* @vite-ignore */ url);
    const {client,options,membership}=make();
    client.rpc.mockResolvedValue({data:{authority:membership,control:{enabled:true},candidates:[]}});
    const headers=new Headers(request.headers);
    headers.set('x-buildtrack-client','ios');
    await authenticateRequest(new Request(request.url,{headers}),client,options);
    vi.stubEnv('VERCEL_ENV','production');
    await authenticateRequest(request,client,options);
    expect(client.rpc.mock.calls.map(([n])=>n)).toEqual(['server_read_media_batch','server_read_media_batch']);
  }));
});
