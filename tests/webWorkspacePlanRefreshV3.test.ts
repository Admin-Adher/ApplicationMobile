import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ScriptTarget, transpileModule } from 'typescript';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAuthScopedLoadGuard } from '../vercel-app/lib/auth-load-guard';
import { foregroundRead } from '../vercel-app/lib/plan-read-priority';
import { sameWorkspaceAuthority } from '../vercel-app/lib/progressive-workspace-load';
import { createWorkspaceVisibleSync, lostVisibleRows } from '../vercel-app/lib/workspace-visible-sync';
import { watchPlanLists, samePlanRows } from '../vercel-app/lib/workspace-plan-refresh';

const profile = { id:'tester', role:'conducteur', organization_id:'pilot' };
const page = readFileSync('vercel-app/app/web/page.tsx','utf8');
const session = { user:{id:profile.id}, access_token:'synthetic' };
const sql = vi.fn(async () => { throw Error('SQL invoked'); });
const send = vi.fn<typeof fetch>();
const post = (call: number) => JSON.parse(String(send.mock.calls[call][1]?.body));
const row = (id: string) => ({id,organization_id:'pilot',chantier_id:'site'});
const response = (kind: string, value: unknown = row(kind), rev = '1/1/(1,1)') => Response.json({
  owner:profile.id,org:'pilot',kind,count:1,items:[[kind,rev,value]],
});
function reader() {
  const auth = createAuthScopedLoadGuard();
  auth.setAuthenticatedUser(profile.id);
  const lease = auth.begin(profile.id);
  const lists = createWorkspaceVisibleSync(false,sql,{organizationId:'pilot',getSession:async () => session});
  const callbacks = {current:()=>true,publish:vi.fn(),denied:vi.fn()};
  return {auth,lease,lists,callbacks};
}
function mount() {
  const r = reader();
  return {...r,watch:watchPlanLists(r.lists,profile,profile.id,r.lease,r.callbacks)!};
}
function deferred<T>() {
  let resolve!: (value:T)=>void;
  const promise = new Promise<T>(r=>{resolve=r;});
  return {promise,resolve};
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('navigator',{onLine:true});
  vi.stubGlobal('document',Object.assign(new EventTarget(),{hidden:false}));
  vi.stubGlobal('window',Object.assign(new EventTarget(),{setInterval,clearInterval}));
  send.mockReset();
  send.mockImplementation(async (_,init)=>response(JSON.parse(String(init?.body)).p_kind));
  vi.stubGlobal('fetch',send);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  expect(sql).not.toHaveBeenCalled();
});

it('does not watch legacy, warehouse, support or mixed-user scopes', async () => {
  const {lists,lease,callbacks} = reader();
  for (const p of [{...profile,role:'super_admin'},{...profile,role:'magasinier'},
    {...profile,organization_id:'other'},{...profile,id:'other'}])
    expect(watchPlanLists(lists,p,profile.id,lease,callbacks)).toBeNull();
  const off = createWorkspaceVisibleSync(true,sql);
  expect(watchPlanLists(off,profile,profile.id,lease,callbacks)).toBeNull();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(send).not.toHaveBeenCalled();
});

it('refreshes only the two V3 lists, sharing the initial revision map and filtering deleted plans', async () => {
  const {lists,lease,watch,callbacks} = mount();
  await lists.read('reserves',profile,profile.id,lease,{order:'created_at'},sql,()=>{});
  send.mockImplementation(async (_,init)=>{
    const {p_kind} = JSON.parse(String(init?.body));
    return response(p_kind,p_kind==='reserves' ? null : {...row(p_kind),deleted_at:'removed'});
  });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(send).toHaveBeenCalledTimes(3);
  expect(post(1)).toEqual({p_kind:'reserves',p_owner:'tester',p_org:'pilot',p_known:{reserves:'1/1/(1,1)'}});
  expect(post(2).p_kind).toBe('site_plans');
  for (const [url,init] of send.mock.calls) {
    expect(url).toBe('/api/plan-sync');
    expect(init).toMatchObject({method:'POST',credentials:'omit',cache:'no-store',redirect:'error'});
  }
  expect(callbacks.publish).toHaveBeenCalledWith([row('reserves')],[]);
  watch.stop();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(send).toHaveBeenCalledTimes(3);
});

it('skips hidden, offline and foreground PDF transfers and coalesces overlapping wake events', async () => {
  const {watch} = mount();
  Object.assign(document,{hidden:true});
  await vi.advanceTimersByTimeAsync(60_000);
  Object.assign(document,{hidden:false});
  Object.assign(navigator,{onLine:false});
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(60_000);
  Object.assign(navigator,{onLine:true});
  const pdf = deferred<void>();
  const displayed = foregroundRead(()=>pdf.promise);
  window.dispatchEvent(new Event('online'));
  window.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(200);
  expect(send).not.toHaveBeenCalled();
  pdf.resolve();
  await displayed;
  await vi.advanceTimersByTimeAsync(20);
  expect(send).toHaveBeenCalledTimes(2);
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(20);
  expect(send).toHaveBeenCalledTimes(2);
  watch.stop();
});

it('ignores a stale pair and revalidates once if an operation is published during a read', async () => {
  const {watch,callbacks} = mount();
  const slow = deferred<Response>();
  send.mockImplementationOnce(()=>slow.promise);
  const first = watch.refresh();
  await vi.advanceTimersByTimeAsync(10);
  const next = watch.refresh();
  void watch.refresh();
  slow.resolve(response('reserves',{...row('reserves'),title:'old'}));
  await Promise.all([first,next]);
  expect(send).toHaveBeenCalledTimes(4);
  expect(callbacks.publish).toHaveBeenCalledTimes(1);
  expect(callbacks.publish).toHaveBeenCalledWith([row('reserves')],[row('site_plans')]);
  watch.stop();
});

