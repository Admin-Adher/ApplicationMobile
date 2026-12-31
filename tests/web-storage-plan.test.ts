import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterAll,afterEach,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
  client:vi.fn(),session:vi.fn(),rpc:vi.fn(),from:vi.fn(),visible:vi.fn(),rate:vi.fn(),sign:vi.fn(),
}));
vi.mock('next/server',()=>({NextResponse:Response}));
vi.mock('@supabase/supabase-js',()=>({createClient:mocks.client}));
vi.mock('@/lib/server-auth',()=>vi.importActual('../vercel-app/lib/server-auth'));
vi.mock('@/lib/private-media-server',()=>vi.importActual('../vercel-app/lib/private-media-server'));
vi.mock('@/lib/rateLimit',()=>({checkRateLimit:mocks.rate}));
vi.mock('@/lib/r2',()=>({presignR2Read:mocks.sign}));

const owner='reader', id='drawing', ref='btmedia://asset';
const authority={user_id:owner,organization_id:'org',role:'conducteur',membership_status:'active'};
const control={enabled:true,details:{minimum_media_protocol:1}};
const row={resource_type:'site_plans',resource_id:id,asset_id:'asset',organization_id:'org',
  provider:'r2',object_key:'private/document.pdf',status:'ready',legacy_url:'https://test.invalid/legacy.pdf'};
const batch={authority,control,candidates:[row]};
const allowed={data:[{id}]};
const input={refs:[ref],planHint:id};
const aggregate='server_read_media_batch',legacy='server_get_media_candidates';
const membership='get_authorization_context_for_user',gate='server_get_private_media_storage_status';
let post:(request:Request)=>Promise<Response>;
function read(body:unknown=input,signal?:AbortSignal,platform='web'){
  return post(new Request('https://test.invalid/api/storage/resolve',{method:'POST',signal,headers:{
    authorization:'Bearer example','x-buildtrack-client':platform,'x-buildtrack-media-protocol':'1',
  },body:JSON.stringify(body)}));
}
function calls(){return mocks.rpc.mock.calls.map(([name])=>name);}
beforeAll(async()=>{
  // CI installs the web SDK separately from the Expo SDK. Resolve its ESM
  // entry from the importing server module before loading the route.
  const web=createRequire(resolve(import.meta.dirname,'../vercel-app/lib/server-auth.ts'));
  const manifest=web.resolve('@supabase/supabase-js/package.json');
  vi.doMock(resolve(dirname(manifest),web(manifest).module),()=>({createClient:mocks.client}));
  vi.stubGlobal('fetch',()=>{throw Error('Unexpected network request');});
  const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/app/api/storage/resolve/route.ts')).href;
  post=(await import(/* @vite-ignore */ url)).POST;
});
afterAll(()=>{vi.unstubAllGlobals();});
beforeEach(()=>{
  vi.resetAllMocks();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://test.invalid');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY','anon');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','service');
  mocks.client.mockImplementation((_url,key,options)=>{
    if(key==='service')return {auth:{getUser:mocks.session},rpc:mocks.rpc};
    if(key==='anon' && options.global.headers.Authorization==='Bearer example')return {from:mocks.from};
    throw Error('Unexpected credentials');
  });
  mocks.from.mockReturnValue({select:(field:string)=>field==='id'?{in:mocks.visible}:undefined});
  mocks.visible.mockResolvedValue(allowed);
  mocks.session.mockResolvedValue({data:{user:{id:owner}}});
  mocks.rate.mockReturnValue({allowed:true});
  mocks.rpc.mockImplementation(async name=>{
    if(name===aggregate)return {data:batch};
    if(name===membership)return {data:[authority]};
    if(name===gate)return {data:control};
    if(name===legacy)return {data:[row]};
    throw Error('Unexpected RPC');
  });
  mocks.sign.mockResolvedValue({url:'https://test.invalid/signed'});
});
afterEach(()=>vi.unstubAllEnvs());

