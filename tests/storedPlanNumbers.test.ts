import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { orderedPlanSelection, planNumberForReport, reserveReference, storedPlanNumber } from '../vercel-app/lib/plan-numbers';
import { buildGlobalReportHtml, buildGlobalReservesHtml, buildIndividualReserveHtml, buildVisitReportHtml } from '../vercel-app/lib/reportBuilder';
import { reserveDuplicatePayload } from '../vercel-app/lib/reserve-duplicate';
import { projectPendingRowPatches } from '../vercel-app/lib/web-terrain-edits';

const plan = { id: 'one', name: 'First', fileType: 'image', uri: 'data:image/png;base64,AA' };
const base = {
  planId: plan.id, planX: 45, planY: 20, company: 'Sample', priority: 'medium', status: 'open', photos: [],
};
const a = { ...base, id: 'row-a', num: 1, title: 'Door', plan_number: 71 };
const b = { ...base, id: 'row-b', num: 2, title: 'Window', planNumber: 23 };
const payload = {
  usePlanPinNumbers: true, chantierName: 'Demo', generatedAt: '2026-01-01T00:00:00Z',
  companyFilter: null, recipients: [], sendByEmail: false, plans: [plan], reserves: [a, b],
};
const pins = (html: string) => Array.from(html.matchAll(/<text [^>]+>([^<]+)<\/text>/g), m => m[1]);

it('uses the database number after removing, restoring, closing, filtering or reordering other rows', () => {
  const full = buildGlobalReportHtml(payload);
  assert.deepEqual(pins(full), ['71', '23']);
  assert.ok(full.indexOf('>Window</div>') < full.indexOf('>Door</div>'));
  assert.ok(full.includes('>71</span>'));
  assert.ok(full.includes('>23</span>'));
  assert.deepEqual(pins(buildGlobalReportHtml({ ...payload, reserves: [b] })), ['23']);
  const reversed = [b, { ...a, status: 'closed' }];
  assert.deepEqual(pins(buildGlobalReportHtml({ ...payload, reserves: reversed })), ['23', '71']);
  assert.deepEqual(orderedPlanSelection(reversed).map(item => item.number), [23, 71]);
  assert.equal(reserveReference(a), '#71 · row-a');
  assert.equal(storedPlanNumber({ ...a, planNumber: 19 }), 71);
});

it('does not compact gaps or assign a number to a pending pin', () => {
  const pending = { ...b, planNumber: null };
  assert.deepEqual(pins(buildGlobalReportHtml({ ...payload, reserves: [a, pending] })), ['71', '…']);
  assert.deepEqual(pins(buildGlobalReportHtml({ ...payload, reserves: [pending] })), ['…']);
  assert.deepEqual(orderedPlanSelection([pending, a]).map(row => row.number), [71, undefined]);
  assert.equal(reserveReference(pending), '#… · row-b');
  assert.equal(storedPlanNumber({ ...b, plan_number: null }), undefined);
  assert.equal(planNumberForReport({ plan_id: 'p' }).plan_id, 'p');
  assert.deepEqual(planNumberForReport({ plan_id: 'p' }), { plan_id: 'p', planNumber: null });
  for (const invalid of [-1, 0, '5', 1.75, NaN, Infinity, Number.MAX_SAFE_INTEGER + 2, '<unsafe>']) {
    assert.equal(storedPlanNumber({ plan_number: invalid }), undefined);
  }
});

it('keeps the number on a local drag and clears both aliases during a cross-plan transfer', () => {
  const row = { ...a, plan_id: plan.id, planNumber: 71 };
  const move = (plan_id: string) => projectPendingRowPatches([row], [{
    key: 'move', owner: 'demo', kind: 'reserve_pin', createdAt: 1,
    payload: { rowId: row.id, patch: { plan_id, plan_x: 85 } },
  }], 'reserve_pin')[0];
  assert.equal(storedPlanNumber(move(plan.id)), 71);
  assert.equal(storedPlanNumber(move('two')), undefined);
  assert.equal(storedPlanNumber(row), 71);
  const duplicate = reserveDuplicatePayload(row, 'copy', '2026-01-01', []);
  assert.ok(!('plan_number' in duplicate) && !('planNumber' in duplicate));
});

it('uses stored numbers on individual sheets, global lists and visit reports', () => {
  const sheet = { ...payload, planUri: plan.uri, planX: 35, planY: 42, pinNum: 1, reserve: a };
  assert.deepEqual(pins(buildIndividualReserveHtml(sheet)), ['71']);
  assert.deepEqual(pins(buildIndividualReserveHtml({ ...sheet, reserve: { ...a, plan_number: null } })), ['…']);
  const list = buildGlobalReservesHtml(payload);
  assert.ok(list.includes('>71</span>') && list.includes('>23</span>'));
  const visit = buildVisitReportHtml({ ...payload, visit: {} });
  assert.ok(visit.includes('>#71</td>') && visit.includes('>#23</td>'));
  for (const html of [visit, list]) assert.ok(html.includes('row-a') && html.includes('row-b'));
});

it('keeps numbers local to each plan and uses the escaped ID for off-plan rows', () => {
  const second = { ...plan, id: 'two' };
  const orphan = { ...a, planId: undefined, plan_number: null, id: 'OFF<3>', num: 0 };
  const multi = { ...payload, plans: [plan, second], reserves: [a, { ...b, planId: second.id, planNumber: 71 }, orphan] };
  const html = buildGlobalReportHtml(multi);
  assert.deepEqual(pins(html), ['71', '71']);
  for (const output of [html, buildGlobalReservesHtml(multi)]) {
    assert.ok(output.includes('OFF&lt;3&gt;'));
    assert.ok(!output.includes('OFF<3>'));
  }
});
