import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {generateKeyPairSync,sign} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {planMediaType} from '../lib/copilot/plan-wire';
import {profileKey} from '../vercel-app/lib/volume-profile';
import {connectChecks,type Share} from '../vercel-app/app/web/plan-reserve-workspace/volume-share';
import type {Review} from '../vercel-app/app/web/plan-reserve-workspace/volume-learning';
import {launchVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-launch';

const f=vi.hoisted(()=>({manifest:vi.fn(),replica:vi.fn(),kv:vi.fn(),limit:vi.fn(),session:vi.fn(),shape:vi.fn()}));
vi.mock('../vercel-app/lib/copilot-site-context',()=>({withSiteTools:vi.fn()}));
vi.mock('../vercel-app/lib/copilot-site-progress',()=>({progressReader:vi.fn()}));
vi.mock('./copilot-site-context',()=>({withSiteTools:vi.fn()}));
vi.mock('./copilot-site-progress',()=>({progressReader:vi.fn()}));
vi.mock('../vercel-app/lib/copilot-model',()=>({modelConfigured:()=>false}));
vi.mock('../vercel-app/lib/private-media-server',()=>({signAuthorizedObject:f.replica,resolveAuthorizedMediaRefs:vi.fn()}));
vi.mock('../vercel-app/lib/rateLimit',()=>({checkRateLimit:f.limit}));
vi.mock('../vercel-app/lib/eu-replica',async importOriginal=>({
  ...await importOriginal<typeof import('../vercel-app/lib/eu-replica')>(),readVerifiedReplica:f.replica,readEuManifest:f.manifest,
}));
vi.mock('../vercel-app/lib/plan-storage-v2',()=>({planStorageV2Enabled:()=>true,readPreparedV2:f.kv}));
vi.mock('../vercel-app/lib/r2-signing',()=>({r2Client:()=>({sign:async(url:string,init:RequestInit)=>new Request(url,init)})}));
vi.mock('../vercel-app/lib/supabase-browser',()=>({supabaseBrowser:{auth:{getSession:f.session}}}));
vi.mock('../vercel-app/app/web/plan-reserve-workspace/volume-source',async importOriginal=>({
  ...await importOriginal<typeof import('../vercel-app/app/web/plan-reserve-workspace/volume-source')>(),sheetGeometry:f.shape,
}));
const moduleAt=(file:string)=>import(/* @vite-ignore */ pathToFileURL(resolve(import.meta.dirname,'../vercel-app/'+file)).href);
const owner='10000000-2222-4333-8444-555555555555',org='20000000-2222-4333-8444-555555555555';
const branch='perf/mobile-drawing-refresh-pressure',site='test-site',plan='test-plan';
const request={userId:owner,projectId:site,planId:plan,lang:'fr' as const,page:1,revision:'btmedia://a',version:'["t",1]'};
const sheet={id:plan,uri:request.revision,revision_number:1,uploaded_at:'t'};
const masks={unit:2,collective:8,detached:64};
const review={family:'collective',scope:'fixture'} as Review;
const control={enabled:true},authority={user_id:owner,organization_id:org,membership_status:'active',role:'chef_equipe'};
const auth={user:{id:owner},access_token:'fixture'};
const asset={asset_id:'a',organization_id:org,resource_type:'site_plans',resource_id:plan,
  object_key:'private-object',status:'ready',provider:'r2',bucket:'documents'};
const rpc={
  registryVerified:true,authority,control,...sheet,project:site,plan,candidates:[asset],
  review:{asset:'a',page:1,memory:{version:0,revisions:[]},references:[],examples:[]},
  prepared:{version:2,etag:'a'.repeat(32),manifest:{store:'kv'}},
};
const visible={actor:owner,org,site:{id:site},plan:sheet,plans:[sheet],pins:[]};
const headers={Accept:planMediaType,Authorization:'Bearer fixture','x-buildtrack-prepared':'1',
  'x-buildtrack-client':'web','x-buildtrack-split':'1','x-buildtrack-media-protocol':'1',
  'x-buildtrack-volume-checks':'families-v1','content-type':'application/json'};
const signal=new AbortController().signal;
const pair=generateKeyPairSync('ec',{namedCurve:'P-256'});
const pub={...pair.publicKey.export({format:'jwk'}),kid:'fixture-key',alg:'ES256',use:'sig'};
const sid='30000000-2222-4333-8444-555555555555';
function signed(values:Record<string,unknown>={}){
  const encode=(value:unknown)=>Buffer.from(JSON.stringify(value)).toString('base64url');
  const body=encode({alg:'ES256',kid:pub.kid,typ:'JWT'})+'.'+encode({sub:owner,
    exp:Math.floor(Date.now()/1000)+3600,session_id:sid,iss:'https://db.invalid/auth/v1',
    is_anonymous:false,aud:'authenticated',role:'authenticated',...values});
  return 'Bearer '+body+'.'+sign('sha256',Buffer.from(body),{
    key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
}
let lastScoped:string|null,sessionArgs:unknown;
const supabase:string[]=[],reads:Request[]=[];
const byKey=new Map(Object.entries(masks).map(([family,mask])=>[profileKey('preview/'+branch,org,owner,
  {owner,projectId:site,add:0,remove:0,family:family as Review['family']}),mask]));
let registry:unknown,rls:unknown;
const r2=vi.fn<(request:Request)=>Promise<Response>>();
async function open(extra:Record<string,string>={},signal?:AbortSignal){
  const {openPlanBundle}=await moduleAt('lib/copilot-opening.ts');
  const req=new Request('https://test.invalid/api/copilot/file',{method:'POST',headers:{...headers,...extra},signal});
  return openPlanBundle(req,{task:'plan',projectId:site,planId:plan,lang:'fr'},1);
}
beforeEach(()=>{
  vi.stubEnv('VERCEL_ENV','preview');
  vi.stubEnv('VERCEL_GIT_COMMIT_REF',branch);
  vi.stubEnv('BT_EU_MODE','preview');
  vi.stubEnv('PLAN_READER_V3_MODE','off');
  vi.stubEnv('BT_MEDIA_ACCESS_MODE',undefined);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://db.invalid');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY','anon');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','service');
  vi.stubEnv('R2_ACCOUNT_ID','a'.repeat(32));
  vi.stubEnv('R2_BUCKET','profile-test');
  vi.stubEnv('R2_ACCESS_KEY_ID','fixture');
  vi.stubEnv('R2_SECRET_ACCESS_KEY','fixture');
  vi.spyOn(console,'info').mockImplementation(()=>{});
  supabase.length=reads.length=0;
  registry=rpc;rls=visible;
  f.session.mockResolvedValue({data:{session:auth}});
  f.shape.mockResolvedValue({assetId:'a',level:{pins:[],quality:{review}},withChecks:()=>({})});
  f.limit.mockReturnValue({allowed:true});
  f.replica.mockImplementation(async()=>{
    await new Promise<void>(resolve=>setImmediate(resolve));
    return 'https://storage.invalid/test';
  });
  f.kv.mockResolvedValue({version:1,assetId:'a',planId:plan,page:1,part:{images:['data:image/jpeg;base64,/9j/AAAA/9k='],
    pageCount:1,pages:[],analysis:{width:10,height:20,features:[],lines:[]}}});
  r2.mockImplementation(async req=>{
    const value=byKey.get(new URL(req.url).pathname.slice('/profile-test/'.length));
    if(value===undefined)throw Error('wrong account or key');
    return new Response(value.toString(16).padStart(2,'0'),{headers:{etag:'"v1"','content-length':'2'}});
  });
  // Simulate only the network. The real Supabase client, session, ACL, RLS,
  // profile exchange, reader hand-off and standalone route execute locally.
  vi.stubGlobal('fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
    const req=new Request(input,init),url=new URL(req.url);
    if(url.hostname==='a'.repeat(32)+'.r2.cloudflarestorage.com'){
      reads.push(req);
      return r2(req);
    }
    if(url.hostname!=='db.invalid')throw Error('unexpected network request');
    const path=url.pathname.split('/').pop()!;
    if(path==='jwks.json')return Response.json({keys:[pub]});
    supabase.push(path);
    if(path==='server_cloudflare_session_v3'){
      sessionArgs=await req.json();
      return Response.json(registry);
    }
    if(path==='plan_open_visible')lastScoped=req.headers.get('authorization');
    if(path==='user')return Response.json(auth.user);
    if(path==='server_cloudflare_binding_v2'||path==='server_cloudflare_sheet_v1'||path==='server_plan_read_v2')return Response.json(registry);
    if(path==='plan_open_visible')return Response.json(rls);
    if(path==='server_read_media_access')return Response.json({authority,control});
    if(path==='chantiers')return Response.json([{id:site}]);
    if(path==='inspection_projects')return Response.json([{enabled:true}]);
    throw Error('unexpected database query');
  });
});
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllEnvs();vi.unstubAllGlobals();vi.resetAllMocks();});

