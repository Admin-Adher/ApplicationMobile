import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import { createReadQueue, foregroundRead, refreshInBackground, refreshOnAndroidWake } from '../lib/backgroundReads';
import { observePlanChoice, pendingPlanRead, startPlanRead } from '../lib/planReadPriority';

function picker(comparison = false) {
  let state!: (state: string) => void;
  let removed = false;
  const close = observePlanChoice(fn => {
    state = fn;
    return {remove: () => { removed = true; }};
  }, comparison);
  return {state, close, removed: () => removed};
}

it('restores a bounded choice only on a real return and keeps a claimed transfer alive', () => {
  for (const comparison of [false, true]) {
    const view = picker(comparison);
    try {
      assert.equal(!!pendingPlanRead(), comparison);
      view.state('active');
      assert.equal(!!pendingPlanRead(), comparison);
      view.state('inactive');
      view.state('background');
      assert.equal(pendingPlanRead(), undefined);
      view.state('active');
      const resumed = pendingPlanRead();
      assert.ok(resumed);
      view.state('active');
      assert.equal(pendingPlanRead(), resumed);
      const release = startPlanRead();
      try {
        view.close();
        assert.equal(view.removed(), true);
        assert.equal(pendingPlanRead(), resumed);
      } finally { release(); }
      view.state('background');
      view.state('active');
      assert.equal(pendingPlanRead(), undefined);
    } finally { if (!view.removed()) view.close(); }
  }
});

function setup(keys: string[][]) {
  const calls:string[] = [];
  const queries = keys.map(queryKey => ({
    queryKey, queryHash: queryKey[0], state: { fetchStatus: 'idle' }, isActive: () => true,
  }));
  type Filter = { predicate?: (query: typeof queries[number]) => boolean };
  const cache = {
    findAll: (f: Filter) => queries.filter(q => !f.predicate || f.predicate(q)),
    get: (hash: string) => queries.find(q => q.queryHash === hash),
  };
  const client = {
    getQueryCache: () => cache,
    refetchQueries: async (filter: Filter, options: {cancelRefetch:boolean}) => {
      assert.equal(options.cancelRefetch, false);
      calls.push(cache.findAll(filter)[0].queryHash);
    },
  } as unknown as QueryClient;
  return {client, calls};
}
const keys = [['chantiers'], ['sitePlans','all'], ['reserves','all'],
  ['companies'], ['tasks','all'], ['profiles'], ['photos']];
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const live = () => true;

it('continues a real wake pass during a picker return and shares every list exactly once', async () => {
  const {client, calls} = setup(keys);
  const view = picker();
  view.state('background');
  view.state('active');
  const first = refreshInBackground(client, {}, live, foregroundRead);
  const second = refreshOnAndroidWake(client, live);
  try {
    assert.deepEqual(calls, ['chantiers']);
    await tick();
    assert.deepEqual(calls, ['chantiers','companies','profiles','sitePlans','reserves','tasks','photos']);
  } finally { view.close(); }
  await Promise.all([first,second]);
  assert.deepEqual(calls.slice().sort(), keys.map(key => key[0]).sort());
});

it('does not delay a projection when it is the only available work', async () => {
  const {client,calls} = setup([['chantiers'],['reserves','all']]);
  const release = startPlanRead();
  const pass = refreshOnAndroidWake(client,live);
  try {
    await tick();
    assert.deepEqual(calls, ['chantiers','reserves']);
  } finally { release(); }
  await pass;
});

it('keeps the normal order without a reader and rechecks scope before a queued read', async () => {
  const {client,calls} = setup(keys);
  await refreshInBackground(client,{},live,foregroundRead);
  assert.deepEqual(calls, keys.map(key => key[0]));
  const next = setup(keys);
  const release = startPlanRead();
  let active = true;
  const pass = refreshInBackground(next.client,{},() => active,foregroundRead);
  active = false;
  release();
  await pass;
  assert.deepEqual(next.calls,['chantiers']);
});

it('checks the priority at dispatch, preserves live work and reopens the second slot on release',async () => {
  const schedule = createReadQueue(pendingPlanRead, true);
  let open!: () => void;
  const gate = new Promise<void>(resolve => { open = resolve; });
  let unblock!: () => void;
  const liveWork = new Promise<void>(resolve => { unblock = resolve; });
  const calls: number[] = [];
  const jobs = Array.from({length: 6}, (_, i) => schedule(async () => {
    calls.push(i);
    await (i < 2 ? gate : liveWork);
  },live,i===4));
  assert.deepEqual(calls,[0,1]);
  const end = startPlanRead();
  try {
    open();
    await tick();
    assert.deepEqual(calls,[0,1,4]);
    end();
    await tick();
    assert.deepEqual(calls,[0,1,4,2]);
  } finally { end(); unblock(); }
  await Promise.all(jobs);
  assert.deepEqual(calls,[0,1,4,2,3,5]);
});
