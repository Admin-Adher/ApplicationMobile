import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { it } from 'vitest';
import { createVisibleSync, isVisibleReadDenied, mergeVisiblePlans, visibleLocalRows } from '../lib/visibleSync';
import { createListPool, queuedListGets, listKind } from '../lib/mobileListReads';
import { refetchOnAndroidFocus } from '../lib/startupQueries';

const owner = { id: 'me', role: 'member', organizationId: 'org' };
const active = () => true;
const signal = new AbortController().signal;
const failed = async () => { throw Error('unexpected complete read'); };
function result(items: any[], kind = 'reserves') {
  return { data: { owner: owner.id, kind, org: owner.organizationId, count: items.length, items } };
}
const row = (id: string, version: string) => [id, version, { id, organization_id: 'org', title: version, notes: [1] }];

it('observes inserts, changed rows, ordering, access loss and removals from one snapshot', async () => {
  for (const kind of ['reserves', 'site_plans'] as const) {
    const sync = createVisibleSync(kind);
    const cold = await sync.read(owner, signal, active, async p => {
      assert.deepEqual(Object.keys(p.p_known), []);
      return result([row('a','1'),row('b','2'),row('c','3')],kind);
    }, failed);
    (cold[0] as any).notes.push(9);
    const warm = await sync.read(owner, signal, active, async p => {
      assert.deepEqual({...p.p_known}, {a:'1',b:'2',c:'3'});
      return result([row('d','4'),row('b','5'),['a','1',null]],kind);
    }, failed);
    assert.deepEqual(warm, [row('d','4')[2],row('b','5')[2],row('a','1')[2]]);
    assert.deepEqual(await sync.read(owner, signal, active, async p => {
      assert.ok(!('c' in p.p_known));
      return result([], kind);
    }, failed), []);
  }
});

it('falls back to a complete read on truncation, duplicate IDs, unknown stamps or absent migration', async () => {
  for (const response of [
    result([row('a','x'),row('a','y')]), result([['a','x',null]]),
    { data: { ...result([]).data, count: 1 } }, { data:{fallback:true} },
    { data:null, error:{code:'PGRST202'} },
  ]) {
    const sync = createVisibleSync('reserves');
    assert.deepEqual(await sync.read(owner,signal,active,async()=>response,async()=>[{id:'whole'}]),[{id:'whole'}]);
  }
});

it('fails closed on account changes, cancellation and authorization errors without issuing a second call', async () => {
  const sync = createVisibleSync('reserves');
  await assert.rejects(sync.read(owner,signal,active,async()=>({data:null,error:{code:'42501'}}),failed),{code:'42501'});
  await assert.rejects(sync.read(owner,signal,active,async()=>({data:{...result([]).data,owner:'other'}}),failed),/scope/);
  const controller = new AbortController();
  await assert.rejects(sync.read(owner,controller.signal,active,async()=>{
    controller.abort();
    return result([row('a','1')]);
  },failed),{name:'AbortError'});
  await assert.rejects(sync.read(owner,signal,active,async()=>{
    sync.reset();
    return result([]);
  },failed),{name:'AbortError'});
  await sync.read(owner,signal,active,async()=>result([row('a','1')]),failed);
  await sync.read({...owner},signal,active,async p=>{
    assert.deepEqual(Object.keys(p.p_known),[]);
    return result([]);
  },failed);
});

it('does not resurrect a revoked recent row or an update. A queued offline create remains local',()=>{
  const list = ['known','revoked','new','update'].map(id=>({id,createdAt:new Date().toISOString()}));
  const local = visibleLocalRows('reserves',[list[0]],list,[
    {table:'reserves',op:'rpc',rpc:{fn:'create_reserve_with_photos',args:{p_reserve:{id:'new'}}}},
    {table:'reserves',op:'update',filter:{column:'id',value:'update'}},
  ]);
  assert.deepEqual(local?.map(row=>row.id),['known','new']);
});

it('uses one real native list slot across Plan V2 and normal sync without queuing writes or reader RPCs',async()=>{
  const root='https://unit.invalid', rest=root+'/rest/v1/';
  assert.equal(listKind(rest+'rpc/mobile_sync_visible_v2','POST',root,true),'core');
  assert.equal(listKind(rest+'rpc/mobile_sync_visible_v2','POST',root),undefined);
  assert.equal(listKind(rest+'channel_members','GET',root,true),'other');
  for(const path of ['rpc/plan_open_visible','rpc/plan_compare_visible','rpc/apply_reserve_patch','reserves']){
    assert.equal(listKind(rest+path,'POST',root,true),undefined);
  }
  const pool = createListPool(undefined,true);
  let live=0, peak=0;
  let finish!:()=>void;
  const gate = new Promise<void>(resolve => {finish=resolve;});
  const tasks = Array.from({length:12},(_,i)=>pool(i%2?'core':'other',undefined,async()=>{
    peak=Math.max(peak,++live);
    await gate;
    live--;
  }));
  await Promise.resolve();
  assert.equal(live,1);
  finish();
  await Promise.all(tasks);
  assert.equal(peak,1);
});

