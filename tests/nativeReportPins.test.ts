import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { nativePlanNumbers, nativeReportNumbers } from '../lib/nativeReportPins';

const issue = (id: string, createdAt: string, planId = 'a', status: 'open' | 'closed' = 'open') =>
  ({ id, createdAt, planId, status });
const scoped = [
  issue('r3', '2026-03-01'), issue('r1', '2026-01-01'), issue('r2', '2026-02-01'),
  issue('s2', '2026-02-01', 'b'), issue('s1', '2026-01-01', 'b'),
  issue('closed', '2025-11-01', 'b', 'closed'), issue('unplaced', '2025-11-01', ''),
];

it('preserves displayed numbers after filtering and restarts numbering on other plans', () => {
  const current = nativePlanNumbers(scoped.filter(r => r.planId === 'a'));
  const all = nativeReportNumbers(scoped, 'a', current, false);
  assert.deepEqual(scoped.filter(r => r.id !== 'r2').map(r => all.get(r.id)), [3, 1, 2, 1, 3, undefined]);
  assert.deepEqual([...current], [['r1', 1], ['r2', 2], ['r3', 3]]);
});

it('preserves a closed issue in focus, and counts all when the closed filter is on', () => {
  const current = nativePlanNumbers(scoped.filter(r => r.planId === 'b'));
  for (const numbers of [
    nativeReportNumbers(scoped, 'b', current, false),
    nativeReportNumbers(scoped, null, new Map(), true),
  ]) {
    assert.equal(numbers.get('closed'), 1);
    assert.equal(numbers.get('s1'), 2);
    assert.equal(numbers.get('s2'), 3);
  }
});

it('keeps stable order on equal native dates and preserves gaps in the displayed sequence', () => {
  const same = [issue('z', '2026-03-01'), issue('a', '2026-03-01')];
  assert.deepEqual([...nativePlanNumbers(same)], [['z', 1], ['a', 2]]);
  const visible = new Map([['z', 1], ['focused', 2], ['a', 3]]);
  assert.deepEqual([...nativeReportNumbers(same, 'a', visible, false)], [['z', 1], ['a', 3]]);
});
