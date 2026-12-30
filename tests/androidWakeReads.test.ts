import { describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { refreshInBackground, refreshOnAndroidWake } from '../lib/backgroundReads';
import { startPlanRead } from '../lib/planReadPriority';
import {
  createResumeClock, refetchOnAndroidFocus, STARTUP_BLOCKING_QUERY_KEYS,
} from '../lib/startupQueries';

function gate() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { wait, open };
}

const keys = STARTUP_BLOCKING_QUERY_KEYS;
const live = () => true;
function observed(read: (i: number) => Promise<number>, disabled = -1) {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  const stop = [...keys, ['photos']].map((queryKey, index) =>
    new QueryObserver(client, {
      queryKey, initialData: 0, staleTime: Infinity, enabled: index !== disabled,
      queryFn: () => read(index),
    }).subscribe(() => {}),
  );
  return { client, close() { stop.forEach(unsubscribe => unsubscribe()); client.clear(); } };
}

describe('Android foreground reads', () => {
  it('only hands a real return from sleep to the startup group', () => {
    const resumed = createResumeClock();
    expect(resumed('active', 1)).toBe(false);
    resumed('inactive', 10);
    expect(resumed('active', 5010)).toBe(false);
    resumed('background', 6000);
    expect(resumed('active', 11001)).toBe(true);
    expect(resumed('active', 12000)).toBe(false);
    const state = { status: 'success', isInvalidated: false, fetchStatus: 'idle' };
    for (const queryKey of keys) {
      expect(refetchOnAndroidFocus(true, { queryKey, state })).toBe(false);
      expect(refetchOnAndroidFocus(false, { queryKey, state })).toBe(true);
      for (const recovery of [{ status: 'error' }, { isInvalidated: true }, { fetchStatus: 'paused' }]) {
        expect(refetchOnAndroidFocus(true, { queryKey, state: { ...state, ...recovery } })).toBe(true);
      }
    }
    expect(refetchOnAndroidFocus(true, { queryKey: ['reserves', 'project'], state })).toBe(true);
  });

  it('shares all six active requests with recovery, limits new work to two, and reads again later', async () => {
    const hold = gate();
    const seen: number[] = [];
    let active = 0, peak = 0;
    const { client, close } = observed(async i => {
      seen.push(i);
      peak = Math.max(peak, ++active);
      await hold.wait;
      active--;
      return 1;
    });
    try {
      const wake = refreshOnAndroidWake(client, live);
      const recovery = refreshInBackground(client, { predicate: q => q.queryKey[0] !== 'photos' }, live);
      await vi.waitFor(() => expect(active).toBe(2));
      hold.open();
      await Promise.all([wake, recovery]);
      expect(peak).toBe(2);
      expect([...seen].sort()).toEqual([0, 1, 2, 3, 4, 5]);
      await refreshOnAndroidWake(client, live);
      expect(seen).toHaveLength(12);
    } finally { hold.open(); close(); }
  });

  it('keeps one real read running during a drawing and ignores disabled data', async () => {
    const hold = gate(), release = startPlanRead();
    const seen: number[] = [];
    const { client, close } = observed(async i => { seen.push(i); await hold.wait; return 1; }, 5);
    try {
      const wake = refreshOnAndroidWake(client, live);
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      release();
      await vi.waitFor(() => expect(seen).toHaveLength(2));
      hold.open();
      await wake;
      expect([...seen].sort()).toEqual([0, 1, 2, 3, 4]);
    } finally { release(); hold.open(); close(); }
  });

  it('joins a query that finishes before a worker becomes available', async () => {
    const busy = gate(), started = gate();
    const seen: number[] = [];
    const { client, close } = observed(async i => {
      seen.push(i);
      await (i === 5 ? started.wait : busy.wait);
      return 1;
    });
    try {
      const existing = client.refetchQueries({ queryKey: keys[5], exact: true });
      const wake = refreshOnAndroidWake(client, live);
      started.open();
      await existing;
      busy.open();
      await wake;
      expect([...seen].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    } finally { started.open(); busy.open(); close(); }
  });

  it('retires old jobs without delaying a direct reconciliation', async () => {
    const hold = gate();
    const seen: number[] = [];
    let current = true;
    const { client, close } = observed(async i => {
      seen.push(i);
      if (i !== 5) await hold.wait;
      return 1;
    });
    try {
      const wake = refreshOnAndroidWake(client, () => current);
      await vi.waitFor(() => expect(seen).toHaveLength(2));
      current = false;
      await client.refetchQueries({ queryKey: keys[5], exact: true });
      expect(seen).toEqual([0, 1, 5]);
      hold.open();
      await wake;
      expect(seen).toEqual([0, 1, 5]);
    } finally { hold.open(); close(); }
  });
});
