import {afterEach, describe, expect, it, vi} from 'vitest';
import {pendingForegroundRead} from '../vercel-app/lib/plan-read-priority';
import {beginPlanChoice,stableThumbnail} from '../vercel-app/app/web/plan-reserve-workspace/plan-switch-priority';
import {afterPdfPaint,completedReader,keepSplitChoice} from '../vercel-app/app/web/plan-reserve-workspace/volume-launch';

afterEach(()=>vi.useRealTimers());
describe('Plan selection under load',()=>{
  it.each([true,false])('waits for the last range of the displayed PDF, paint first = %s',paintFirst=>{
    vi.useFakeTimers();
    const active={},previous={},read=vi.fn(),draft=afterPdfPaint<typeof read>(400,fn=>fn());
    draft.update(completedReader(paintFirst,active,paintFirst?null:active,read));
    vi.advanceTimersByTime(600);
    draft.update(completedReader(true,active,previous,read));
    draft.update(completedReader(true,null,null,read));
    expect(read).not.toHaveBeenCalled();
    draft.update(completedReader(true,active,active,read));
    draft.update(completedReader(true,active,active,read));
    expect(read).toHaveBeenCalledTimes(1);
  });
  it('starts on a late paint, once, even if a resize repaints the sheet',()=>{
    vi.useFakeTimers();
    const render=vi.fn(),draft=afterPdfPaint<string>(400,render);
    vi.advanceTimersByTime(1800);
    expect(render).not.toHaveBeenCalled();
    draft.update('loaded'); draft.update('next');
    expect(render).toHaveBeenCalledExactlyOnceWith('loaded');
  });
  it('drops old readers before the grace period expires',()=>{
    vi.useFakeTimers();
    const render=vi.fn(),draft=afterPdfPaint<string>(400,render);
    draft.update('old');draft.update(undefined);
    vi.advanceTimersByTime(500);
    expect(render).not.toHaveBeenCalled();
    draft.update('current');
    expect(render).toHaveBeenCalledExactlyOnceWith('current');
  });
  it('skips the local reconstruction if the server response arrives first',()=>{
    vi.useFakeTimers();
    const render=vi.fn(),draft=afterPdfPaint<string>(400,render);
    draft.update('active');draft.cancel();
    vi.runAllTimers();draft.update('later');
    expect(render).not.toHaveBeenCalled();
  });
  it('uses the last complete paint if it was ready before the timer',()=>{
    vi.useFakeTimers();
    const render=vi.fn(),draft=afterPdfPaint<string>(400,render);
    draft.update('first');draft.update('second');vi.advanceTimersByTime(399);
    expect(render).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(render).toHaveBeenCalledExactlyOnceWith('second');
  });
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
  it('renews priority on typing and scope changes without replacing stable previews',async()=>{
    vi.useFakeTimers();
    const choice=beginPlanChoice(),shown=vi.fn(),row=stableThumbnail(shown);
    row.update(true);
    await vi.advanceTimersByTimeAsync(1200);
    const turn=pendingForegroundRead();
    choice.refresh();
    await vi.advanceTimersByTimeAsync(1000);
    choice.refresh();
    expect(pendingForegroundRead()).toBe(turn);
    await vi.advanceTimersByTimeAsync(1499);
    expect(shown).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(shown).toHaveBeenCalledExactlyOnceWith(true);
    expect(pendingForegroundRead()).toBeUndefined();
    choice.refresh();
    expect(pendingForegroundRead()).toBeDefined();
    expect(shown).toHaveBeenCalledExactlyOnceWith(true);
    choice();row.close();choice.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(pendingForegroundRead()).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('lets a stable row through after a bounded burst and ignores a closed row',async()=>{
    vi.useFakeTimers();
    const choice=beginPlanChoice(),show=vi.fn(),hidden=vi.fn();
    const row=stableThumbnail(show),gone=stableThumbnail(hidden);
    row.update(true);gone.update(true);
    for(let i=1;i<=8;i++){
      await vi.advanceTimersByTimeAsync(750);
      if(i===3)gone.close();
      choice.refresh();
      if(i<6)expect(show).not.toHaveBeenCalled();
      else expect(pendingForegroundRead()).toBeUndefined();
    }
    expect(show).toHaveBeenCalledExactlyOnceWith(true);
    expect(hidden).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1600);
    choice.refresh();
    expect(pendingForegroundRead()).toBeDefined();
    choice();row.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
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
