import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { beginReaderTurn, foregroundRead, pendingForegroundRead, waitForInspectionCatalog } from '../vercel-app/lib/plan-read-priority';
import { readWorkspacePages } from '../vercel-app/lib/workspace-pages';

describe('reading and comparing during workspace refresh', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('lets the first page start immediately, then shares a bounded pause across A and B', async () => {
    const rows = Array.from({length: 601}, (_,id) => ({id}));
    const starts: number[] = [];
    const a=beginReaderTurn();
    let b: ReturnType<typeof beginReaderTurn> | undefined;
    const result = readWorkspacePages('reserves', async (_signal,from,to)=>{
      starts.push(from);
      if (from===199) {
        b=beginReaderTurn();
        b.ready();
      }
      return {data:rows.slice(from,to+1),error:null};
    });
    try {
      await vi.advanceTimersByTimeAsync(500);
      expect(starts).toEqual([0]);
      a.ready();
      await vi.advanceTimersByTimeAsync(2_500);
      expect(starts).toEqual([0,199]);
      await vi.advanceTimersByTimeAsync(2_499);
      expect(starts).toEqual([0,199]);
      await vi.advanceTimersByTimeAsync(1);
      expect(await result).toEqual(rows);
      expect(starts).toEqual([0,199,399,599]);
      expect(pendingForegroundRead()).toBeUndefined();
    } finally { a.close(); b?.close(); }
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps waiting for a real comparison on closing a picker and releases a stalled burst', async () => {
    const picker=beginReaderTurn();
    picker.ready();
    let done!:()=>void;
    const job=foregroundRead(()=>new Promise<void>(resolve=>{done=resolve;}));
    picker.close();
    picker.close();
    await vi.advanceTimersByTimeAsync(7_999);
    expect(pendingForegroundRead()).toBeDefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(pendingForegroundRead()).toBeUndefined();
    done();
    await job;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never sends a hidden list mid-comparison and drops it when the plan changes',async()=>{
    const page=beginReaderTurn(), picker=beginReaderTurn();
    page.ready(); picker.ready();
    const current=new AbortController(), old=new AbortController();
    const started=vi.fn();
    const read=async(signal:AbortSignal)=>{
      await waitForInspectionCatalog(signal,false);
      if(!signal.aborted) started();
    };
    try {
      const a=read(old.signal), b=read(current.signal);
      await vi.advanceTimersByTimeAsync(12000);
      expect(pendingForegroundRead()).toBeUndefined();
      old.abort();
      await a;
      picker.close(); picker.close();
      await vi.advanceTimersByTimeAsync(1000);
      expect(started).not.toHaveBeenCalled();
      page.close();
      await b;
      expect(started).toHaveBeenCalledOnce();
    } finally { page.close(); picker.close(); }
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps local video resumes immediate, drops abandoned plans and resumes other catalogs on close',async()=>{
    const viewer=beginReaderTurn();
    const current=new AbortController(), old=new AbortController();
    const started=vi.fn();
    const probe=async(signal:AbortSignal,local=false)=>{
      await waitForInspectionCatalog(signal,local);
      if(!signal.aborted) started();
    };
    try {
      const first=probe(old.signal), active=probe(current.signal);
      await probe(current.signal,true);
      expect(started).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(300);
      old.abort();
      await first;
      await vi.advanceTimersByTimeAsync(800);
      expect(started).toHaveBeenCalledOnce();
      viewer.close();
      await active;
      expect(started).toHaveBeenCalledTimes(2);
    } finally { viewer.close(); }
    expect(vi.getTimerCount()).toBe(0);
  });
});