it('shares only waiting GETs with the same authorization and range, and gives every reader its own response',async()=>{
  const pool=createListPool(undefined,true), join=queuedListGets();
  const schedule = (task:()=>Promise<Response>)=>pool('other',undefined,task);
  let calls=0;
  const run=(auth:string,range:string)=>join('list',new Headers({authorization:auth,range}),schedule,async()=>{
    calls++;return new Response('body');
  });
  const a=run('one','1'),b=run('one','1'),c=run('two','1'),d=run('two','2');
  await Promise.resolve();
  const e=run('one','1');
  const results=await Promise.all([a,b,c,d,e]);
  assert.deepEqual(await Promise.all(results.map(r=>r.text())),Array(5).fill('body'));
  assert.equal(calls,4);
  await run('one','1');
  assert.equal(calls,5);
});

it('keeps focus recovery for failed, invalidated, paused or unknown queries',()=>{
  const state={status:'success',isInvalidated:false,fetchStatus:'idle'};
  const key={queryKey:['photos'],state};
  assert.equal(refetchOnAndroidFocus(true,key),true);
  assert.equal(refetchOnAndroidFocus(true,key,true),false);
  assert.equal(refetchOnAndroidFocus(true,{queryKey:['other'],state},true),true);
  for (const partial of [{status:'error'},{fetchStatus:'paused'},{isInvalidated:true}]) {
    assert.equal(refetchOnAndroidFocus(true,{...key,state:{...state,...partial}},true),true);
  }
});

it('keeps the manifest under the caller’s RLS and limits it to known tables',()=>{
  const sql=readFileSync('supabase/migrations/20261226143001_mobile_sync_visible_v2.sql','utf8');
  assert.match(sql,/stable security invoker/);
  assert.match(sql,/set row_security = on/);
  assert.match(sql,/auth\.uid\(\) is distinct from p_owner/);
  assert.match(sql,/from public, anon, service_role;/);
  assert.match(sql,/grant execute .* to authenticated;/);
  assert.equal(sql.match(/limit 2001/g)?.length,2);
  assert.doesNotMatch(sql,/security definer|execute format|\b(?:insert|update|delete)\b/i);
});

it('bounds snapshots and returns every row once on an oversized cold response', async () => {
  const sync = createVisibleSync('reserves');
  const body = {id:'one',organization_id:'org',text:'a'.repeat(4 * 1024 * 1024)};
  const cold = await sync.read(owner, signal, active, async()=>result([['one','stamp',body]]), failed);
  assert.equal(cold.length,1);
  assert.equal(cold[0],body);
  const next = await sync.read(owner, signal, active, failed, async()=>[{id:'paged'}]);
  assert.deepEqual(next,[{id:'paged'}]);
});

it('does not let late changes replace the newest list or reappear after access is removed', async () => {
  const sync = createVisibleSync('site_plans');
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const slow = sync.read(owner,signal,active,async()=>{
    await gate;
    return result([row('gone','old')],'site_plans');
  },failed);
  assert.deepEqual(await sync.read(owner,signal,active,async()=>result([],'site_plans'),failed),[]);
  release();
  await assert.rejects(slow,{name:'AbortError'});
  await sync.read(owner,signal,active,async p=>{
    assert.deepEqual(Object.keys(p.p_known),[]);
    return result([],'site_plans');
  },failed);
});

it('never joins an already sent GET, even with an identical URL and headers',async()=>{
  const pool = createListPool(undefined,true);
  const join = queuedListGets();
  let calls = 0;
  let release!:()=>void;
  const gate = new Promise<void>(resolve=>{release=resolve;});
  const read = ()=>join('same',new Headers(),fn=>pool('other',undefined,fn),async()=>{
    const version=++calls;
    await gate;
    return new Response(String(version));
  });
  const first=read();
  await Promise.resolve();
  const next=read();
  release();
  assert.equal(await (await first).text(),'1');
  assert.equal(await (await next).text(),'2');
});

