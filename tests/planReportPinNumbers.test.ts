import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { buildGlobalReportHtml } from '../vercel-app/lib/reportBuilder';
import { createWebPdfBatchPayloads } from '../vercel-app/lib/pdf-report-batching';

const plan = { id: 'a', name: 'Test', fileType: 'image', uri: 'data:image/png;base64,AA' };
const base = {
  planId: plan.id, planX: 35, planY: 40, company: 'Test', priority: 'medium', status: 'open', photos: [],
};
const payload = {
  usePlanPinNumbers: true, chantierName: 'Test', generatedAt: '2026-01-01T00:00:00Z',
  companyFilter: null, recipients: [], sendByEmail: false, plans: [plan],
  reserves: [
    { ...base, id: 'r1', title: 'Door', num: 15 },
    { ...base, id: 'r2', title: 'Frame', num: 4 },
  ],
};

function pins(html: string) {
  return Array.from(html.matchAll(/<text [^>]+>(\d+)<\/text>/g), match => Number(match[1]));
}

function labels(html: string) {
  return Array.from(
    html.matchAll(/>(\d+)<\/span>\s*<\/td>\s*<td [^>]*><div [^>]*>([^<]+)<\/div>/g),
    match => [Number(match[1]), match[2]],
  );
}

it('keeps non-contiguous pin numbers in drawing order and sorts only table rows', () => {
  const html = buildGlobalReportHtml(payload);
  assert.deepEqual(pins(html), [15, 4]);
  assert.deepEqual(labels(html), [[4, 'Frame'], [15, 'Door']]);
  assert.deepEqual(payload.reserves.map(row => row.num), [15, 4]);
});

it('does not renumber the remaining pin when a reserve has no coordinates', () => {
  const reserves = [{ ...payload.reserves[0], planX: undefined }, payload.reserves[1]];
  const html = buildGlobalReportHtml({ ...payload, reserves });
  assert.deepEqual(pins(html), [4]);
  assert.deepEqual(labels(html), [[4, 'Frame'], [15, 'Door']]);
});

it('retains the plan-local fallback for old clients and invalid or duplicate values', () => {
  assert.deepEqual(pins(buildGlobalReportHtml({ ...payload, usePlanPinNumbers: undefined })), [1, 2]);
  for (const num of [0, -1, 15, 0.5, Number.NaN]) {
    const reserves = [payload.reserves[0], { ...payload.reserves[1], num }];
    const html = buildGlobalReportHtml({ ...payload, reserves });
    assert.deepEqual(pins(html), [1, 2]);
    assert.deepEqual(labels(html), [[1, 'Door'], [2, 'Frame']]);
  }
});

it('preserves independent pin numbers across plan batches', () => {
  const plans = Array.from({ length: 10 }, (_, i) => ({ ...plan, id: String(i) }));
  const reserves = plans.map(p => ({ ...payload.reserves[0], id: 'r-' + p.id, planId: p.id }));
  const batches = createWebPdfBatchPayloads('plans', { ...payload, plans, reserves }, 'es');
  assert.deepEqual(batches.flatMap(part => pins(buildGlobalReportHtml(part))), Array(10).fill(15));
});