describe('Private web plan reads',()=>{
  it('starts the registry and bearer RLS together, signs only when both approve and never reuses a grant',async()=>{
    let done!:()=>void;
    mocks.visible.mockReturnValueOnce(new Promise(resolve=>{done=()=>resolve(allowed);}));
    const pending=read();
    await vi.waitFor(()=>expect(mocks.visible).toHaveBeenCalledWith('id',[id]));
    expect(mocks.session).toHaveBeenCalledWith('example');
    expect(mocks.from).toHaveBeenCalledWith('site_plans');
    expect(mocks.rpc).toHaveBeenCalledWith(aggregate,{p_user_id:owner,p_refs:[ref]});
    expect(mocks.sign).not.toHaveBeenCalled();
    done();
    const response=await pending;
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({assets:[
      {ref,assetId:row.asset_id,url:'https://test.invalid/signed',expiresAt:expect.any(Number)},
    ]});
    expect(mocks.sign).toHaveBeenCalledWith(row.object_key,600);
    expect(calls()).toEqual([aggregate]);
    expect(mocks.rate).toHaveBeenCalledTimes(1);
    mocks.visible.mockResolvedValueOnce({data:[]});
    expect(await (await read()).json()).toEqual({assets:[]});
    expect(mocks.sign).toHaveBeenCalledTimes(1);
    expect(calls()).toEqual([aggregate,aggregate]);
  });
  it('waits for the service even if visibility returns first, and preserves the legacy reference',async()=>{
    let done!:()=>void;
    mocks.rpc.mockReturnValueOnce(new Promise(resolve=>{done=()=>resolve({
      data:{...batch,candidates:[{...row,status:'legacy'}]},
    });}));
    const old=row.legacy_url+'?v=1';
    const pending=read({refs:[old,old],planHint:id});
    await vi.waitFor(()=>expect(mocks.visible).toHaveBeenCalledTimes(1));
    expect(mocks.sign).not.toHaveBeenCalled();
    done();
    expect((await (await pending).json()).assets[0].ref).toBe(old);
    expect(mocks.rpc).toHaveBeenCalledWith(aggregate,{p_user_id:owner,p_refs:[old]});
  });
  it.each([
    {response:{error:{code:'57014'}},status:503},
    {response:{data:null},status:503},
    {response:{data:{...batch,control:null}},status:503},
    {response:{data:{...batch,authority:null}},status:401},
    {response:{data:{...batch,authority:{...authority,user_id:'other'}}},status:503},
    {response:{data:{...batch,authority:{...authority,membership_status:'inactive'}}},status:503},
    {response:{data:{...batch,control:{enabled:true,details:{minimum_media_protocol:2}}}},status:426},
    {response:{data:{...batch,candidates:null}},status:503},
    {response:{data:{...batch,candidates:[{...row,object_key:''}]}},status:503},
    {response:{data:{...batch,candidates:Array(251).fill(row)}},status:503},
    {response:{data:{...batch,overflow:true}},status:503},
  ])('does not retry or sign a rejected or invalid service response #$#',async({response,status})=>{
    mocks.rpc.mockResolvedValueOnce(response);
    expect((await read()).status).toBe(status);
    expect(calls()).toEqual([aggregate]);
    expect(mocks.sign).not.toHaveBeenCalled();
  });
  it.each([{organization_id:'elsewhere'},{status:'archived'},{asset_id:'different'}])(
    'does not accept a mismatched direct record %j',async patch=>{
      mocks.rpc.mockResolvedValueOnce({data:{...batch,candidates:[{...row,...patch}]}});
      expect(await (await read()).json()).toEqual({assets:[]});
      expect(mocks.sign).not.toHaveBeenCalled();
    });
  it('does not reuse a visible hint to sign indirect links',async()=>{
    mocks.rpc.mockResolvedValueOnce({data:{...batch,candidates:[{...row,resource_type:'documents',resource_id:'other'}]}});
    mocks.visible.mockResolvedValueOnce(allowed).mockResolvedValueOnce({data:[]});
    expect(await (await read()).json()).toEqual({assets:[]});
    expect(mocks.from.mock.calls).toEqual([['site_plans'],['documents']]);
    expect(mocks.sign).not.toHaveBeenCalled();
  });
  it('still requires an exact reference for a platform administrator',async()=>{
    const admin={...authority,is_platform_admin:true,organization_id:null,membership_status:null};
    mocks.rpc.mockResolvedValueOnce({data:{...batch,authority:admin}})
      .mockResolvedValueOnce({data:{...batch,authority:admin,candidates:[{...row,asset_id:'other'}]}});
    expect((await (await read()).json()).assets).toHaveLength(1);
    expect(await (await read()).json()).toEqual({assets:[]});
    expect(mocks.sign).toHaveBeenCalledTimes(1);
  });
  it.each([
    {response:{error:{code:'PGRST202'}},expected:[aggregate,membership,gate,legacy]},
    {response:{data:{authority,control,overflow:true}},expected:[aggregate,legacy]},
  ])('uses the old lookup only for unsupported aggregate reads #$#',async({response,expected})=>{
    mocks.rpc.mockResolvedValueOnce(response);
    expect((await read()).status).toBe(200);
    expect(calls()).toEqual(expected);
    expect(mocks.session).toHaveBeenCalledTimes(1);
    expect(mocks.rate).toHaveBeenCalledTimes(1);
    expect(mocks.visible).toHaveBeenCalledTimes(1);
    expect(mocks.sign).toHaveBeenCalledTimes(1);
  });
  it('does not repeat a denied RLS check on an older schema or retry a failed lookup',async()=>{
    mocks.rpc.mockResolvedValueOnce({error:{code:'PGRST202'}});
    mocks.visible.mockResolvedValueOnce({data:[{id:'other'}]});
    expect(await (await read()).json()).toEqual({assets:[]});
    expect(mocks.visible).toHaveBeenCalledTimes(1);
    mocks.visible.mockResolvedValueOnce({...allowed,error:{code:'57014'}});
    expect((await read()).status).toBe(503);
    expect(calls()).toEqual([aggregate,membership,gate,aggregate]);
    expect(mocks.sign).not.toHaveBeenCalled();
  });
  it('verifies the bearer and quota before starting the aggregate',async()=>{
    mocks.session.mockResolvedValueOnce({data:{user:null}});
    expect((await read()).status).toBe(401);
    expect(mocks.rate).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.rate.mockReturnValueOnce({allowed:false,retryAfterSeconds:5});
    expect((await read()).status).toBe(429);
    expect(mocks.rate).toHaveBeenCalledTimes(1);
    expect(mocks.visible).not.toHaveBeenCalled();
    expect(calls()).not.toContain(aggregate);
    expect(mocks.sign).not.toHaveBeenCalled();
  });
  it('aborts both reads and never signs after a disconnect',async()=>{
    const stop=new AbortController();
    const registry=vi.fn(async(signal:AbortSignal)=>{stop.abort();return {data:batch};});
    const visible=vi.fn(async(signal:AbortSignal)=>allowed);
    mocks.rpc.mockReturnValueOnce({abortSignal:registry});
    mocks.visible.mockReturnValueOnce({abortSignal:visible});
    expect((await read(input,stop.signal)).status).toBe(499);
    expect(registry.mock.calls[0][0].aborted).toBe(true);
    expect(visible.mock.calls[0][0]).toBe(registry.mock.calls[0][0]);
    expect(mocks.sign).not.toHaveBeenCalled();
  });
  it('leaves other media, native clients and invalid hints on the standard checks',async()=>{
    for(const [body,platform] of [[input,'android'],[{refs:[ref]},'web'],[{...input,planHint:'a,b'},'web'],
      [{...input,refs:[ref,'photo']},'web']] as const){
      mocks.rpc.mockClear();
      expect((await read(body,undefined,platform)).status).toBe(200);
      expect(calls()).toEqual([membership,gate,legacy]);
    }
  });
});

