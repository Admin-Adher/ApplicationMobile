import { afterEach, expect, it, vi } from 'vitest';
import { deferInspectionProbe } from '../lib/inspectionReload';
import { pendingPlanRead, startPlanRead } from '../lib/planReadPriority';

afterEach(() => { vi.useRealTimers(); });

it('skips abandoned plans and checks the settled one once', async () => {
  vi.useFakeTimers();
  const run = vi.fn();
  const abandoned = deferInspectionProbe(run, pendingPlanRead);
  await vi.advanceTimersByTimeAsync(200);
  abandoned.cancel();
  deferInspectionProbe(run, pendingPlanRead);
  await vi.advanceTimersByTimeAsync(249);
  expect(run).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(run).toHaveBeenCalledTimes(1);
});

it('cancels the hidden check even after the timer joined a pending plan', async () => {
  vi.useFakeTimers();
  const finish = startPlanRead();
  const run = vi.fn();
  const probe = deferInspectionProbe(run, pendingPlanRead);
  await vi.advanceTimersByTimeAsync(300);
  probe.cancel();
  finish();
  await Promise.resolve();
  expect(run).not.toHaveBeenCalled();
});

it('immediately rechecks cached access during the grace period or a priority wait', async () => {
  vi.useFakeTimers();
  for (const ms of [50, 400]) {
    const finish = startPlanRead();
    const run = vi.fn();
    const probe = deferInspectionProbe(run, pendingPlanRead);
    await vi.advanceTimersByTimeAsync(ms);
    probe.flush();
    expect(run).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(300);
    expect(run).toHaveBeenCalledTimes(1);
  }
});

it('does not follow a second plan group beyond the five second cap', async () => {
  vi.useFakeTimers();
  const finish = startPlanRead();
  const run = vi.fn();
  deferInspectionProbe(run, pendingPlanRead);
  await vi.advanceTimersByTimeAsync(4999);
  expect(run).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(run).toHaveBeenCalledTimes(1);
  finish();
});
