import { describe, expect, it } from 'vitest';
import { beginPlanChoice, planWarmup, startPlanRead } from '../lib/planReadPriority';

describe('Background plan warm-up', () => {
  it('lets the parent install the media owner before an idle warm-up', async () => {
    let owner: string | null = null;
    const warmup = planWarmup('a', () => owner);
    const calls: string[] = [];
    const idle = warmup.run(async () => calls.push('links'));
    owner = 'a';
    await idle;
    expect(calls).toEqual(['links']);
  });

  it('defers signing and download until overlapping readers and picker finish', async () => {
    const warmup = planWarmup('a', () => 'a');
    const events: string[] = [];
    const endPicker = beginPlanChoice();
    const links = warmup.run(async () => events.push('links'));
    await Promise.resolve();
    const endA = startPlanRead();
    const endB = startPlanRead();
    const pdf = warmup.run(async () => events.push('active'));
    endPicker();
    endA();
    await Promise.resolve();
    expect(events).toEqual([]);
    endB();
    await Promise.all([links, pdf]);
    expect(events).toEqual(['links', 'active']);
  });

  it('checks again before neighbours without interrupting an active copy', async () => {
    const warmup = planWarmup('a', () => 'a');
    const events: string[] = [];
    let complete!: () => void;
    const transfer = new Promise<void>(resolve => { complete = resolve; });
    const copy = warmup.run(async () => {
      events.push('start');
      await transfer;
      events.push('done');
    });
    await Promise.resolve();
    const release = startPlanRead();
    complete();
    await copy;
    const neighbour = warmup.run(async () => events.push('next'));
    await Promise.resolve();
    expect(events).toEqual(['start', 'done']);
    release();
    await neighbour;
    expect(events).toEqual(['start', 'done', 'next']);
  });

  it('drops scheduled work after project cleanup or account change', async () => {
    const endRead = startPlanRead();
    let owner = 'a';
    const previousProject = planWarmup('a', () => 'a');
    const previousAccount = planWarmup('a', () => owner);
    const events: string[] = [];
    const links = previousProject.run(async () => events.push('old project'));
    const pdf = previousAccount.run(async () => events.push('old account'));
    await Promise.resolve();
    previousProject.cancel();
    owner = 'b';
    const next = planWarmup('b', () => owner).run(async () => events.push('new account'));
    endRead();
    await Promise.all([links, pdf, next]);
    expect(previousProject.cancelled).toBe(true);
    expect(previousAccount.active()).toBe(false);
    expect(events).toEqual(['new account']);
  });

  it('waits for one reader group and cannot starve the offline queue', async () => {
    const warmup = planWarmup('a', () => 'a');
    const events: string[] = [];
    const first = startPlanRead();
    const queued = warmup.run(async () => events.push('links'));
    await Promise.resolve();
    first();
    const second = startPlanRead();
    try {
      await queued;
      expect(events).toEqual(['links']);
    } finally {
      second();
    }
  });
});
