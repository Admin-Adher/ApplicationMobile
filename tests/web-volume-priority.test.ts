import {afterEach, describe, expect, it, vi} from 'vitest';
import {pendingForegroundRead} from '../vercel-app/lib/plan-read-priority';
import {beginPlanChoice,stableThumbnail} from '../vercel-app/app/web/plan-reserve-workspace/plan-switch-priority';
import {keepSplitChoice} from '../vercel-app/app/web/plan-reserve-workspace/volume-launch';

afterEach(()=>vi.useRealTimers());
describe('Plan selection under load',()=>{
  it('retains the selection during a temporary media failure only for the current sheet',()=>{
    expect(keepSplitChoice(true,true,'error','temporary_failure')).toBe(true);
    expect(keepSplitChoice(true,true,'resolving')).toBe(true);
    expect(keepSplitChoice(true,true,'ready')).toBe(true);
    for (const reason of [undefined,'unavailable','session_required'])
      expect(keepSplitChoice(true,true,'error',reason)).toBe(false);
    expect(keepSplitChoice(false,true,'error','temporary_failure')).toBe(false);
    expect(keepSplitChoice(true,false,'ready')).toBe(false);
  });
  it('releases the queue after a quick choice and when a search stays open',async()=>{
    vi.useFakeTimers();
    const close=beginPlanChoice();
    expect(pendingForegroundRead()).toBeDefined();
    close();
    await vi.advanceTimersByTimeAsync(0);
    expect(pendingForegroundRead()).toBeUndefined();
    const finish=beginPlanChoice();
    await vi.advanceTimersByTimeAsync(1500);
    expect(pendingForegroundRead()).toBeUndefined();
    finish();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('does not queue a thumbnail during scrolling, after selection or on late observer events',()=>{
    vi.useFakeTimers();
    const show=vi.fn(),row=stableThumbnail(show);
    row.update(true); vi.advanceTimersByTime(900);
    row.update(false); vi.advanceTimersByTime(900);
    row.update(true); vi.advanceTimersByTime(900);
    row.close();row.update(true);vi.runAllTimers();
    expect(show).not.toHaveBeenCalledWith(true);
  });
  it('allows visible previews after a stable interval',()=>{
    vi.useFakeTimers();
    const show=vi.fn(),row=stableThumbnail(show);
    row.update(true);vi.advanceTimersByTime(1500);
    expect(show).toHaveBeenCalledWith(true);
    row.update(false);
    expect(show).toHaveBeenLastCalledWith(false);
    row.close();
  });
});
