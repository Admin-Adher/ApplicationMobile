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
