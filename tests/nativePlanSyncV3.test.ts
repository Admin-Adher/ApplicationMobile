import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, it, vi } from 'vitest';
import { nativePlanSyncV3, readNativePlanSyncV3 } from '../lib/nativePlanSyncV3';
import { createVisibleSync, isVisibleReadDenied } from '../lib/visibleSync';

const state = vi.hoisted(() => ({
  platform: { OS:'android' }, session:vi.fn(), post:vi.fn<typeof fetch>(),
}));
vi.mock('react-native', () => ({ Platform:state.platform }));
vi.mock('../lib/supabaseRest', () => ({ getSupabaseAuthenticatedSession:state.session }));
vi.mock('../lib/clientVersion', () => ({
  privateMediaClientHeaders: () => ({'X-BuildTrack-Client':state.platform.OS,'X-BuildTrack-Build':'1348'}),
}));

const actor = { id:'tester', role:'observateur', organizationId:'pilot' };
const active = () => true;
const session = { userId:actor.id, accessToken:'test-session' };
const item = ['one','v3.1',{id:'one',organization_id:'pilot'}];
function reply(kind='reserves', items:unknown[]=[item]) {
  return {owner:actor.id, kind, org:actor.organizationId, count:items.length, items};
}
function read(list=createVisibleSync('reserves'), signal=new AbortController().signal, current=active) {
  return readNativePlanSyncV3(list,actor,signal,current);
}
beforeEach(() => {
  state.platform.OS='android';
  vi.stubEnv('EXPO_PUBLIC_PLAN_SYNC_V3_ORG','pilot');
  vi.stubEnv('EXPO_PUBLIC_API_URL','https://fixture.invalid/');
  vi.stubGlobal('fetch',state.post);
  state.session.mockResolvedValue(session);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('opts in only the exact organization on Android and iOS, independently of V2', async () => {
  vi.stubEnv('EXPO_PUBLIC_PLAN_READER_V2',undefined);
  for (const os of ['android','ios','web','windows']) {
    state.platform.OS=os;
    assert.equal(nativePlanSyncV3(actor),os==='android'||os==='ios');
    assert.equal(nativePlanSyncV3({...actor,role:'super_admin'}),false);
    assert.equal(nativePlanSyncV3({...actor,organizationId:'other'}),false);
    assert.equal(nativePlanSyncV3(null),false);
  }
  state.platform.OS='android';
  for (const scope of [undefined,'','*','pilot ','Pilot','pilot,other']) {
    vi.stubEnv('EXPO_PUBLIC_PLAN_SYNC_V3_ORG',scope);
    assert.equal(nativePlanSyncV3(actor),false);
    await assert.rejects(read());
  }
  assert.equal(state.post.mock.calls.length,0);
});

it('uses authenticated scoped POST and revision hints for both collections', async () => {
  for (const kind of ['reserves','site_plans'] as const) {
    const list=createVisibleSync(kind);
    state.post.mockResolvedValueOnce(Response.json(reply(kind)))
      .mockResolvedValueOnce(Response.json(reply(kind,[['one','v3.1',null]])))
      .mockResolvedValueOnce(Response.json(reply(kind,[])));
    assert.deepEqual(await read(list),[item[2]]);
    assert.deepEqual(await read(list),[item[2]]);
    assert.deepEqual(await read(list),[]);
    assert.equal(state.post.mock.calls.length,3);
    for(const [index,[url,init]] of state.post.mock.calls.entries()) {
      assert.equal(url,'https://fixture.invalid/api/plan-sync');
      assert.equal(init?.method,'POST');
      const headers=new Headers(init?.headers);
      assert.equal(headers.get('Authorization'),'Bearer test-session');
      assert.equal(headers.get('X-BuildTrack-Client'),'android');
      assert.equal(headers.get('X-BuildTrack-Build'),'1348');
      assert.deepEqual(JSON.parse(String(init?.body)),{
        p_owner:actor.id,p_kind:kind,p_org:'pilot',p_known:index?{one:'v3.1'}:{},
      });
    }
    state.post.mockClear();
  }
});

it('rejects credentials for another owner, absent sessions and unsafe API origins before dispatch',async()=>{
  for (const bad of [null,{...session,userId:'other'},{...session,accessToken:''}]) {
    state.session.mockResolvedValueOnce(bad);
    await assert.rejects(read(),isVisibleReadDenied);
  }
  for(const origin of ['http://fixture.invalid','https://user@fixture.invalid','https://fixture.invalid/a']) {
    vi.stubEnv('EXPO_PUBLIC_API_URL',origin);
    await assert.rejects(read());
  }
  assert.equal(state.post.mock.calls.length,0);
});

it('renews once on 401 and never sends the next user’s bearer',async()=>{
  state.post.mockResolvedValueOnce(new Response(null,{status:401})).mockResolvedValueOnce(Response.json(reply()));
  state.session.mockResolvedValueOnce(session).mockResolvedValueOnce({...session,accessToken:'renewed'});
  await read();
  assert.deepEqual(state.session.mock.calls,[[{forceRefresh:false}],[{forceRefresh:true}]]);
  assert.equal(new Headers(state.post.mock.calls[1][1]?.headers).get('authorization'),'Bearer renewed');
  state.post.mockResolvedValueOnce(new Response(null,{status:401}));
  state.session.mockResolvedValueOnce(session).mockResolvedValueOnce({...session,userId:'other'});
  await assert.rejects(read(),isVisibleReadDenied);
  assert.equal(state.post.mock.calls.length,3);
});

it('keeps unsent drafts and suppresses denied rows through loss of connectivity until reauthorization',async()=>{
  const list=createVisibleSync('reserves');
  const local=[{id:'one'},{id:'draft'}];
  const queue=[{op:'insert' as const,table:'reserves',data:{id:'draft'}}];
  state.post.mockResolvedValueOnce(Response.json(reply()))
    .mockResolvedValueOnce(new Response(null,{status:403})).mockRejectedValueOnce(Error('offline'))
    .mockResolvedValueOnce(Response.json(reply()));
  await read(list);
  await assert.rejects(read(list),isVisibleReadDenied);
  assert.deepEqual(list.local(actor.id,local,queue),[local[1]]);
  await assert.rejects(read(list),/offline/);
  assert.deepEqual(list.local(actor.id,local,queue),[local[1]]);
  assert.equal(queue.length,1);
  await read(list);
  assert.deepEqual(list.local(actor.id,local,queue),local);
  assert.deepEqual(JSON.parse(String(state.post.mock.calls[3][1]?.body)).p_known,{});
});

it('rejects mixed actor, organization, kind and cross-organization row data',async()=>{
  for(const data of [{...reply(),owner:'other'},{...reply(),org:'other'},reply('site_plans'),
    reply('reserves',[['one','x',{id:'one',organization_id:'other'}]])]) {
    state.post.mockResolvedValueOnce(Response.json(data));
    await assert.rejects(read(),isVisibleReadDenied);
  }
});

it('never retries SQL on partial lists, unsupported stamps, malformed HTTP, failures or fallback signals',async()=>{
  const list=createVisibleSync('reserves');
  const failed=[
    Response.json({...reply(),count:2}),Response.json({fallback:true}),Response.json({error:{code:'PGRST202'}}),
    Response.json(reply('reserves',[item,item])),Response.json(reply('reserves',[['one','x',null]])),
    new Response('broken'),new Response(null,{status:503}),new Response(null,{status:426}),
    new Response(null,{status:404}),new Response(null,{status:206}),
  ];
  for (const res of failed) {
    state.post.mockResolvedValueOnce(res);
    await assert.rejects(read(list));
  }
  state.post.mockResolvedValueOnce(Response.json(reply()));
  assert.deepEqual(await read(list),[item[2]]);
  assert.equal(state.post.mock.calls.length,failed.length+1);
});

it('keeps invalid JSON out of hook error logs and never retries the same bad payload',async()=>{
  state.post.mockResolvedValueOnce(new Response('private response payload',{
    headers:{'content-type':'application/json'},
  }));
  await assert.rejects(read(),{message:'Invalid plan sync response'});
  assert.equal(state.post.mock.calls.length,1);
});

it('aborts slow HTTP reads while keeping authorized cached rows available offline',async()=>{
  vi.useFakeTimers();
  const list=createVisibleSync('reserves');
  state.post.mockResolvedValueOnce(Response.json(reply()));
  await read(list);
  state.post.mockImplementationOnce((_url,init)=>new Promise<Response>((_,reject)=>{
    init?.signal?.addEventListener('abort',()=>reject(Error('aborted')));
  }));
  const expired=assert.rejects(read(list),/timed out/);
  await vi.advanceTimersByTimeAsync(15_000);
  await expired;
  assert.equal(state.post.mock.calls.length,2);
  assert.equal(state.post.mock.calls[1][1]?.signal?.aborted,true);
  assert.equal(vi.getTimerCount(),0);
  assert.deepEqual(list.local(actor.id,[{id:'one'}],[]),[{id:'one'}]);
});

it('keeps oversized manifests and revision hints isolated from the original fallback reader',async()=>{
  const list=createVisibleSync('reserves');
  const full=vi.fn(async()=>[{id:'sql'}]);
  const signal=new AbortController().signal;
  await list.read(actor,signal,active,async()=>({data:{fallback:true}}),full);
  state.post.mockResolvedValueOnce(Response.json(reply('reserves',[
    ['one','x',{id:'one',organization_id:'pilot',text:'a'.repeat(4*1024*1024)}],
  ]))).mockResolvedValueOnce(Response.json(reply()));
  assert.equal((await read(list)).length,1);
  assert.deepEqual(await read(list),[item[2]]);
  assert.deepEqual(JSON.parse(String(state.post.mock.calls[1][1]?.body)).p_known,{});
  assert.equal(full.mock.calls.length,1);
  list.reset();
  state.post.mockResolvedValueOnce(Response.json(reply()));
  await read(list);
  await list.read(actor,signal,active,async p=>{
    assert.deepEqual(Object.keys(p.p_known),[]);
    return {data:reply()};
  },full);
});

it('cancels the in-flight request and ignores a replaced account during authentication',async()=>{
  let authorized=true;
  state.session.mockImplementationOnce(async()=>{authorized=false;return session;});
  await assert.rejects(read(undefined,undefined,()=>authorized),{name:'AbortError'});
  assert.equal(state.post.mock.calls.length,0);
  const controller=new AbortController();
  state.post.mockImplementationOnce(async(_url,init)=>{
    controller.abort();
    assert.equal(init?.signal?.aborted,true);
    return Response.json(reply());
  });
  await assert.rejects(read(undefined,controller.signal),{name:'AbortError'});
  await assert.rejects(read(undefined,controller.signal),{name:'AbortError'});
  assert.equal(state.post.mock.calls.length,1);
});

it('discards late refusals after a separate successful refresh',async()=>{
  const list=createVisibleSync('reserves');
  let done!:()=>void;
  const waiting=new Promise<void>(resolve=>{done=resolve;});
  let sent!:()=>void;
  const ready=new Promise<void>(resolve=>{sent=resolve;});
  state.post.mockImplementationOnce(async()=>{sent();await waiting;return new Response(null,{status:403});})
    .mockResolvedValueOnce(Response.json(reply()));
  const old=read(list);
  await ready;
  await read(list);
  done();
  await assert.rejects(old,{name:'AbortError'});
  assert.deepEqual(list.local(actor.id,[{id:'one'}],[]),[{id:'one'}]);
});