describe('Opt-in web media batches',()=>{
  const opt={refs:[ref],webBatch:true};
  const image={...row,resource_type:'photos',resource_id:'photo',asset_id:'pic',object_key:'private/pic.jpg'};
  it('groups the registry and policy once but checks every linked table as the caller',async()=>{
    const refs=[ref,'btmedia://pic'];
    mocks.rpc.mockResolvedValueOnce({data:{...batch,candidates:[row,image]}})
      .mockResolvedValueOnce({data:{...batch,candidates:[row,image]}});
    mocks.visible.mockResolvedValueOnce(allowed).mockResolvedValueOnce({data:[]})
      .mockResolvedValueOnce({data:[]}).mockResolvedValueOnce({data:[{id:'photo'}]});
    const first=await read({webBatch:true,refs:[' '+ref,ref,'',refs[1]]});
    expect(first.headers.get('cache-control')).toBe('private, no-store');
    expect((await first.json()).assets.map((a:{ref:string})=>a.ref)).toEqual([ref]);
    expect(mocks.session).toHaveBeenCalledTimes(1);
    expect(mocks.rate).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith(aggregate,{p_user_id:owner,p_refs:refs});
    expect(mocks.from.mock.calls).toEqual([['site_plans'],['photos']]);
    expect(mocks.visible.mock.calls).toEqual([['id',[id]],['id',['photo']]]);
    expect(mocks.sign).toHaveBeenCalledTimes(1);
    expect(mocks.sign).toHaveBeenCalledWith(row.object_key,600);
    const second=await read({webBatch:true,refs});
    expect((await second.json()).assets.map((a:{ref:string})=>a.ref)).toEqual([refs[1]]);
    expect(mocks.session).toHaveBeenCalledTimes(2);
    expect(calls()).toEqual([aggregate,aggregate]);
    expect(mocks.sign).toHaveBeenCalledTimes(2);
  });
  it('preserves actual indirect links and checks the bearer even for platform administrators',async()=>{
    const indirect={...row,resource_type:'documents',resource_id:'document',organization_id:'other'};
    const admin={...authority,is_platform_admin:true,organization_id:null,membership_status:null};
    const data={...batch,authority:admin,candidates:[indirect]};
    mocks.rpc.mockResolvedValueOnce({data}).mockResolvedValueOnce({data});
    mocks.visible.mockResolvedValueOnce({data:[{id:'document'}]}).mockResolvedValueOnce({data:[],error:{code:'57014'}});
    expect((await (await read(opt)).json()).assets).toHaveLength(1);
    expect((await (await read(opt)).json()).assets).toEqual([]);
    expect(mocks.from.mock.calls).toEqual([['documents'],['documents']]);
    expect(mocks.sign).toHaveBeenCalledTimes(1);
    expect(calls()).toEqual([aggregate,aggregate]);
  });
  it('never signs a stray reference, another tenant or an incomplete upload',async()=>{
    for(const change of [{asset_id:'different'},{organization_id:'different'},{status:'pending'}]){
      mocks.rpc.mockResolvedValueOnce({data:{...batch,candidates:[{...row,...change}]}});
      expect((await (await read(opt)).json()).assets).toEqual([]);
    }
    expect(mocks.sign).not.toHaveBeenCalled();
    expect(calls()).toEqual([aggregate,aggregate,aggregate]);
  });
  it.each([
    {response:{error:{code:'57014'}},status:503},
    {response:{error:{code:'PGRST202'}},status:503},
    {response:{data:{...batch,authority:null}},status:401},
    {response:{data:{...batch,authority:{...authority,user_id:'other'}}},status:503},
    {response:{data:{...batch,authority:{...authority,membership_status:'inactive'}}},status:503},
    {response:{data:{...batch,control:{enabled:true,details:{minimum_media_protocol:2}}}},status:426},
    {response:{data:{...batch,candidates:null}},status:503},
    {response:{data:{...batch,overflow:true}},status:503},
  ])('does not re-query on an invalid, denied or failed batch #$#',async({response,status})=>{
    mocks.rpc.mockResolvedValueOnce(response);
    expect((await read(opt)).status).toBe(status);
    expect(calls()).toEqual([aggregate]);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.sign).not.toHaveBeenCalled();
  });
  it('uses the capped registry only on successful explicit overflow and still checks visibility',async()=>{
    mocks.rpc.mockResolvedValueOnce({data:{control,authority,overflow:true}});
    mocks.visible.mockResolvedValueOnce({data:[]});
    expect((await (await read(opt)).json()).assets).toEqual([]);
    expect(calls()).toEqual([aggregate,legacy]);
    expect(mocks.visible).toHaveBeenCalledWith('id',[id]);
    expect(mocks.sign).not.toHaveBeenCalled();
  });
  it('cannot request a batch before authentication or without quota',async()=>{
    mocks.session.mockResolvedValueOnce({data:{user:null}});
    expect((await read(opt)).status).toBe(401);
    expect(mocks.rate).not.toHaveBeenCalled();
    mocks.rate.mockReturnValueOnce({allowed:false,retryAfterSeconds:5});
    expect((await read(opt)).status).toBe(429);
    expect(calls()).not.toContain(aggregate);
    expect(mocks.visible).not.toHaveBeenCalled();
    expect(mocks.sign).not.toHaveBeenCalled();
  });
  it('requires an explicit boolean and keeps the single-plan hint and native paths',async()=>{
    await read({...opt,webBatch:'true'});
    await read(opt,undefined,'android');
    expect(calls()).toEqual([membership,gate,legacy,membership,gate,legacy]);
    mocks.rpc.mockClear();
    mocks.visible.mockResolvedValueOnce({data:[]});
    expect((await (await read({...opt,planHint:id})).json()).assets).toEqual([]);
    expect(calls()).toEqual([aggregate]);
    expect(mocks.visible).toHaveBeenLastCalledWith('id',[id]);
  });
  it('cancels the caller-scoped table read before signing',async()=>{
    const stop=new AbortController();
    const abortSignal=vi.fn(async(signal:AbortSignal)=>{stop.abort();return allowed;});
    mocks.visible.mockReturnValueOnce({abortSignal});
    expect((await read(opt,stop.signal)).status).toBe(499);
    expect(abortSignal.mock.calls[0][0].aborted).toBe(true);
    expect(mocks.sign).not.toHaveBeenCalled();
  });
});
