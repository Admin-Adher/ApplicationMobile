import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { planBackgroundRefresh, startPlanRead } from '../lib/planReadPriority';
import { readReservePages } from '../lib/reservePlanSync';

it('skips all reserve pages when the request was replaced during storage or authentication', async () => {
  const request = new AbortController();
  request.abort();
  let calls = 0;
  await assert.rejects(readReservePages(async () => {
    calls++;
    return { data: [], error: null, count: 0 };
  }, request.signal), /cancelled/);
  assert.equal(calls, 0);
});

it('rejects late pages without fetching remaining rows or returning stale data', async () => {
  for (const count of [1, 2000]) {
    const request = new AbortController();
    let calls = 0;
    await assert.rejects(readReservePages(async () => {
      calls++;
      request.abort();
      return { data: [{ id: 'late' }], error: null, count };
    }, request.signal), /cancelled/);
    assert.equal(calls, 1);
  }
  const current = new AbortController();
  const result = await readReservePages(async from => ({
    data: [{id: String(from)}], count: 2, error: null,
  }), current.signal);
  assert.deepEqual(result, [{ id: '0' }, { id: '1' }]);
});

it('reconciles once after concurrent plan reads, even if another group begins', async () => {
  let calls = 0;
  const refresh = planBackgroundRefresh(() => { calls++; });
  const a = startPlanRead(), b = startPlanRead();
  refresh.request();
  refresh.request();
  a();
  await Promise.resolve();
  assert.equal(calls, 0);
  b();
  const other = startPlanRead();
  await Promise.resolve();
  assert.equal(calls, 1);
  other();
  refresh.request();
  assert.equal(calls, 2);
});

it('drops queued work on teardown or when a direct update already reconciles', async () => {
  let calls = 0;
  const refresh = planBackgroundRefresh(() => { calls++; });
  const release = startPlanRead();
  refresh.request();
  release();
  refresh.cancel();
  await Promise.resolve();
  assert.equal(calls, 0);
});