describe('per-opening volume checks',()=>{
  it('uses 3 instead of 7 fresh Supabase requests when the authorized batch is ready',async()=>{
    const old=await open({'x-buildtrack-volume-checks':'off'});
    expect(old.data.volumeChecks).toBeUndefined();
    const {POST}=await moduleAt('app/api/volume-checks/route.ts');
    const legacy=await POST(new Request('https://test.invalid/api/volume-checks',{method:'POST',headers,
      body:JSON.stringify({owner,projectId:site,family:review.family,add:0,remove:0})}));
    expect(await legacy.json()).toEqual({mask:8});
    expect(supabase.slice().sort()).toEqual(['user','server_cloudflare_sheet_v1','plan_open_visible',
      'user','server_read_media_access','chantiers','inspection_projects'].sort());
    expect(reads).toHaveLength(1);
    supabase.length=reads.length=0;
    const {data}=await open();
    expect(data.volumeChecks).toEqual(masks);
    expect(JSON.stringify(data)).not.toContain('private/volume-checks-v1');
    expect(supabase).toEqual(['user','server_cloudflare_sheet_v1','plan_open_visible']);
    expect(reads).toHaveLength(3);
    for(const req of reads)expect([req.method,req.cache,req.redirect]).toEqual(['GET','no-store','error']);
    expect(f.limit.mock.calls.filter(([key])=>key==='volume-profile:'+owner)).toHaveLength(4);
    const launch=launchVolume(request,async()=>auth,async()=>data);
    const currentUrl=await launch.media();
    const {readVolumeSheet}=await moduleAt('app/web/plan-reserve-workspace/useVolumeSource.ts');
    const out=await readVolumeSheet({...request,currentUrl},signal,undefined,undefined,launch);
    expect(out.initialMask).toBe(8);
    const fallback=vi.fn().mockResolvedValue(0);
    const updates:Share[]=[];
    connectChecks(request,review,signal,fallback,s=>updates.push(s),undefined,out.initialMask);
    expect(updates[0]).toMatchObject({state:'ready',shared:['slab']});
    expect(fallback).not.toHaveBeenCalled();
    updates[0].send(0,0);
    expect(fallback).toHaveBeenCalledOnce();
    launch.dispose();
    // Revocation on the next opening is not masked by the previous success.
    rls=null;
    await expect(open()).rejects.toThrow('FORBIDDEN');
    expect(reads).toHaveLength(3);
    expect(supabase).toHaveLength(6);
  });
  it('never sends profiles without explicit split opt-in or when the policy or link refuses access',async()=>{
    const disabled:Record<string,string>[]=[{'x-buildtrack-plan-catalog':'1'},{'x-buildtrack-volume-checks':'0'},{'x-buildtrack-split':'0'}];
    for(const extra of disabled)
      expect((await open(extra)).data.volumeChecks).toBeUndefined();
    for(const change of [{registryVerified:false},{authority:{...authority,role:'visitor'}},
      {authority:{...authority,membership_status:'inactive'}},{authority:{...authority,user_id:'other'}},
      {control:{enabled:true,details:{minimum_media_protocol:2}}},{candidates:[{...asset,resource_id:'other'}]}]){
      registry={...rpc,...change};
      await expect(open()).rejects.toThrow('FORBIDDEN');
    }
    expect(reads).toHaveLength(0);
  });
  it('drops the entire optional result on quota, corruption or denial without inferring an empty preference',async()=>{
    f.limit.mockImplementation((key:string)=>({allowed:!key.startsWith('volume-profile:')}));
    expect((await open()).data.volumeChecks).toBeUndefined();
    expect(reads).toHaveLength(0);
    f.limit.mockReturnValue({allowed:true});
    r2.mockResolvedValueOnce(new Response(null,{status:403}));
    expect((await open()).data.volumeChecks).toBeUndefined();
    r2.mockResolvedValueOnce(new Response('xx',{headers:{etag:'"v1"','content-length':'2'}}));
    expect((await open()).data.volumeChecks).toBeUndefined();
  });
  it('never waits beyond the plan transport or 180 ms, including when a fetch ignores cancellation',async()=>{
    const {beginVolumeChecks}=await moduleAt('lib/volume-profile-store.ts');
    vi.useFakeTimers();
    r2.mockImplementation(()=>new Promise(()=>{}));
    const req=new Request('https://test.invalid/api/copilot/file',{headers});
    const batch=beginVolumeChecks(req,org,owner,site);
    await vi.advanceTimersByTimeAsync(179);
    expect(reads).toHaveLength(3);
    expect(reads.every(r=>!r.signal.aborted)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads.every(r=>r.signal.aborted)).toBe(true);
    expect(batch.masks).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
    expect((await open()).data.volumeChecks).toBeUndefined();
    expect(reads).toHaveLength(6);
    expect(reads.every(r=>r.signal.aborted)).toBe(true);
  });
  it('ignores a file taken before its sheet was verified or with a different token',async()=>{
    const {data}=await open();
    const first=launchVolume(request,async()=>auth,async()=>data);
    expect((await first.take(request,auth.access_token,signal))?.volumeChecks).toBeUndefined();
    first.dispose();
    const second=launchVolume(request,async()=>auth,async()=>data);
    await second.media();
    expect(second.take({...request,version:'changed'},auth.access_token,signal)).toBeUndefined();
    expect(second.take({...request,userId:'other'},auth.access_token,signal)).toBeUndefined();
    await expect(second.take(request,'changed',signal)).rejects.toThrow('SESSION');
    second.dispose();
  });
  it('discards the profile if the token changed while computing the exact family',async()=>{
    const {data}=await open();
    const launch=launchVolume(request,async()=>auth,async()=>data);
    const currentUrl=await launch.media();
    const {readVolumeSheet}=await moduleAt('app/web/plan-reserve-workspace/useVolumeSource.ts');
    f.session.mockResolvedValueOnce({data:{session:auth}}).mockResolvedValueOnce({data:{session:{...auth,access_token:'changed'}}});
    await expect(readVolumeSheet({...request,currentUrl},signal,undefined,undefined,launch)).rejects.toThrow('SESSION');
    expect(f.shape).toHaveBeenCalledOnce();
    launch.dispose();
  });
});

