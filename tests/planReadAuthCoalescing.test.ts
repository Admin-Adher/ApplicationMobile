import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { verifiedBearer } from '../vercel-app/lib/server-auth';
import { syncPlanLists } from '../vercel-app/lib/plan-sync-v3';

vi.mock('../vercel-app/lib/rateLimit',()=>({checkRateLimit:()=>({allowed:true})}));

// Keep the installed Supabase SDK and only control its HTTP transport.
// Return real JSON errors so its error decoder can distinguish 401 from
// transient transport failures. No externally issued identity is required.
const org = '11111111-2222-4333-8444-555555555555';
const actor = '22222222-3333-4444-8555-666666666666';
const user = {id: actor, user_metadata: {name: 'Alice'}};
const file = '/api/copilot/file', sync = '/api/plan-sync';
const options = {reportUnavailable:true, cancelAuthOnDisconnect:true};
const transport = vi.fn<typeof fetch>();
const live: Array<{signal: AbortSignal; release: (response: Response) => void; fail: () => void}> = [];
function read(path = file, token = 'first.opaque.token', method = 'POST', origin = 'https://app.invalid') {
  const controller = new AbortController();
  const request = new Request(origin + path, { method, signal:controller.signal,
    headers: {authorization: 'Bearer ' + token} });
  const listener=vi.spyOn(request.signal,'addEventListener');
  const result = verifiedBearer(request, undefined, options);
  return {controller, request, result, listener};
}
const ready = (count: number) => vi.waitFor(() => expect(live).toHaveLength(count), {interval: 2});
const joined = (...requests: ReturnType<typeof read>[]) => vi.waitFor(() => {
  for (const request of requests) expect(request.listener).toHaveBeenCalled();
}, {interval: 2});
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://auth.invalid');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','fixture-service-only');
  vi.stubEnv('PLAN_READER_V3_MODE','active');
  vi.stubEnv('PLAN_SYNC_V3_MODE','active');
  vi.stubEnv('PLAN_READER_V3_SITE','school');
  vi.stubEnv('PLAN_READER_V3_ORG',org);
  vi.stubGlobal('fetch',transport);
  // Deliberately ignore abort at the transport to exercise late answers.
  transport.mockImplementation((_url,init) => new Promise((release,reject)=>{
    live.push({signal:init!.signal!, release, fail:()=>reject(Error('private error'))});
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  live.length=0;
  transport.mockReset();
});

it('shares only concurrent checks for the same bearer and isolates each subsequent client and user',async()=>{
  const requests=[read(),read(sync),read(sync)];
  await joined(...requests);
  expect(transport).toHaveBeenCalledTimes(1);
  expect(transport.mock.calls[0][1]?.cache).toBe('no-store');
  expect(new Headers(transport.mock.calls[0][1]?.headers).get('authorization')).toBe('Bearer first.opaque.token');
  live[0].release(Response.json(user));
  const results=await Promise.all(requests.map(r=>r.result));
  expect(results.every(s=>s?.authUser.id===actor)).toBe(true);
  expect(new Set(results.map(s=>s?.client)).size).toBe(3);
  results[0]!.authUser.user_metadata.name='changed';
  expect(results[1]?.authUser.user_metadata.name).toBe('Alice');
  const next=read(sync);
  await ready(2);
  live[1].release(Response.json({code:401,error_code:'bad_jwt',msg:'Invalid JWT'},{status:401}));
  expect(await next.result).toBeNull();
});

it('only shares a pending PDF media check in the active pilot',async()=>{
  const media='/api/plan-media-v3';
  vi.stubEnv('PLAN_MEDIA_V3_MODE','active');
  const a=read(file), b=read(media);
  await joined(a,b);
  expect(transport).toHaveBeenCalledTimes(1);
  vi.stubEnv('PLAN_MEDIA_V3_MODE','off');
  const c=read(media);
  await ready(2);
  for (const entry of live) entry.release(Response.json(user));
  await Promise.all([a.result,b.result,c.result]);
});

it('never joins across refreshes, origins, pilots, writes, methods or a caller-provided verifier',async()=>{
  const requests=[read(),read(sync,'second.opaque.token'),read(sync,undefined,'POST','https://other.invalid'),
    read('/api/plan-command/edit'),read('/api/plan-command/edit'),read(sync,undefined,'GET'),read(sync+'?other')];
  await ready(7);
  const getUser=vi.fn().mockResolvedValue({data:{user},error:null});
  const verifier={auth:{getUser}} as unknown as Parameters<typeof verifiedBearer>[1];
  expect((await verifiedBearer(requests[0].request,verifier,options))?.authUser.id).toBe(actor);
  expect(getUser).toHaveBeenCalledTimes(1);
  vi.stubEnv('PLAN_READER_V3_SITE','other');
  requests.push(read(sync));
  await ready(8);
  vi.stubEnv('PLAN_SYNC_V3_MODE','shadow');
  requests.push(read(),read(sync));
  await ready(10);
  for(const entry of live)entry.release(Response.json(user));
  await Promise.all(requests.map(r=>r.result));
});

it('abandoning the opening request leaves both sync readers active and ignores its late answer',async()=>{
  const first=read();
  await ready(1);
  const a=read(sync),b=read(sync);
  await joined(first,a,b);
  const rejected=expect(first.result).rejects.toThrow('Authentication service unavailable');
  first.controller.abort();
  await rejected;
  expect(live[0].signal.aborted).toBe(false);
  live[0].release(Response.json(user));
  expect((await a.result)?.authUser.id).toBe(actor);
  expect((await b.result)?.authUser.id).toBe(actor);
  expect(live).toHaveLength(1);
});

it('cancels the underlying fetch only when the last reader leaves and cannot overwrite a newer check',async()=>{
  const requests=[read(),read(sync)];
  await joined(...requests);
  const done=Promise.allSettled(requests.map(x=>x.result));
  for(const r of requests)r.controller.abort();
  expect((await done).every(result=>result.status==='rejected')).toBe(true);
  expect(live[0].signal.aborted).toBe(true);
  const next=read();
  await ready(2);
  live[0].release(Response.json(user));
  await settle();
  const also=read(sync);
  await joined(also);
  live[1].release(Response.json({code:401,error_code:'bad_jwt',msg:'Invalid JWT'},{status:401}));
  expect(await Promise.all([next.result,also.result])).toEqual([null,null]);
  expect(live).toHaveLength(2);
});

it('does not start an already abandoned request',async()=>{
  const request=read(sync);
  request.controller.abort();
  await expect(request.result).rejects.toThrow('Authentication service unavailable');
  expect(transport).not.toHaveBeenCalled();
});

it('returns HTTP 503 for both list requests when the concurrent opening receives a gateway timeout',async()=>{
  vi.stubEnv('BUILDTRACK_PLAN_SYNC_ORIGIN','https://sync.fixture.workers.dev');
  vi.stubEnv('BUILDTRACK_PLAN_SYNC_SECRET','86'.repeat(32));
  const first=read();
  const lists=['reserves','site_plans'].map(p_kind=>{
    const request=new Request('https://app.invalid'+sync,{method:'POST',
      headers:{authorization:'Bearer first.opaque.token','content-type':'application/json'},
      body:JSON.stringify({p_kind,p_owner:actor,p_org:org,p_known:{}})});
    const listener=vi.spyOn(request.signal,'addEventListener');
    return {listener,result:syncPlanLists(request)};
  });
  await vi.waitFor(()=>{
    expect(first.listener).toHaveBeenCalled();
    for (const list of lists)expect(list.listener).toHaveBeenCalled();
  },{interval:2});
  const reject=expect(first.result).rejects.toThrow('Authentication service unavailable');
  live[0].release(Response.json({code:504,msg:'Gateway timeout'},{status:504}));
  await reject;
  for(const list of lists) {
    const response=await list.result;
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({code:'UNAVAILABLE'});
  }
  expect(live).toHaveLength(1);
});

it('does not convert an incomplete successful Auth response into a revoked session',async()=>{
  const first=read();
  await ready(1);
  live[0].release(Response.json({}));
  await expect(first.result).rejects.toThrow('Authentication service unavailable');
});

it.each([408,429,500,502,503,504,0])('reports transient status %i to all readers as unavailable and retries only on a fresh request',async code=>{
  const requests=[read(),read(sync)];
  await joined(...requests);
  const errors=requests.map(x=>expect(x.result).rejects.toThrow('Authentication service unavailable'));
  if(code)live[0].release(Response.json({code,msg:'Unavailable'},{status:code}));
  else live[0].fail();
  await Promise.all(errors);
  const retry=read(sync);
  await ready(2);
  live[1].release(Response.json(user));
  expect((await retry.result)?.authUser.id).toBe(actor);
});

it('bounds slow checks independently of a transport ignoring abort and starts fresh after the deadline',async()=>{
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout','Date']});
  const first=read(),other=read(sync);
  const outcomes=Promise.allSettled([first.result,other.result]);
  await joined(first,other);
  await vi.advanceTimersByTimeAsync(8001);
  expect((await outcomes).every(x=>x.status==='rejected')).toBe(true);
  expect(live[0].signal.aborted).toBe(true);
  const retry=read();
  await ready(2);
  live[0].release(Response.json({code:401,error_code:'bad_jwt',msg:'Invalid JWT'},{status:401}));
  live[1].release(Response.json(user));
  expect((await retry.result)?.authUser.id).toBe(actor);
});

it('new reads outside the join window do not inherit an older in-flight decision',async()=>{
  const now=Date.now();
  vi.spyOn(Date,'now').mockReturnValue(now);
  const first=read();
  await ready(1);
  vi.mocked(Date.now).mockReturnValue(now+501);
  const late=read(sync);
  await ready(2);
  live[1].release(Response.json({code:401,error_code:'bad_jwt',msg:'Invalid JWT'},{status:401}));
  expect(await late.result).toBeNull();
  live[0].release(Response.json(user));
  expect((await first.result)?.authUser.id).toBe(actor);
});

it('bounds subscribers per pending token and does not evict callers on overflow',async()=>{
  const requests=Array.from({length:9},()=>read(sync));
  await joined(...requests);
  await ready(2);
  for(const entry of live)entry.release(Response.json(user));
  expect((await Promise.all(requests.map(r=>r.result))).every(s=>s?.authUser.id===actor)).toBe(true);
});
