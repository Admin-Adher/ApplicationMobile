import { afterEach, describe, expect, it, vi } from 'vitest';
import { foregroundRead, pendingForegroundRead } from '../vercel-app/lib/plan-read-priority';
import { createWorkspaceReadQueue } from '../vercel-app/lib/progressive-workspace-load';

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