describe('immutable R2 binding, fresh authorization',()=>{
  const opt={'x-buildtrack-binding':'r2-v2'};
  const proof={live:'d'.repeat(64),digest:'e'.repeat(64)};
  const bound={...rpc,prepared:{version:2,etag:rpc.prepared.etag,assetId:asset.asset_id,proof}};
  beforeEach(()=>{registry=bound;f.manifest.mockResolvedValue({version:2,store:'kv'});});
  it('hydrates from Cloudflare only after both live decisions and rechecks on revocation',async()=>{
    const result=await open(opt);
    expect(result.data.sheet).toMatch(/^[a-f0-9]{64}$/);
    expect(supabase.slice().sort()).toEqual(['user','server_cloudflare_binding_v2','plan_open_visible'].sort());
    expect(f.manifest.mock.calls[0][0]).toEqual(proof);
    expect(f.kv.mock.calls[0][1].manifest).toEqual({version:2,store:'kv'});
    expect(JSON.stringify(result.data)).not.toContain(proof.live);
    expect(JSON.stringify(result.data)).not.toContain(proof.digest);
    rls=null;
    await expect(open(opt)).rejects.toThrow('FORBIDDEN');
    rls=visible;
    registry=null;
    await expect(open(opt)).rejects.toThrow('FORBIDDEN');
    expect(f.manifest).toHaveBeenCalledOnce();
    expect(f.replica).toHaveBeenCalledOnce();
    expect(f.kv).toHaveBeenCalledOnce();
    expect(supabase.filter(v=>v==='user')).toHaveLength(3);
  });
  it('rejects membership, policy, account or resource drift before requesting private objects',async()=>{
    for(const delta of [{registryVerified:false},{authority:{...authority,role:'other'}},
      {authority:{...authority,membership_status:'inactive'}},{authority:{...authority,user_id:'wrong'}},
      {control:{enabled:true,details:{minimum_media_protocol:2}}},{candidates:[asset,asset]},
      {candidates:[{...asset,resource_id:'other'}]},{revision_number:2}]){
      registry={...bound,...delta};
      await expect(open(opt)).rejects.toThrow('FORBIDDEN');
    }
    expect(f.replica).not.toHaveBeenCalled();
    expect(f.manifest).not.toHaveBeenCalled();
    expect(f.kv).not.toHaveBeenCalled();
    expect(reads).toEqual([]);
  });
  it('never retries stale, substituted or unverified technical metadata through the old RPC',async()=>{
    for(const delta of [{manifest:{store:'kv'}},{proof:undefined},{assetId:'other'},{version:1}]){
      registry={...bound,prepared:{...bound.prepared,...delta}};
      await expect(open(opt)).rejects.toThrow('UNAVAILABLE');
    }
    expect(f.replica).not.toHaveBeenCalled();
    registry=bound;
    f.manifest.mockResolvedValueOnce(undefined);
    await expect(open(opt)).rejects.toThrow('UNAVAILABLE');
    expect(f.kv).not.toHaveBeenCalled();
    f.kv.mockResolvedValueOnce(undefined);
    await expect(open(opt)).rejects.toThrow('UNAVAILABLE');
    expect(supabase.some(n=>n==='server_cloudflare_sheet_v1'||n==='server_plan_read_v2')).toBe(false);
  });
  it('retains the ordinary authorization path outside the named preview',async()=>{
    vi.stubEnv('VERCEL_GIT_COMMIT_REF','other');
    registry=rpc;
    await open(opt);
    expect(supabase).toContain('server_plan_read_v2');
    expect(supabase).not.toContain('server_cloudflare_binding_v2');
    expect(f.manifest).not.toHaveBeenCalled();
  });
});

