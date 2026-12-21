import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { acceptsReportStatus, planExportIds } from '../vercel-app/lib/plan-export-selection';
import { buildGlobalReportHtml } from '../vercel-app/lib/reportBuilder';

const plan = { id: 'one', name: 'Plan', fileType: 'image', uri: 'data:image/png;base64,AA' };
const rows = [1, 5, 68].map(n => ({
  id: 'id-' + n, title: 'Row-' + n, planId: plan.id, planX: n, planY: 20, num: n, planNumber: n,
  status: n === 5 ? 'closed' : 'open', company: 'Test', priority: 'medium', photos: [],
}));

it('never selects a removed ID or a new ID on refresh, even after sorting or changing language', () => {
  const ids = planExportIds(rows, plan.id, null);
  ids.delete('id-5');
  const snapshot = { scope: plan.id, ids };
  const refreshed = [...rows].reverse().map(row => ({ ...row, title: row.title + '-updated' }));
  refreshed.push({ ...rows[0], id: 'new', planNumber: 70 });
  const selected = planExportIds(refreshed, plan.id, snapshot);
  const reserves = refreshed.filter(r => selected.has(r.id));
  assert.deepEqual(reserves.map(r => r.planNumber), [68, 1]);
  for (const language of ['fr', 'es', 'en']) {
    const report = {
      usePlanPinNumbers: true, chantierName: 'Demo', generatedAt: '2026-01-01T00:00:00Z',
      companyFilter: null, recipients: [], sendByEmail: false, language, plans: [plan], reserves,
    };
    const html = buildGlobalReportHtml(report);
    assert.ok(html.includes('Row-68-updated'));
    assert.ok(!html.includes('Row-5'));
    assert.deepEqual(Array.from(html.matchAll(/<text [^>]+>(\d+)<\/text>/g), m => m[1]), ['68', '1']);
  }
  assert.deepEqual([...planExportIds(refreshed.slice(1), plan.id, snapshot)], ['id-1']);
});

it('preserves an explicit empty selection only in the same scope', () => {
  const empty = { scope: 'a', ids: new Set<string>() };
  assert.equal(planExportIds([...rows], 'a', empty).size, 0);
  assert.equal(planExportIds(rows, 'b', empty).size, rows.length);
  assert.equal(planExportIds(rows, 'a', null).size, rows.length);
});

it('requires explicit All to restore a cleared status filter', () => {
  const count = (statuses: Set<string> | null) => rows.filter(r => acceptsReportStatus(statuses, r.status)).length;
  assert.equal(count(null), 3);
  assert.equal(count(new Set(['open'])), 2);
  assert.equal(count(new Set(['closed'])), 1);
  assert.equal(count(new Set()), 0);
});
