import { afterEach, describe, expect, it, vi } from 'vitest';
import { foregroundRead, pendingForegroundRead } from '../vercel-app/lib/plan-read-priority';
import { createWorkspaceReadQueue, workspaceTablesForTab } from '../vercel-app/lib/progressive-workspace-load';

function deferred() {
  let release!: () => void;
  const job = foregroundRead(() => new Promise<void>(resolve => { release = resolve; }));
  return { job, release };
}

describe('cold plan priority', () => {
  afterEach(() => vi.useRealTimers());
  it('lets reservations and a newly opened tab proceed, then resumes unrelated reads', async () => {
    const plan = deferred(), compare = deferred();
    let tab = 'plans';
    const queue = createWorkspaceReadQueue(name => name === tab ? 10 : name === 'reserves' ? 5 : 0);
    const order: string[] = [];
    const read = (name:string) => queue.run(name, async () => { order.push(name); });
    const usage = read('storage_usage'), next = read('tasks');
    await read('reserves');
    expect(order).toEqual(['reserves']);
    tab='tasks';
    queue.pump();
    await next;
    plan.release();
    await plan.job;
    expect(order).toEqual(['reserves','tasks']);
    compare.release();
    await Promise.all([compare.job, usage]);
    expect(order).toEqual(['reserves','tasks','storage_usage']);
  });
  it('bounds priority even on a stuck request and releases the next burst on failure', async () => {
    vi.useFakeTimers();
    const plan=deferred();
    expect(pendingForegroundRead()).toBeDefined();
    await vi.advanceTimersByTimeAsync(8000);
    expect(pendingForegroundRead()).toBeUndefined();
    plan.release();
    await plan.job;
    await expect(foregroundRead(async () => { throw Error('denied'); })).rejects.toThrow('denied');
    expect(pendingForegroundRead()).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});

it('paces nonessential sync on slow plans without blocking a new tab', async () => {
  vi.useFakeTimers();
  try {
    let current='site_plans';
    const queue=createWorkspaceReadQueue(name => name===current ? 10 : 0,2);
    const order:string[]=[];
    const read=(name:string)=>queue.run(name,async()=>{
      order.push(name);
      await new Promise(done=>setTimeout(done,1000));
    });
    const jobs=[read('site_plans'),read('site_plans'),read('documents'),read('messages'),read('tasks')];
    await vi.advanceTimersByTimeAsync(1100);
    expect(order).toEqual(['site_plans','site_plans','documents']);
    current='tasks';
    queue.pump();
    await vi.advanceTimersByTimeAsync(1);
    expect(order.at(-1)).toBe('tasks');
    await vi.runAllTimersAsync();
    await Promise.all(jobs);
    expect(order.at(-1)).toBe('messages');
  } finally { vi.useRealTimers(); }
});

describe('web workspace refresh with Plans already loaded', () => {
  afterEach(() => vi.useRealTimers());
  const dependencies = ['chantiers','reserves','site_plans','companies','lots'];
  const priority = (name:string) => dependencies.includes(name) ? 10 : 0;

  it('finishes the active read but yields even high priority refreshes to the drawing', async () => {
    vi.useFakeTimers();
    const queue = createWorkspaceReadQueue(priority, 4, true);
    const starts: string[] = [];
    const tables = [...dependencies,'photos','messages'];
    const jobs = tables.map(name => queue.run(name, async () => {
      starts.push(name);
      await new Promise(done => setTimeout(done, 100));
    }));
    await vi.advanceTimersByTimeAsync(50);
    expect(starts).toEqual(['chantiers']);
    const plan = deferred();
    await vi.advanceTimersByTimeAsync(1000);
    expect(starts).toEqual(['chantiers']);
    plan.release();
    await plan.job;
    await vi.advanceTimersByTimeAsync(1);
    expect(starts).toEqual(['chantiers','reserves']);
    await vi.runAllTimersAsync();
    await Promise.all(jobs);
    expect(starts).toEqual(tables);
  });

  it('restores all four slots as soon as the user navigates to another tab', async () => {
    vi.useFakeTimers();
    let plans = true;
    const dashboard = ['reserves','companies','tasks','incidents','visites'];
    const queue = createWorkspaceReadQueue(name => plans ? priority(name) : dashboard.includes(name) ? 10 : 0, 4, true);
    const plan = deferred();
    const starts:string[] = [];
    const jobs = dashboard.map(name => queue.run(name, async () => {
      starts.push(name);
      await new Promise(done => setTimeout(done, 100));
    }));
    await vi.advanceTimersByTimeAsync(10);
    expect(starts).toEqual([]);
    plans = false;
    queue.pump();
    expect(starts).toEqual(dashboard.slice(0,4));
    plan.release();
    await plan.job;
    await vi.runAllTimersAsync();
    await Promise.all(jobs);
    expect(starts).toEqual(dashboard);
  });

  it('keeps cold loads immediate and bounds a stuck foreground pause for refreshes', async () => {
    vi.useFakeTimers();
    const plan = deferred();
    const cold = vi.fn(async () => {});
    const refresh = vi.fn(async () => {});
    const initial = createWorkspaceReadQueue(priority).run('site_plans', cold);
    const later = createWorkspaceReadQueue(priority, 4, true).run('reserves', refresh);
    await vi.advanceTimersByTimeAsync(7999);
    expect(cold).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledOnce();
    plan.release();
    await Promise.all([plan.job,initial,later]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('restoring the selected drawing on a cold workspace', () => {
  afterEach(() => vi.useRealTimers());
  const priority = (name: string) => workspaceTablesForTab('plans').includes(name) ? 10 : 0;
  const live = ['chantiers', 'site_plans'];

  it('starts both live reads first even with tied priorities and waits 160 ms after the slower one', async () => {
    vi.useFakeTimers();
    const queue = createWorkspaceReadQueue(priority, 4, false, true);
    const order: string[] = [];
    const jobs = ['reserves', 'chantiers', 'companies', 'site_plans', 'lots'].map(name =>
      queue.run(name, async () => {
        order.push(name);
        if (live.includes(name)) await new Promise(done => setTimeout(done, name === 'chantiers' ? 220 : 40));
      }));
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(live);
    await vi.advanceTimersByTimeAsync(379);
    expect(order).toEqual(live);
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all(jobs);
    expect(order).toEqual([...live, 'reserves', 'companies', 'lots']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('observes a foreground read started by the mounting reader and resumes immediately after it', async () => {
    vi.useFakeTimers();
    const queue = createWorkspaceReadQueue(priority, 4, false, true);
    const order: string[] = [];
    const jobs = [...live, 'reserves', 'storage_usage'].map(name =>
      queue.run(name, async () => { order.push(name); }));
    await vi.advanceTimersByTimeAsync(120);
    const plan = deferred();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(order).toEqual(live);
    plan.release();
    await plan.job;
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual([...live, 'reserves', 'storage_usage']);
    await Promise.all(jobs);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the document turn when slow identity reads consume the first 4.5 seconds',async()=>{
    vi.useFakeTimers();
    const queue=createWorkspaceReadQueue(priority,4,false,true);
    const issue=vi.fn(async()=>{});
    const jobs=live.map(name=>queue.run(name,async()=>{await new Promise(r=>setTimeout(r,4800));}));
    jobs.push(queue.run('reserves',issue));
    await vi.advanceTimersByTimeAsync(4850);
    const plan=deferred();
    await vi.advanceTimersByTimeAsync(4149);
    expect(issue).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(issue).toHaveBeenCalledOnce();
    plan.release();
    await Promise.all([...jobs,plan.job]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('caps the post-identity pause at 4500 ms without disabling the next foreground turn', async () => {
    vi.useFakeTimers();
    const queue = createWorkspaceReadQueue(priority, 4, false, true);
    const order: string[] = [];
    const read = (name: string) => queue.run(name, async () => { order.push(name); });
    const jobs = [...live, 'reserves', 'storage_usage'].map(read);
    await vi.advanceTimersByTimeAsync(90);
    const plan = deferred();
    await vi.advanceTimersByTimeAsync(4_409);
    expect(order).toEqual(live);
    await vi.advanceTimersByTimeAsync(1);
    const atLimit = [...order];
    plan.release();
    await plan.job;
    expect(atLimit).toEqual([...live, 'reserves', 'storage_usage']);
    await Promise.all(jobs);
    const next = deferred();
    const photo = read('photos');
    await vi.advanceTimersByTimeAsync(100);
    expect(order).not.toContain('photos');
    next.release();
    await Promise.all([photo, next.job]);
    expect(order.at(-1)).toBe('photos');
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([[80, 'analytics'], [500, 'rapports']] as const)('cancels the startup pause at %i ms on switching to %s', async (elapsed, destination) => {
    vi.useFakeTimers();
    let tab = 'plans';
    const queue = createWorkspaceReadQueue(name =>
      tab === 'plans' && live.includes(name) ? 20 :
      workspaceTablesForTab(tab).includes(name) ? 10 : 0, 4, false, true);
    const order: string[] = [];
    const next = workspaceTablesForTab(destination);
    const jobs = [...live, ...next].map(name => queue.run(name, async () => { order.push(name); }));
    const plan = deferred();
    await vi.advanceTimersByTimeAsync(elapsed);
    expect(order).toEqual(live);
    tab = destination;
    queue.pump();
    const switched = [...order];
    plan.release();
    await Promise.all([plan.job, ...jobs]);
    expect(switched).toEqual([...live, ...next]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('foreground priority under slow authorization',()=>{
  afterEach(()=>vi.useRealTimers());
  const priority=(name:string)=>workspaceTablesForTab('plans').includes(name)?10:0;
  it('gives a fresh selection a bounded turn even when the expired request has not settled',async()=>{
    vi.useFakeTimers();
    const old=deferred();
    const first=pendingForegroundRead();
    await vi.advanceTimersByTimeAsync(8000);
    const next=deferred();
    const second=pendingForegroundRead();
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    const sync=vi.fn(async()=>{});
    const pending=createWorkspaceReadQueue(priority,4,true).run('photos',sync);
    old.release();
    await old.job;
    await vi.advanceTimersByTimeAsync(400);
    expect(pendingForegroundRead()).toBe(second);
    expect(sync).not.toHaveBeenCalled();
    next.release();
    await Promise.all([next.job,pending]);
    expect(sync).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each([80,4900])('paces pending dependencies after a stalled plan with %i ms live reads',async(latency)=>{
    vi.useFakeTimers();
    const queue=createWorkspaceReadQueue(priority,4,false,true);
    const started:string[]=[];
    const tables=['chantiers','site_plans','reserves','companies','lots','messages'];
    const jobs=tables.map((name,i)=>queue.run(name,async()=>{
      started.push(name);
      await new Promise(done=>setTimeout(done,i<2?latency:900));
    }));
    await vi.advanceTimersByTimeAsync(latency);
    const plan=deferred();
    await vi.advanceTimersByTimeAsync(Math.min(4500,9000-latency));
    expect(started).toEqual(tables.slice(0,3));
    await vi.advanceTimersByTimeAsync(900);
    expect(started).toEqual(tables.slice(0,4));
    plan.release();
    await plan.job;
    const second=deferred();
    await vi.advanceTimersByTimeAsync(1200);
    expect(started).toEqual(tables.slice(0,4));
    second.release();
    await second.job;
    await vi.runAllTimersAsync();
    await Promise.all(jobs);
    expect(started).toEqual(tables);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('restores full concurrency immediately on an explicit tab change during a slow restore',async()=>{
    vi.useFakeTimers();
    let tab='plans';
    const queue=createWorkspaceReadQueue(name=>workspaceTablesForTab(tab).includes(name)?10:0,4,false,true);
    const started:string[]=[];
    const tables=['chantiers','site_plans','reserves','companies','lots','messages','channels','profiles'];
    const jobs=tables.map(name=>queue.run(name,async()=>{
      started.push(name);
      await new Promise(done=>setTimeout(done,1000));
    }));
    await vi.advanceTimersByTimeAsync(1200);
    expect(started).toEqual(tables.slice(0,3));
    tab='messages';
    queue.pump();
    expect(started.slice(3)).toEqual(['companies','messages','channels']);
    await vi.runAllTimersAsync();
    await Promise.all(jobs);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('switching drawings during a healthy cold sync',()=>{
  afterEach(()=>vi.useRealTimers());
  it('lets a new grant interrupt pending dependencies before the first slow response',async()=>{
    vi.useFakeTimers();
    let tab='plans';
    const queue=createWorkspaceReadQueue(name=>workspaceTablesForTab(tab).includes(name)?10:0,4,false,true);
    const started:string[]=[];
    const tables=['chantiers','site_plans','reserves','companies','lots','messages','channels','profiles','tasks'];
    const jobs=tables.map((name,i)=>queue.run(name,async()=>{
      started.push(name);
      await new Promise(done=>setTimeout(done,i<2?50:250));
    }));
    await vi.advanceTimersByTimeAsync(220);
    expect(started).toEqual(tables.slice(0,4));
    const next=deferred();
    await vi.advanceTimersByTimeAsync(300);
    expect(started).toEqual(tables.slice(0,4));
    next.release();
    await next.job;
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual(tables.slice(0,5));
    tab='messages';
    queue.pump();
    expect(started).toEqual(tables.slice(0,8));
    await vi.runAllTimersAsync();
    await Promise.all(jobs);
    expect(started).toEqual(tables);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('other modules during a plan opening',()=>{
  afterEach(()=>vi.useRealTimers());
  it('reserves the next slot for a drawing during a burst of fast background tables',async()=>{
    vi.useFakeTimers();
    let tab='plans';
    const queue=createWorkspaceReadQueue(name=>workspaceTablesForTab(tab).includes(name)?10:0,4,true);
    const order:string[]=[];
    const tables=['documents','photos','messages','channels','tasks','profiles'];
    const jobs=tables.map(name=>queue.run(name,async()=>{order.push(name);}));
    await vi.advanceTimersByTimeAsync(280);
    expect(order).toEqual(['documents']);
    const plan=deferred();
    await vi.advanceTimersByTimeAsync(500);
    expect(order).toEqual(['documents']);
    plan.release();
    await plan.job;
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(['documents','photos']);
    tab='messages';
    queue.pump();
    expect(order).toEqual(['documents','photos','messages','channels','profiles','tasks']);
    await Promise.all(jobs);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('never waits beyond the spacing budget and runs each background task once',async()=>{
    vi.useFakeTimers();
    const queue=createWorkspaceReadQueue(name=>name==='site_plans'?10:0,4,true);
    const started=Date.now();
    const work=vi.fn(async()=>{});
    const jobs=Array.from({length:30},(_,i)=>queue.run('optional-'+i,work));
    await vi.runAllTimersAsync();
    await Promise.all(jobs);
    expect(work).toHaveBeenCalledTimes(30);
    expect(Date.now()-started).toBe(4000);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('starts the next background task immediately after a slow one, with no overlap',async()=>{
    vi.useFakeTimers();
    const queue=createWorkspaceReadQueue(name=>name==='site_plans'?10:0,4,false,true);
    const order:string[]=[];
    const jobs=['chantiers','site_plans','documents','photos'].map(name=>queue.run(name,async()=>{
      order.push(name);
      if(name==='documents')await new Promise(resolve=>setTimeout(resolve,700));
    }));
    await vi.advanceTimersByTimeAsync(859);
    expect(order).toEqual(['chantiers','site_plans','documents']);
    await vi.advanceTimersByTimeAsync(1);
    expect(order.at(-1)).toBe('photos');
    await Promise.all(jobs);
  });
});
