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
  it('does not read the control plane with an invalid session',async()=>{
    const { authenticateRequest }=await import(/* @vite-ignore */ url);
    const client={auth:{getUser:async()=>({data:{user:null}})},rpc:vi.fn()};
    expect(await authenticateRequest(request,client,{checkMediaClient:true})).toBeNull();
    expect(client.rpc).not.toHaveBeenCalled();
  });
});