describe('live split session in the authorized preview',()=>{
  const joint=(Authorization=signed())=>open({'x-buildtrack-binding':'r2-v3',Authorization});
  const proof={live:'d'.repeat(64),digest:'e'.repeat(64)};
  const bound={...rpc,sessionVerified:true,sessionUntil:null,
    prepared:{version:2,etag:rpc.prepared.etag,assetId:asset.asset_id,proof}};
  beforeEach(()=>{registry=bound;f.manifest.mockResolvedValue({version:2,store:'kv'});});
  it('uses the original bearer for RLS and checks the session anew on every opening',async()=>{
    const token=signed();
    const result=await joint(token);
    expect(lastScoped).toBe(token);
    expect(sessionArgs).toEqual({p_actor:owner,p_session:sid,p_site:site,p_plan:plan});
    expect(supabase.slice().sort()).toEqual(['plan_open_visible','server_cloudflare_session_v3']);
    expect(f.replica.mock.calls[0][1]).toBe(120);
    expect(result.data.sheet).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(result.data)).not.toContain(sid);
    registry=null;
    await expect(joint(token)).rejects.toThrow('FORBIDDEN');
    registry=bound;
    rls=null;
    await expect(joint(token)).rejects.toThrow('FORBIDDEN');
    expect(supabase.filter(n=>n==='server_cloudflare_session_v3')).toHaveLength(3);
    expect(f.manifest).toHaveBeenCalledOnce();
    expect(f.replica).toHaveBeenCalledOnce();
    expect(f.kv).toHaveBeenCalledOnce();
  });
  it('does not release media when session proof, membership, policy or account does not match',async()=>{
    for(const delta of [{sessionVerified:false},{sessionVerified:undefined},{sessionUntil:1},
      {sessionUntil:undefined},{authority:{...authority,user_id:'other'}},
      {authority:{...authority,membership_status:'inactive'}},{revision_number:2},
      {control:{enabled:true,details:{minimum_media_protocol:2}}}]){
      registry={...bound,...delta};
      await expect(joint()).rejects.toThrow('FORBIDDEN');
    }
    expect(f.manifest).not.toHaveBeenCalled();
    expect(f.replica).not.toHaveBeenCalled();
    expect(supabase.some(n=>n==='user'||n==='server_cloudflare_binding_v2')).toBe(false);
  });
  it('rejects invalid identity claims before invoking either database reader',async()=>{
    for(const values of [{session_id:null},{session_id:'bad'},{sub:'someone'},{client_id:'oauth'},
      {aud:'another'},{role:'anon'},{is_anonymous:true},{iss:'https://other.invalid/auth/v1'},
      {nbf:Math.floor(Date.now()/1000)+7200},{exp:1}]){
      await expect(joint(signed(values))).rejects.toThrow();
    }
    expect(supabase).toEqual([]);
    expect(f.manifest).not.toHaveBeenCalled();
    expect(f.replica).not.toHaveBeenCalled();
  });
  it('stays on the normal reader outside the named branch',async()=>{
    vi.stubEnv('VERCEL_GIT_COMMIT_REF','another');
    registry=rpc;
    await joint();
    expect(supabase).toContain('user');
    expect(supabase).not.toContain('server_cloudflare_session_v3');
  });
});
