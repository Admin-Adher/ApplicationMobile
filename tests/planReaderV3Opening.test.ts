import { strict as assert } from 'node:assert';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, beforeEach, it, vi } from 'vitest';
import { planMediaType } from '../lib/copilot/plan-wire';

const s=vi.hoisted(()=>({
  auth:vi.fn(), limit:vi.fn(), gate:vi.fn(), visible:vi.fn(), service:vi.fn(), sign:vi.fn(),
  v1:vi.fn(), v2:vi.fn(), storage:vi.fn(), worker:vi.fn<typeof fetch>(), log:vi.fn(),
}));
vi.mock('../vercel-app/lib/server-auth',()=>({
  verifiedBearer:s.auth, createUserScopedClient:()=>({rpc:s.visible}), checkPrivateMediaClient:s.gate,
}));
vi.mock('../vercel-app/lib/private-media-server',()=>({signAuthorizedObject:s.sign}));
vi.mock('../vercel-app/lib/plan-storage-v2',()=>({planStorageV2Enabled:s.storage,readPreparedV2:s.v2}));
vi.mock('../vercel-app/lib/prepared-response',()=>({readPrepared:s.v1}));
vi.mock('../vercel-app/lib/rateLimit',()=>({checkRateLimit:s.limit}));
vi.mock('../vercel-app/lib/copilot-model',()=>({modelConfigured:()=>false}));

