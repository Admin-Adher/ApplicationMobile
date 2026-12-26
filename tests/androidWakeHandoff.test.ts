import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import { joinAndroidWake, offerAndroidWake } from '../lib/androidWakeHandoff';
import { foregroundRead, refreshInBackground, refreshOnAndroidWake } from '../lib/backgroundReads';
import { startPlanRead } from '../lib/planReadPriority';

it('pairs either listener order only during the same user and native event', async () => {
  const owner = { id: 1 };
  const first = joinAndroidWake(owner);
  const send = offerAndroidWake(owner);
  const other = joinAndroidWake({ id: 1 });
  const second = joinAndroidWake(owner);
  await Promise.resolve();
  const later = joinAndroidWake(owner);
  send(Promise.resolve(true));
  assert.deepEqual(await Promise.all([first, other, second, later]), [true, false, true, false]);
});

it('restores independent recovery on late probes, reconnects, writes, or read failures', async () => {
  const owner = {};
  const slow = offerAndroidWake(owner, 1);
  assert.equal(await joinAndroidWake(owner), false);
  slow(Promise.resolve(true));
  for (const result of [undefined, false, 'error']) {
    const send = offerAndroidWake(owner);
    const joined = joinAndroidWake(owner);
    send(result === undefined ? undefined : result === false ? Promise.resolve(false) : Promise.reject(Error('offline')));
    assert.equal(await joined, false);
  }
});

it('keeps a live Android sync lane during a drawing and shares the six primary reads', async () => {
  const owner = {};
  const keys = [['photos'], ['chantiers'], ['sitePlans','all'], ['reserves','all'],
    ['companies'], ['tasks','all'], ['profiles'], ['visites','all']];
  const queries = keys.map(queryKey => ({
    queryKey, queryHash: queryKey[0], state: { fetchStatus: 'idle' }, isActive: () => true,
  }));
  type Filter = { predicate?: (query: typeof queries[number]) => boolean };
  const cache = {
    findAll: (f: Filter) => queries.filter(q => !f.predicate || f.predicate(q)),
    get: (hash: string) => queries.find(q => q.queryHash === hash),
  };
  const calls: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const client = {
    getQueryCache: () => cache,
    refetchQueries: async (filter: Filter) => {
      calls.push(cache.findAll(filter)[0].queryHash);
      await gate;
    },
  } as unknown as QueryClient;
  const active = () => true;
  const finish = startPlanRead();
  const send = offerAndroidWake(owner);
  const shared = joinAndroidWake(owner);
  const foreground = refreshInBackground(client, {}, active, foregroundRead);
  send(foreground.then(() => true));
  try {
    // The full pass owns the critical queries even if a secondary mounted first.
    assert.deepEqual(calls, ['chantiers']);
  } finally { finish(); release(); }
  if (!await shared) await refreshOnAndroidWake(client, active);
  assert.deepEqual(calls.slice().sort(), keys.map(key => key[0]).sort());
  // An unrelated wake still reads again.
  if (!await joinAndroidWake(owner)) await refreshOnAndroidWake(client, active);
  assert.equal(calls.length, keys.length + 6);
});
