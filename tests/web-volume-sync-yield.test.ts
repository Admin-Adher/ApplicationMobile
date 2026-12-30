import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorkspaceReadQueue, duringSplitGrant } from '../vercel-app/lib/progressive-workspace-load';

function deferred() {
  let finish!: (value: string) => void;
  const task = new Promise<string>(resolve => { finish = resolve; });
  return { task, finish };
}
const plans = (table: string) => table === 'site_plans' ? 10 : 0;

describe('live workspace refresh during a split grant', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('lets the active transfer finish and resumes the queue immediately after the grant', async () => {
    const queue = createWorkspaceReadQueue(plans, 4, true, true);
    const active = deferred(), access = deferred();
    const first = queue.run('site_plans', () => active.task);
    const lots = vi.fn(async () => 'lots');
    const next = queue.run('lots', lots);
    await vi.advanceTimersByTimeAsync(0);
    const grant = duringSplitGrant(() => access.task);
    active.finish('plans');
    await expect(first).resolves.toBe('plans');
    await vi.advanceTimersByTimeAsync(100);
    expect(lots).not.toHaveBeenCalled();
    access.finish('authorized');
    await expect(grant).resolves.toBe('authorized');
    await expect(next).resolves.toBe('lots');
    expect(lots).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never extends the 2500 ms window on overlapping or late clicks', async () => {
    const queue = createWorkspaceReadQueue(plans, 4, true, true);
    const a = deferred(), b = deferred();
    const first = duringSplitGrant(() => a.task);
    const lots = vi.fn(async () => 'fresh');
    const refresh = queue.run('lots', lots);
    await vi.advanceTimersByTimeAsync(2000);
    const second = duringSplitGrant(() => b.task);
    a.finish('first');
    await first;
    await vi.advanceTimersByTimeAsync(499);
    expect(lots).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(refresh).resolves.toBe('fresh');
    const third = duringSplitGrant(() => b.task);
    await vi.advanceTimersByTimeAsync(0);
    await expect(queue.run('companies', lots)).resolves.toBe('fresh');
    b.finish('second');
    await Promise.all([second, third]);
    expect(lots).toHaveBeenCalledTimes(2);
  });

  it('releases pending reads on cancellation and propagates the original error', async () => {
    const queue = createWorkspaceReadQueue(plans, 4, true, true);
    const controller = new AbortController();
    const grant = duringSplitGrant(() => new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
    }));
    const read = vi.fn(async () => 'ok');
    const refresh = queue.run('site_plans', read);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).not.toHaveBeenCalled();
    controller.abort();
    await expect(grant).rejects.toBe(controller.signal.reason);
    await expect(refresh).resolves.toBe('ok');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('also releases the window on synchronous exceptions and rejected promises', async () => {
    const failure = new Error('denied');
    await expect(duringSplitGrant(() => { throw failure; })).rejects.toBe(failure);
    await expect(duringSplitGrant(async () => { throw failure; })).rejects.toBe(failure);
    const queue = createWorkspaceReadQueue(plans, 4, true, true);
    await expect(queue.run('site_plans', async () => 1)).resolves.toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([[false, true], [true, false], [false, false]])('does not delay ready=%s live=%s', async (ready, live) => {
    const access = deferred();
    const grant = duringSplitGrant(() => access.task);
    const queue = createWorkspaceReadQueue(plans, 4, ready, live);
    await expect(queue.run('site_plans', async () => true)).resolves.toBe(true);
    access.finish('done');
    await grant;
  });

  it('rechecks priority immediately on changing tabs', async () => {
    let viewingPlans = true;
    const queue = createWorkspaceReadQueue(table => viewingPlans ? plans(table) : 0, 4, true, true);
    const access = deferred();
    const grant = duringSplitGrant(() => access.task);
    const read = vi.fn(async () => 'ready');
    const result = queue.run('lots', read);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).not.toHaveBeenCalled();
    viewingPlans = false;
    queue.pump();
    await expect(result).resolves.toBe('ready');
    access.finish('done');
    await grant;
    expect(read).toHaveBeenCalledOnce();
  });
});