it.each(['account','load','unmount'])('cancels the older pair on %s and ignores a late refusal', async event => {
  const {auth,watch,callbacks} = mount();
  const slow = deferred<Response>();
  send.mockImplementationOnce(()=>slow.promise);
  const running = watch.refresh();
  await vi.advanceTimersByTimeAsync(1);
  if (event === 'account') auth.setAuthenticatedUser('other');
  else if (event === 'load') auth.begin(profile.id);
  else watch.stop();
  expect(send.mock.calls[0][1]?.signal?.aborted).toBe(true);
  slow.resolve(new Response(null,{status:403}));
  await running;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(callbacks.denied).not.toHaveBeenCalled();
  expect(callbacks.publish).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(2);
});

it('never masks a refusal with another list outage and stops until a fresh authorized load', async () => {
  const {watch,callbacks} = mount();
  send.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(new Response(null,{status:403}));
  await watch.refresh();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(callbacks.denied).toHaveBeenCalledTimes(1);
  expect(callbacks.publish).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(2);
});

it('never publishes a half pair or falls back to SQL on a transient error', async () => {
  const {watch,callbacks} = mount();
  send.mockResolvedValueOnce(new Response(null,{status:503}));
  await watch.refresh();
  expect(callbacks.denied).not.toHaveBeenCalled();
  expect(callbacks.publish).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(callbacks.publish).toHaveBeenCalledTimes(1);
  watch.stop();
});

it('subscribes to legacy reserves only outside the pilot, retaining messages and inventory', () => {
  const start = page.lastIndexOf('  useEffect(() => {',page.indexOf('const warehouseChannel ='));
  const end = page.indexOf('  useEffect(() => {',start+1);
  const effect = transpileModule(page.slice(start,end),{compilerOptions:{target:ScriptTarget.ES2022}}).outputText;
  const {lists} = reader();
  for (const org of ['pilot','legacy']) {
    const tables:string[] = [];
    const chain = { on(_type:string,options:{table:string}) { tables.push(options.table); return chain; },subscribe(){return chain;} };
    runInNewContext(effect,{useEffect:(fn:()=>void)=>fn(),session,profile:{...profile,organization_id:org},
      visibleLists:lists,supabaseBrowser:{channel:()=>chain}});
    expect(tables).toEqual(['messages',...(org==='pilot'?[]:['reserves']),'inventory_products','inventory_movements']);
  }
});

it('applies the workspace company filter, preserves snapshots’ original age and discards them on loss of rights', async () => {
  const start = page.indexOf('  useEffect(() => {\n    if (!planListLease');
  const end = page.indexOf('  // Persistance du suivi',start);
  const effect = transpileModule(page.slice(start,end),{compilerOptions:{target:ScriptTarget.ES2022}}).outputText;
  const {lists,lease} = reader();
  const data = {companies:[],sitePlans:[row('site_plans')],reserves:[],deletedReserves:[],photos:[]};
  const workspaceSnapshotRef = {current:{profile,data}};
  const write = vi.fn(),clear = vi.fn(),notice = vi.fn();
  const marker = {current:null as ReturnType<typeof watchPlanLists>};
  const noop = () => {};
  runInNewContext(effect,{
    useEffect:(fn:()=>void)=>fn(),profile,authUser:session.user,planListLease:lease,actionOwner:'test',statusOwner:{current:'test'},
    authUserIdRef:{current:profile.id},visibleLists:lists,watchPlanLists,planWatcher:marker,sameWorkspaceAuthority,
    workspaceSnapshotRef,visibleReservesForProfile:(rows:any[])=>rows.filter(r=>r.id!=='restricted'),isReserveDeleted:(r:any)=>!!r.deleted_at,
    lostVisibleRows,samePlanRows,realtimeEventRef:{current:notice},setData:(f:(value:unknown)=>typeof data)=>{workspaceSnapshotRef.current.data=f(workspaceSnapshotRef.current.data);},
    setPlanListLease:noop,setSelectedReserveId:noop,setSelectedPlanId:noop,setPageAction:noop,setLoadedTables:noop,setFailedLoadTables:noop,
    clearWorkspaceSnapshot:clear,writeWorkspaceSnapshot:write,readWorkspaceSnapshot:async()=>({savedAt:5,snapshot:{profile,workspace:{tasks:[]}}}),
  });
  send.mockResolvedValueOnce(Response.json({owner:profile.id,org:'pilot',kind:'reserves',count:3,items:[
    ['added','1/2/(3,4)',row('added')],['trash','1/2/(3,5)',{...row('trash'),deleted_at:'yesterday'}],
    ['restricted','1/2/(3,6)',row('restricted')],
  ]}));
  await marker.current!.refresh();
  await lists.store(async()=>{});
  expect(workspaceSnapshotRef.current.data.reserves).toEqual([row('added')]);
  expect(workspaceSnapshotRef.current.data.deletedReserves).toHaveLength(1);
  expect(workspaceSnapshotRef.current.data.sitePlans).toBe(data.sitePlans);
  expect(notice).toHaveBeenCalledWith('reserve',row('added'));
  expect(write).toHaveBeenCalledWith(profile.id,{profile,workspace:{tasks:[],reserves:[row('added')],sitePlans:data.sitePlans}},5);
  send.mockResolvedValueOnce(new Response(null,{status:401}));
  await marker.current!.refresh();
  await lists.store(async()=>{});
  expect(clear).toHaveBeenCalledWith(profile.id);
  expect(workspaceSnapshotRef.current.data).toMatchObject({reserves:[],sitePlans:[],deletedReserves:[]});
});
