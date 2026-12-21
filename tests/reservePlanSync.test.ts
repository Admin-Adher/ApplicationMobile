import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { toReserve } from '../lib/mappers';
import { pendingIdsForTable } from '../lib/offlineQueuePendingIds';
import { mergeWithCache } from '../lib/offlineCacheMerge';
import { numberForPlacement, readReservePages, syncPendingPlanNumbers } from '../lib/reservePlanSync';

const row = { id: 'r', plan_id: 'p', plan_number: 68, title: 'server' };

it('reads the server number even on closed or archived reserves and rejects invalid values', () => {
  for (const extra of [{}, { status: 'closed' }, { archived_at: '2026-01-01' }, { deleted_at: '2026-02-01' }]) {
    assert.equal(toReserve({ ...row, ...extra }).planNumber, 68);
  }
  for (const plan_number of [null, undefined, -1, 0, 1.5, '68', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(toReserve({ ...row, plan_number }).planNumber, null);
  }
  assert.equal(toReserve({ ...row, plan_id: null }).planNumber, null);
});

it('keeps the existing assignment when editing the same placement, never on a copy or move', () => {
  const saved = toReserve(row);
  assert.equal(numberForPlacement({ ...saved, planNumber: 1 }, saved), 68);
  assert.equal(numberForPlacement({ ...saved, id: 'copy' }, saved), null);
  assert.equal(numberForPlacement({ ...saved, planId: 'other' }, saved), null);
  assert.equal(numberForPlacement({ ...saved, planId: undefined }, saved), null);
  assert.equal(numberForPlacement(saved, null), null);
});

it('preserves local-first placements through queue replay, merging only the assigned number', () => {
  const queued = { table: 'reserves', op: 'rpc' as const,
    rpc: { fn: 'create_reserve_with_photos', args: { p_reserve: { id: 'r' } } } };
  const pending = pendingIdsForTable([queued], 'reserves');
  assert.deepEqual([...pending], ['r']);
  assert.equal(pendingIdsForTable([{ ...queued, terminal: true }], 'reserves').size, 0);
  assert.equal(pendingIdsForTable([queued], 'photos').size, 0);
  const local = toReserve({ ...row, title: 'unsent edit', plan_number: null });
  assert.deepEqual(mergeWithCache([], [local], pending), [local]);
  const fresh = [toReserve(row)];
  const result = syncPendingPlanNumbers(mergeWithCache(fresh, [local], pending), fresh, pending);
  assert.deepEqual(result, [{ ...local, planNumber: 68 }]);
  assert.equal(local.planNumber, null);
  const moved = { ...local, planId: 'other' };
  assert.deepEqual(syncPendingPlanNumbers([moved], fresh, pending), [moved]);
  const accepted = [toReserve({ ...row, plan_id: 'other', plan_number: 3 })];
  assert.deepEqual(syncPendingPlanNumbers([moved], accepted, pending), [{ ...moved, planNumber: 3 }]);
});

it('loads past a server page limit and retains the original ordering', async () => {
  const rows = Array.from({ length: 2050 }, (_, i) => ({ id: String(i) }));
  const ranges: number[][] = [];
  const loaded = await readReservePages(async (from, to) => {
    ranges.push([from, to]);
    return { data: rows.slice(from, Math.min(from + 800, to + 1)), count: rows.length, error: null };
  });
  assert.deepEqual(ranges, [[0, 999], [800, 1799], [1600, 2599]]);
  assert.deepEqual(loaded, rows);
});

it('never accepts a partial or overlapping response as the complete cache', async () => {
  await assert.rejects(readReservePages(async () => ({ data: [row], count: 2, error: null })), /overlapped/);
  await assert.rejects(readReservePages(async () => ({ data: [], count: 2, error: null })), /Incomplete/);
  await assert.rejects(readReservePages(async from => ({
    data: [row], count: from ? 3 : 2, error: null,
  })), /changed/);
  await assert.rejects(readReservePages(async () => ({
    data: null, count: null, error: new Error('offline'),
  })), /offline/);
});
