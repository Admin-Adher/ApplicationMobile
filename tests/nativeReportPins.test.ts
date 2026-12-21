import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import {
  hasPendingPlanNumbers, nativePlanNumbers, nativeReportNumbers, numberAfterPlacement,
  pendingPlanNumberMessage, planReference, storedPlanNumber,
} from '../lib/nativeReportPins';

const issue = (id: string, planNumber?: number | null, planId = 'a') =>
  ({ id, planNumber, planId, createdAt: '2026-03-01', status: 'open' });
const rows = [issue('a', 1), issue('b', 2), issue('c', 3), issue('d', 8)];

it('does not compact existing pin numbers after removal, restoration or reordering', () => {
  for (const list of [rows, rows.filter(r => r.id !== 'b'), [...rows].reverse(), rows.slice(2)]) {
    const visible = nativePlanNumbers(list);
    const report = nativeReportNumbers(list);
    for (const r of list) {
      assert.equal(visible.get(r.id), r.planNumber);
      assert.equal(report.get(r.id), r.planNumber);
    }
  }
});

it('keeps the original numbers through closure, archiving, focus and filtered exports', () => {
  const cases = [rows[0], { ...rows[1], status: 'closed' }, { ...rows[2], archivedAt: '2026-04-03' }, rows[3]];
  assert.deepEqual([...nativeReportNumbers(cases).values()], [1, 2, 3, 8]);
  assert.deepEqual([...nativePlanNumbers(cases.filter(r => r.status !== 'closed')).values()], [1, 3, 8]);
  assert.equal(nativeReportNumbers([rows[3]]).get('d'), 8);
});

it('does not use a client-side rank for unsynced or unassigned reserves', () => {
  const oldCache = { id: 'legacy', planId: 'a' };
  const draft = issue('draft', null);
  const local = [oldCache, draft, ...rows];
  assert.equal(hasPendingPlanNumbers(local), true);
  assert.equal(nativePlanNumbers(local).size, rows.length);
  assert.equal(planReference(draft), 'draft · #…');
  assert.equal(hasPendingPlanNumbers([issue('u', null, '')]), false);
  assert.equal(planReference(issue('u', 8, '')), 'u');
  assert.equal(storedPlanNumber({ ...draft, planNumber: 21 }), 21);
  assert.equal(nativePlanNumbers([issue('other', 3, 'b'), ...rows]).get('c'), 3);
});

it('keeps only server-issued positive integer pins, with a separate numbering per plan', () => {
  for (const invalid of [-1, 0, 3.14, Number.NaN, Number.MAX_SAFE_INTEGER + 1, null, undefined]) {
    assert.equal(storedPlanNumber(issue('pending', invalid)), undefined);
  }
  assert.deepEqual([...nativeReportNumbers([issue('u', 1), issue('v', 1, 'b')]).values()], [1, 1]);
  assert.equal(planReference(rows[3]), 'd · #8');
});

it('preserves a pin when moved on the same plan, waits for the server on a new plan', () => {
  assert.equal(numberAfterPlacement(rows[3], 'a'), 8);
  assert.equal(numberAfterPlacement(rows[3], 'b'), null);
  assert.equal(numberAfterPlacement(rows[3], null), null);
  assert.equal(numberAfterPlacement(issue('pending', null), 'a'), null);
});

it('explains why email delivery must wait for synchronization in all interface languages', () => {
  assert.match(pendingPlanNumberMessage('fr-FR'), /synchronisation/);
  assert.match(pendingPlanNumberMessage('en'), /sync/);
  assert.match(pendingPlanNumberMessage('es-ES'), /sincronización/);
});