it('keeps unsent plan revisions without restoring an inaccessible parent or its old file',()=>{
  const existing={id:'a',uri:'old',isLatestRevision:false};
  const child={id:'b',uri:'local',isLatestRevision:true};
  const fresh={id:'a',uri:'current',isLatestRevision:true};
  const queue=[{table:'site_plans',op:'rpc' as const,rpc:{
    fn:'create_site_plan_revision_with_reserve_migration',
    args:{p_parent_plan_id:'a',p_new_plan:{id:'b'}},
  }}];
  const local=[existing,child];
  assert.deepEqual(mergeVisiblePlans([fresh],local,queue),[{...fresh,isLatestRevision:false},child]);
  assert.deepEqual(mergeVisiblePlans([],local,queue),[child]);
  assert.deepEqual(mergeVisiblePlans([fresh],local,[{...queue[0],terminal:true}]),[fresh]);
  assert.deepEqual(mergeVisiblePlans([fresh],local,[]),[fresh]);
  assert.equal(fresh.isLatestRevision,true);
  assert.equal(queue.length,1);
});

it('masks server rows after refusal, keeps local creates and drops revision hints until reauthorized',async()=>{
  for (const kind of ['site_plans','reserves'] as const) {
    const sync=createVisibleSync(kind);
    const local=[{id:'server'},{id:'draft'},{id:'edited'}];
    const queue=[
      {table:kind,op:'insert' as const,data:{id:'draft'}},
      {table:kind,op:'update' as const,filter:{column:'id',value:'edited'}},
    ];
    await sync.read(owner,signal,active,async()=>result([row('server','1')],kind),failed);
    await assert.rejects(sync.read(owner,signal,active,async()=>({data:null,error:{code:'PGRST003'}}),failed));
    assert.deepEqual(sync.local(owner.id,local,queue),local);
    await assert.rejects(sync.read(owner,signal,active,async()=>({data:null,error:{code:'42501'}}),failed),isVisibleReadDenied);
    assert.deepEqual(sync.local(owner.id,local,queue),[{id:'draft'}]);
    sync.reset();
    await assert.rejects(sync.read(owner,signal,active,async()=>{throw Error('offline');},failed));
    assert.deepEqual(sync.local(owner.id,local,queue),[{id:'draft'}]);
    await sync.read(owner,signal,active,async p=>{
      assert.deepEqual(Object.keys(p.p_known),[]);
      return result([row('server','2')],kind);
    },failed);
    assert.deepEqual(sync.local(owner.id,local,queue),local);
    await assert.rejects(sync.read(owner,signal,active,async()=>({
      data:{...result([],kind).data,org:'wrong'},
    }),failed),isVisibleReadDenied);
    assert.deepEqual(sync.local(owner.id,local,queue),[{id:'draft'}]);
    assert.equal(queue.length,2);
  }
  assert.equal(isVisibleReadDenied({status:403}),true);
  assert.equal(isVisibleReadDenied({status:503}),false);
  assert.equal(isVisibleReadDenied({code:'PGRST202'}),false);
  assert.equal(isVisibleReadDenied(new Error('Network request failed')),false);
});

it('ignores a late refusal after a newer read already restored access',async()=>{
  const sync=createVisibleSync('reserves');
  let reject!: (reason: unknown) => void;
  const late=sync.read(owner,signal,active,()=>new Promise((_,fail)=>{reject=fail;}),failed);
  const current=await sync.read(owner,signal,active,async()=>result([row('ok','2')]),failed);
  reject({code:'42501'});
  await assert.rejects(late,{name:'AbortError'});
  assert.deepEqual(sync.local(owner.id,current,[]),current);
  await assert.rejects(sync.read(owner,signal,active,async()=>({data:null}),failed),/Empty list response/);
  assert.deepEqual(sync.local(owner.id,current,[]),current);
});

it('yields during a cold sync and discards an interrupted batch before publishing its versions', async () => {
  const sync = createVisibleSync('reserves');
  const controller = new AbortController();
  const items = Array.from({length: 941}, (_,i)=>row(String(i),'x'));
  await assert.rejects(sync.read(owner, controller.signal, active, async ()=>{
    setTimeout(()=>controller.abort(),0);
    return result(items);
  },failed),{name:'AbortError'});
  const cold = await sync.read(owner,signal,active,async p=>{
    assert.equal(Object.keys(p.p_known).length,0);
    return result(items);
  },failed);
  assert.equal(cold.length,items.length);
  let frame = false;
  const warm = await sync.read(owner,signal,active,async p=>{
    assert.equal(Object.keys(p.p_known).length,items.length);
    setTimeout(()=>{frame=true;},0);
    return result(items.map(([id,rev])=>[id,rev,null]));
  },failed);
  assert.equal(frame,true);
  assert.deepEqual(warm,cold);
});