const actor='10000000-2222-4333-8444-555555555555', org='20000000-2222-4333-8444-555555555555';
const site='sample-site', plan='sample-plan', input={projectId:site,planId:plan,task:'plan',lang:'fr'};
const headers={Accept:planMediaType,'x-buildtrack-prepared':'1'};
const fixture=()=>{
  const sheet={id:plan,uri:'btmedia://a',revision_number:1,uploaded_at:'t'};
  return {
    visible:{actor,org,site:{id:site},plan:sheet,plans:[sheet],pins:[]},
    service:{
      authority:{user_id:actor,organization_id:org,membership_status:'active',role:'chef_equipe'},
      review:{asset:'a',page:1,memory:{version:0,revisions:[]},references:[],examples:[]},
      ...sheet,project:site,plan,prepared:{version:2},control:{enabled:true},
      candidates:[{asset_id:'a',organization_id:org,resource_type:'site_plans',resource_id:plan,
        object_key:'private-object',status:'ready',provider:'r2'}],
    },
  };
};
let open:(req:Request, params:typeof input, page:number)=>Promise<any>;
const run=(options:RequestInit={},page=1)=>open(new Request('https://reader.invalid',{headers,...options}),input,page);
const noSQL=()=>{
  assert.equal(s.visible.mock.calls.length,0);
  assert.equal(s.service.mock.calls.length,0);
  assert.equal(s.v1.mock.calls.length,0);
};
const shadowLogs=()=>s.log.mock.calls.filter(([name])=>name==='plan-v3-shadow');
beforeAll(async()=>{
  const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/lib/copilot-opening.ts')).href;
  ({openPlanBundle:open}=await import(/* @vite-ignore */ url));
});
beforeEach(()=>{
  vi.stubGlobal('fetch',s.worker);
  vi.stubGlobal('console',{...console,info:s.log});
  vi.stubEnv('PLAN_READER_V3_MODE','active');
  vi.stubEnv('PLAN_READER_V3_SITE',site);
  vi.stubEnv('PLAN_READER_V3_ORG',org);
  vi.stubEnv('BUILDTRACK_PLAN_READER_ORIGIN','https://test-reader.test-account.workers.dev');
  vi.stubEnv('BUILDTRACK_PLAN_READER_SECRET','b1'.repeat(32));
  s.auth.mockResolvedValue({token:'test',authUser:{id:actor},client:{rpc:s.service}});
  s.limit.mockReturnValue({allowed:true});
  s.gate.mockReturnValue({allowed:true});
  s.storage.mockReturnValue(true);
  s.worker.mockImplementation(async()=>Response.json(fixture()));
  s.visible.mockResolvedValue({data:fixture().visible});
  s.service.mockResolvedValue({data:fixture().service});
  s.sign.mockResolvedValue('https://reader.invalid/file');
  s.v2.mockImplementation(async()=>({
    part:{images:['jpeg'],pages:[1],pageCount:1,analysis:{width:10,height:20,features:[],lines:[1]}},
  }));
});
afterEach(()=>{
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('authenticates and rate limits both modes before contacting any reader',async()=>{
  for (const mode of ['active','shadow']) {
    vi.stubEnv('PLAN_READER_V3_MODE',mode);
    s.auth.mockResolvedValueOnce(null);
    await assert.rejects(run(),/SESSION/);
    s.limit.mockReturnValueOnce({allowed:false});
    await assert.rejects(run(),/RATE/);
    const controller=new AbortController();
    controller.abort();
    await assert.rejects(run({signal:controller.signal}),/NETWORK/);
  }
  noSQL();
  assert.equal(s.worker.mock.calls.length,0);
});

it('delegates only the configured site for prepared opening and comparison',async()=>{
  for (const compare of [false,true]) {
    const out=await run({headers:{...headers,'x-buildtrack-compare':compare?'1':'0'}});
    assert.equal(out.data.assetId,'a');
    assert.equal(out.transportV2,true);
    assert.match(out.timing,/^auth;dur=\d+, cfprojection;dur=\d+, sign;dur=\d+$/);
    assert.equal(out.data.reviews.assetId,'a');
    assert.deepEqual(out.data.prepared.part.pages,compare?[]:[1]);
    const index=Number(compare);
    assert.deepEqual(JSON.parse(String(s.worker.mock.calls[index][1]?.body)),{actor,org,site,plan,compare});
    assert.equal(s.v2.mock.calls[index][0],null);
    assert.equal(s.v2.mock.calls[index][6],compare);
  }
  noSQL();
  assert.equal(s.gate.mock.calls.length,2);
  assert.equal(s.sign.mock.calls.length,2);
  assert.equal(s.worker.mock.calls.length,2);
});

it('rejects an absent pilot scope and unsupported transports without falling through',async()=>{
  for (const value of [undefined,'','*',site+' ']) {
    vi.stubEnv('PLAN_READER_V3_SITE',value);
    await assert.rejects(run(),/UNAVAILABLE/);
  }
  vi.stubEnv('PLAN_READER_V3_SITE',site);
  await assert.rejects(run({headers:{}}),/UNAVAILABLE/);
  await assert.rejects(run({},2),/UNAVAILABLE/);
  s.storage.mockReturnValueOnce(false);
  await assert.rejects(run(),/UNAVAILABLE/);
  vi.stubEnv('PLAN_READER_V3_ORG',undefined);
  await assert.rejects(run(),/UNAVAILABLE/);
  noSQL();
  assert.equal(s.worker.mock.calls.length,0);
  assert.equal(s.sign.mock.calls.length,0);
});

it('never falls through on a denied, stale, oversized or absent delegated result',async()=>{
  s.worker.mockResolvedValueOnce(new Response(null,{status:403}));
  await assert.rejects(run(),/UNAVAILABLE/);
  for(const change of [
    (x:ReturnType<typeof fixture>)=>{x.visible.org='other';x.service.authority.organization_id='other';},
    (x:ReturnType<typeof fixture>)=>{x.service.prepared.version=1;},
    (x:ReturnType<typeof fixture>)=>{x.visible.plans=Array(501).fill(x.visible.plan);},
    (x:ReturnType<typeof fixture>)=>{x.service.candidates=[];},
  ]) {
    const x=fixture();
    change(x);
    s.worker.mockResolvedValueOnce(Response.json(x));
    await assert.rejects(run(),/UNAVAILABLE/);
  }
  assert.equal(s.sign.mock.calls.length,0);
  s.v2.mockResolvedValueOnce(undefined);
  await assert.rejects(run(),/UNAVAILABLE/);
  assert.equal(s.sign.mock.calls.length,1);
  assert.equal(s.auth.mock.calls.length,6);
  noSQL();
});

it('enforces membership, media policy, revision and asset binding before private reads',async()=>{
  for(const change of [
    (x:ReturnType<typeof fixture>)=>{x.service.authority.membership_status='blocked';},
    (x:ReturnType<typeof fixture>)=>{x.service.authority.role='visitor';},
    (x:ReturnType<typeof fixture>)=>{x.service.revision_number=2;},
    (x:ReturnType<typeof fixture>)=>{x.service.candidates[0].resource_id='different';},
  ]) {
    const x=fixture();
    change(x);
    s.worker.mockResolvedValueOnce(Response.json(x));
    await assert.rejects(run(),/FORBIDDEN/);
  }
  s.gate.mockReturnValueOnce({allowed:false,status:403});
  await assert.rejects(run(),/FORBIDDEN/);
  noSQL();
  assert.equal(s.sign.mock.calls.length,0);
  assert.equal(s.v2.mock.calls.length,0);
});

it('keeps the existing path outside the selected site and when disabled',async()=>{
  for(const mode of ['active','shadow',undefined]) {
    vi.stubEnv('PLAN_READER_V3_MODE',mode);
    vi.stubEnv('PLAN_READER_V3_SITE',mode?'another-site':site);
    assert.equal((await run()).data.assetId,'a');
  }
  assert.equal(s.visible.mock.calls.length,3);
  assert.equal(s.service.mock.calls.length,3);
  assert.equal(s.worker.mock.calls.length,0);
  assert.equal(s.v2.mock.calls[0][0].rpc,s.service);
});

it('starts the shadow alongside SQL, serves only SQL and emits identifier-free status',async()=>{
  vi.stubEnv('PLAN_READER_V3_MODE','shadow');
  let release!:(r:Response)=>void;
  s.worker.mockImplementationOnce(()=>new Promise<Response>(resolve=>{release=resolve;}));
  const result=await run();
  assert.equal(result.data.assetId,'a');
  assert.equal(s.visible.mock.calls.length,1);
  assert.equal(s.service.mock.calls.length,1);
  assert.deepEqual(shadowLogs(),[]);
  const x=fixture();
  x.service.candidates[0].object_key='different';
  release(Response.json(x));
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.equal(s.sign.mock.calls[0][1].object_key,'private-object');
  await run();
  s.worker.mockResolvedValueOnce(new Response(null,{status:403}));
  await run();
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.deepEqual(shadowLogs(),[
    ['plan-v3-shadow','different'],['plan-v3-shadow','match'],['plan-v3-shadow','miss'],
  ]);
});

it('compares the replicated authority fields and every client policy field strictly',async()=>{
  vi.stubEnv('PLAN_READER_V3_MODE','shadow');
  const {service}=fixture();
  Object.assign(service.authority,{company_id:'company',role_version:5,is_platform_admin:false});
  s.service.mockResolvedValue({data:service});
  await run();
  const changed=[
    {authority:{...service.authority,role:'admin'}},
    {authority:{...service.authority,permissions_override:{canCreate:false}}},
    {authority:{...service.authority,membership_status:'inactive'}},
    {control:{enabled:true,details:{minimum_android_build:100}}},
    {control:{enabled:false}},
  ];
  for (const fields of changed) {
    const data=fixture();
    Object.assign(data.service,fields);
    s.worker.mockResolvedValueOnce(Response.json(data));
    await run();
  }
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.deepEqual(shadowLogs(),[
    ['plan-v3-shadow','match'],...changed.map(()=>['plan-v3-shadow','different']),
  ]);
});

it('propagates cancellation and drops abandoned shadow comparisons',async()=>{
  for (const mode of ['active','shadow']) {
    vi.stubEnv('PLAN_READER_V3_MODE',mode);
    const controller=new AbortController();
    s.worker.mockImplementationOnce(async()=>{
      controller.abort();
      return Response.json(fixture());
    });
    await assert.rejects(run({signal:controller.signal}),/NETWORK/);
    noSQL();
  }
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.deepEqual(shadowLogs(),[]);
  assert.equal(s.sign.mock.calls.length,0);
});

it('refuses another storage provider or an unbound review before signing',async()=>{
  const foreign=fixture();
  foreign.service.candidates[0].provider='other';
  s.worker.mockResolvedValueOnce(Response.json(foreign));
  await assert.rejects(run(),/FORBIDDEN/);
  const stale=fixture();
  stale.service.review.asset='old';
  s.worker.mockResolvedValueOnce(Response.json(stale));
  await assert.rejects(run(),/UNAVAILABLE/);
  assert.equal(s.sign.mock.calls.length,0);
  assert.equal(s.v2.mock.calls.length,0);
  noSQL();
});

it('partial journal configuration never revives a local SQL or preview read',async()=>{
  for(const mode of [undefined,'shadow','active']){
    vi.stubEnv('PLAN_READER_V3_MODE',mode);
    vi.stubEnv('PLAN_JOURNAL_READ_MODE','primary-v1');
    vi.stubEnv('PLAN_JOURNAL_READ_MINIMUM',undefined);
    await assert.rejects(run(),/UNAVAILABLE/);
    vi.stubEnv('PLAN_JOURNAL_READ_MINIMUM',JSON.stringify({org,site}));
    await assert.rejects(run(),/UNAVAILABLE/);
    vi.stubEnv('PLAN_JOURNAL_READ_MODE',undefined);
    await assert.rejects(run(),/UNAVAILABLE/);
  }
  noSQL();
  assert.equal(s.worker.mock.calls.length,0);
});

it('requires both the exact registry decision and live caller visibility for the Cloudflare split route',async()=>{
  vi.stubEnv('PLAN_READER_V3_MODE','off');
  vi.stubEnv('VERCEL_ENV','preview');
  vi.stubEnv('VERCEL_GIT_COMMIT_REF','perf/mobile-drawing-refresh-pressure');
  vi.stubEnv('BT_EU_MODE','preview');
  const request={headers:{...headers,'x-buildtrack-client':'web','x-buildtrack-split':'1'}};
  const verified={...fixture().service,registryVerified:true};
  await assert.rejects(run(request),/FORBIDDEN/);
  assert.deepEqual(s.service.mock.calls[0],['server_cloudflare_sheet_v1',{p_site:site,p_plan:plan,p_actor:actor}]);
  assert.equal(s.visible.mock.calls.length,0);
  s.service.mockResolvedValueOnce({data:verified});
  s.visible.mockResolvedValueOnce({data:null});
  await assert.rejects(run(request),/FORBIDDEN/);
  assert.deepEqual(s.visible.mock.calls[0],['plan_open_visible',{p_site:site,p_plan:plan}]);
  s.service.mockResolvedValueOnce({error:{code:'PGRST202'}});
  await assert.rejects(run(request),/UNAVAILABLE/);
  s.service.mockResolvedValueOnce({data:verified});
  s.visible.mockResolvedValueOnce({data:{...fixture().visible,actor:'wrong'}});
  await assert.rejects(run(request),/FORBIDDEN/);
  assert.equal(s.sign.mock.calls.length,0);
  assert.equal(s.v2.mock.calls.length,0);
  assert.equal(s.service.mock.calls.length,4);
});

function splitPreview(){
  vi.stubEnv('PLAN_READER_V3_MODE','off');
  vi.stubEnv('VERCEL_ENV','preview');
  vi.stubEnv('VERCEL_GIT_COMMIT_REF','perf/mobile-drawing-refresh-pressure');
  vi.stubEnv('BT_EU_MODE','preview');
  return {headers:{...headers,'x-buildtrack-client':'web','x-buildtrack-split':'1'}};
}

it('keeps fast checks sequential and cancels before the next check',async()=>{
  const request=splitPreview();
  const verified={...fixture().service,registryVerified:true};
  for (const cancel of [true,false]){
    const controller=new AbortController();
    let done!:()=>void;
    s.service.mockReturnValueOnce(new Promise(resolve=>{done=()=>resolve({data:verified});}));
    s.visible.mockResolvedValue({error:{code:'PGRST202'}});
    const result=run({...request,signal:controller.signal});
    await new Promise<void>(resolve=>setImmediate(resolve));
    assert.equal(s.visible.mock.calls.length,0);
    if(cancel)controller.abort();
    done();
    await assert.rejects(result,cancel?/NETWORK/:/UNAVAILABLE/);
    assert.equal(s.visible.mock.calls.length,cancel?0:1);
  }
  assert.equal(s.sign.mock.calls.length,0);
  assert.equal(s.v2.mock.calls.length,0);
});

it.each([[410,3720],[4162,1582],[85,32]])('bounds the head start with registry %i ms and visibility %i ms',async(reg,rls)=>{
  const request=splitPreview();
  vi.useFakeTimers();
  const verified={...fixture().service,registryVerified:true};
  s.service.mockImplementationOnce(()=>new Promise(resolve=>setTimeout(()=>resolve({data:verified}),reg)));
  s.visible.mockImplementationOnce(()=>new Promise(resolve=>setTimeout(()=>resolve({data:fixture().visible}),rls)));
  const result=run(request);
  const headStart=Math.min(reg,400), total=Math.max(reg,headStart+rls);
  await vi.advanceTimersByTimeAsync(headStart-1);
  assert.equal(s.service.mock.calls.length,1);
  assert.equal(s.visible.mock.calls.length,0);
  await vi.advanceTimersByTimeAsync(1);
  assert.deepEqual(s.visible.mock.calls,[['plan_open_visible',{p_site:site,p_plan:plan}]]);
  await vi.advanceTimersByTimeAsync(total-headStart-1);
  assert.equal(s.sign.mock.calls.length,0);
  assert.equal(s.v2.mock.calls.length,0);
  await vi.advanceTimersByTimeAsync(1);
  const out=await result;
  assert.equal(out.timing,`auth;dur=0, plan;dur=${total}, visibility;dur=${rls}, resolver;dur=${reg}, sign;dur=0`);
  assert.equal(s.visible.mock.calls.length,1);
  assert.equal(s.service.mock.calls.length,1);
  assert.equal(s.sign.mock.calls.length,1);
  assert.equal(vi.getTimerCount(),0);
});

it('clears the split timer on early errors, denials and disconnects even if the registry rejects later',async()=>{
  const request=splitPreview();
  vi.useFakeTimers();
  s.service.mockResolvedValueOnce({error:{code:'PGRST202'}}).mockResolvedValueOnce({data:null});
  await assert.rejects(run(request),/UNAVAILABLE/);
  await assert.rejects(run(request),/FORBIDDEN/);
  assert.equal(vi.getTimerCount(),0);
  const controller=new AbortController();
  let reject!:(error:Error)=>void;
  s.service.mockImplementationOnce(()=>new Promise((_,fail)=>{reject=fail;}));
  const denied=assert.rejects(run({...request,signal:controller.signal}),/NETWORK/);
  await vi.advanceTimersByTimeAsync(399);
  controller.abort();
  await denied;
  assert.equal(vi.getTimerCount(),0);
  reject(Error('late failure'));
  await vi.advanceTimersByTimeAsync(500);
  assert.equal(s.visible.mock.calls.length,0);
  assert.equal(s.service.mock.calls.length,3);
  assert.equal(s.sign.mock.calls.length,0);
});

it('rejects late registry denial after visibility has succeeded without a retry',async()=>{
  const request=splitPreview();
  vi.useFakeTimers();
  s.service.mockImplementationOnce(()=>new Promise(resolve=>setTimeout(()=>resolve({data:null}),410)));
  const denied=assert.rejects(run(request),/FORBIDDEN/);
  await vi.advanceTimersByTimeAsync(410);
  await denied;
  assert.equal(s.visible.mock.calls.length,1);
  assert.equal(s.service.mock.calls.length,1);
  assert.equal(s.sign.mock.calls.length,0);
  assert.equal(s.v2.mock.calls.length,0);
  assert.equal(vi.getTimerCount(),0);
});
