import { afterEach, describe, expect, it, vi } from 'vitest';
import { readWorkspacePages, workspaceReadDeadline } from '../vercel-app/lib/workspace-pages';
import { createAuthScopedLoadGuard } from '../vercel-app/lib/auth-load-guard';
import { publishWhenCurrent } from '../vercel-app/lib/progressive-workspace-load';

afterEach(() => vi.useRealTimers());

const rows = Array.from({ length: 2167 }, (_, id) => ({ id: String(id) }));
const read = async (_signal: AbortSignal, from: number, to: number) =>
  ({ data: rows.slice(from, to + 1), error: null });

describe('workspace paging', () => {
  it('keeps the complete sorted table, including an exact page boundary', async () => {
    for (const n of [0, 1, 200, 201, 892, 1000, 2167]) {
      const expected = rows.slice(0, n);
      const query = vi.fn(async (_signal: AbortSignal, from: number, to: number) =>
        ({ data: expected.slice(from, to + 1), error: null }));
      expect(await readWorkspacePages('reserves', query)).toEqual(expected);
      expect(Math.max(...query.mock.calls.map(([, start, end]) => end - start + 1))).toBeLessThanOrEqual(201);
    }
    const query = vi.fn(read);
    expect(await readWorkspacePages('messages', query, {limit: 800})).toEqual(rows.slice(0, 800));
    expect(query).toHaveBeenCalledTimes(4);
    expect(await readWorkspacePages('companies', read)).toEqual(rows);
  });
  it('retries only the failed range with a smaller payload, without losing the next page', async () => {
    vi.useFakeTimers();
    const attempts: number[][] = [];
    const result = readWorkspacePages('photos', async (signal, from, to) => {
      attempts.push([from, to]);
      if (attempts.length === 2) await new Promise(() => {});
      return read(signal, from, to);
    }, { limit: 500 });
    await vi.advanceTimersByTimeAsync(12_000);
    expect(await result).toEqual(rows.slice(0, 500));
    expect(attempts).toEqual([[0,199],[199,399],[199,299],[299,399],[399,499]]);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('discards an unstable page or a denied read instead of returning a partial snapshot', async () => {
    const changed = vi.fn(async (signal: AbortSignal, from: number, to: number) =>
      read(signal, from === 0 ? 0 : from + 1, to));
    await expect(readWorkspacePages('reserves', changed)).rejects.toThrow('modifiées');
    const denied = vi.fn(async (signal: AbortSignal, from: number, to: number) =>
      from ? {data:null, error:{code:'42501'},status:403} : read(signal, from, to));
    await expect(readWorkspacePages('photos', denied)).rejects.toMatchObject({code:'42501'});
    expect(denied).toHaveBeenCalledTimes(2);
  });
  it('does not publish an in-flight table after an account switch', async () => {
    const guard = createAuthScopedLoadGuard(); guard.setAuthenticatedUser('a');
    const lease = guard.begin('a');
    const publish = vi.fn();
    const result = readWorkspacePages('reserves', read, {
      signal: lease.signal,
      onProgress: () => guard.setAuthenticatedUser('b'),
    });
    await expect(publishWhenCurrent(result,lease,publish)).rejects.toMatchObject({name:'AbortError'});
    expect(publish).not.toHaveBeenCalled();
  });
  it('protects progress while bounding stalls, total time and cleared timers', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const guard = workspaceReadDeadline(cancel);
    await vi.advanceTimersByTimeAsync(25_000); guard.progress();
    await vi.advanceTimersByTimeAsync(39_999); expect(cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(cancel).toHaveBeenCalledTimes(1);
    guard.progress(); expect(vi.getTimerCount()).toBe(0);
    const busy = workspaceReadDeadline(cancel);
    for (let n=0;n<6;n++) { await vi.advanceTimersByTimeAsync(20_000); busy.progress(); }
    expect(cancel).toHaveBeenCalledTimes(2);
    const ended = workspaceReadDeadline(cancel); ended.stop(); ended.progress();
    expect(vi.getTimerCount()).toBe(0);
  });
});
