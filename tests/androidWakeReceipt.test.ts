import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import {
  beginAndroidWake, messageSubscription, wakeMessages, wakeRead, wakeSubscription,
} from '../lib/androidWakeReceipt';

it('keeps the first server sync intact and skips only that exact committed follow-up', async () => {
  const owner = {};
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const keys = [['sitePlans','all'],['chantiers'],['reserves','all'],['photos']];
  const feeds = keys.map(k => wakeSubscription(owner, k));
  feeds.forEach(f => f.status('SUBSCRIBED'));
  const calls = keys.map(() => 0);
  let fallback = false;
  const stops = keys.map((queryKey, i) => new QueryObserver(client, {
    queryKey, initialData: 0, staleTime: Infinity,
    queryFn: async ({ signal }) => {
      const confirm = wakeRead(client, owner, queryKey, signal);
      calls[i]++;
      await Promise.resolve();
      if (fallback) return 0; // a successful React Query status with only cached rows
      confirm?.();
      return 1;
    },
  }).subscribe(() => {}));
  try {
    const wake = beginAndroidWake(owner);
    const filters = { type: 'active' as const, predicate: wake.needsRead };
    const again = async () => {
      await client.invalidateQueries({ ...filters, refetchType: 'none' });
      await client.refetchQueries(filters, { cancelRefetch: false });
    };
    await client.refetchQueries({ type: 'active' });
    await again();
    assert.deepEqual(calls, [1,1,1,1]);
    // A changed subscription, a manual update, and another invalidation
    // must all preserve active recovery even when the data looks successful.
    feeds[0].status('CLOSED');
    feeds[0].status('SUBSCRIBED');
    client.setQueryData(keys[1], 9);
    await client.invalidateQueries({ queryKey: keys[2], refetchType: 'none' });
    fallback = true;
    await again();
    assert.deepEqual(calls, [2,2,2,1]);
    await again();
    assert.deepEqual(calls, [3,3,3,1]);
    wake.close();
    await again();
    assert.deepEqual(calls, [4,4,4,2]);
  } finally { feeds.forEach(f => f.close()); stops.forEach(stop => stop()); client.clear(); }
});

it('does not trust cancellation, a new owner or wake, or stale subscription callbacks', () => {
  const key = ['sitePlans','all'], owner = {};
  const feed = wakeSubscription(owner, key);
  const wake = beginAndroidWake(owner);
  const state = { fetchStatus: 'fetching', isInvalidated: false, dataUpdateCount: 1, status: 'success' };
  const query = { state, queryKey: key, isActive: () => true };
  const cache = { find: () => query };
  const client = { getQueryCache: () => cache } as unknown as QueryClient;
  const needsRead = () => wake.needsRead(query as unknown as Parameters<typeof wake.needsRead>[0]);
  assert.equal(wakeRead(client, owner, key), undefined);
  feed.status('SUBSCRIBED');
  assert.equal(wakeRead(client, {}, key), undefined);
  const controller = new AbortController();
  const aborted = wakeRead(client, owner, key, controller.signal);
  controller.abort();
  aborted?.();
  state.fetchStatus = 'idle';
  state.dataUpdateCount++;
  assert.equal(needsRead(), true);
  state.fetchStatus = 'fetching';
  const commit = wakeRead(client, owner, key);
  commit?.();
  state.fetchStatus = 'idle';
  state.dataUpdateCount++;
  assert.equal(needsRead(), false);
  const newer = beginAndroidWake(owner);
  assert.equal(needsRead(), true);
  wake.close();
  state.fetchStatus = 'fetching';
  assert.equal(typeof wakeRead(client, owner, key), 'function');
  feed.close();
  feed.status('SUBSCRIBED');
  assert.equal(wakeRead(client, owner, key), undefined);
  newer.close();
});

it('retains the message fallback on overlap, failure, reconnection or account change', () => {
  const owner = {}, feed = messageSubscription(owner);
  feed.status('SUBSCRIBED');
  assert.equal(wakeMessages(owner), undefined);
  const wake = beginAndroidWake(owner);
  assert.equal(wakeMessages({}), undefined);
  const late = wakeMessages(owner);
  const newest = wakeMessages(owner);
  late?.();
  assert.equal(wake.needsMessages(), true);
  newest?.();
  assert.equal(wake.needsMessages(), false);
  // A new read that never confirms must get its normal second pass.
  wakeMessages(owner);
  assert.equal(wake.needsMessages(), true);
  const missed = wakeMessages(owner);
  feed.status('CHANNEL_ERROR');
  feed.status('SUBSCRIBED');
  missed?.();
  assert.equal(wake.needsMessages(), true);
  wakeMessages(owner)?.();
  assert.equal(wake.needsMessages(), false);
  feed.close();
  assert.equal(wake.needsMessages(), true);
  wake.close();
});
