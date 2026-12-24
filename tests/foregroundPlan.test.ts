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
