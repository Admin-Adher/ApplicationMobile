import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import {
  checkedReportRows, globalReportRows, reportRowsForCompanies, toggleReportStatus,
} from '../lib/nativeReportSelection';

const rows = [
  { id: 'a', status: 'open', company: 'A', planNumber: 1 },
  { id: 'b', status: 'closed', company: 'B', companies: ['B', 'A'], planNumber: 8 },
  { id: 'c', status: 'waiting', planNumber: 27 },
  { id: 'd', status: 'verification', company: 'B', companies: [], planNumber: 38 },
  { id: 'e', status: 'in_progress', company: ' A ', planNumber: 68 },
];

it('distinguishes all statuses from none after the last chip is removed', () => {
  assert.deepEqual(globalReportRows(rows, null, null), rows);
  const closed = toggleReportStatus(null, 'closed');
  const none = toggleReportStatus(closed, 'closed');
  assert.deepEqual(globalReportRows(rows, null, closed), [rows[1]]);
  assert.deepEqual(globalReportRows(rows, null, none), []);
  assert.deepEqual(globalReportRows([...rows, { ...rows[0], id: 'new' }], 'A', none), []);
  assert.deepEqual(globalReportRows(rows, null, toggleReportStatus(none, 'open')), [rows[0]]);
});

it('applies company and status filters together and never changes the original plan numbers', () => {
  const multiple = toggleReportStatus(toggleReportStatus(null, 'open'), 'closed');
  const closed = toggleReportStatus(multiple, 'open');
  assert.deepEqual(globalReportRows(rows, 'A', multiple), [rows[0], rows[1]]);
  assert.deepEqual(globalReportRows(rows, 'A', closed).map(r => r.planNumber), [8]);
  assert.deepEqual(globalReportRows(rows, 'B', new Set(['open'])), []);
  assert.deepEqual(globalReportRows(rows, 'A', null), [rows[0], rows[1], rows[4]]);
});

it('takes checked IDs only within the still-visible rows even after reordering or a refresh', () => {
  const checked = new Set(['b', 'c', 'invisible']);
  assert.deepEqual(checkedReportRows(rows, null), rows);
  assert.deepEqual(checkedReportRows(rows, new Set()), []);
  assert.deepEqual(checkedReportRows(rows, checked), [rows[1], rows[2]]);
  const refreshed = [{ ...rows[1], status: 'verification' }, rows[0], { ...rows[2], id: 'new' }];
  assert.deepEqual(checkedReportRows(refreshed, checked), [refreshed[0]]);
  assert.deepEqual(checkedReportRows([rows[0]], checked), []);
});

it('never reintroduces unchecked rows when changing companies, including no company', () => {
  const selected = checkedReportRows(rows, new Set(['b', 'c', 'd']));
  assert.deepEqual(reportRowsForCompanies(selected, new Set(['A'])), [rows[1]]);
  assert.deepEqual(reportRowsForCompanies(selected, new Set(['A', 'B'])), [rows[1], rows[3]]);
  assert.deepEqual(reportRowsForCompanies(selected, new Set(['—'])), [rows[2]]);
  assert.deepEqual(reportRowsForCompanies(selected, new Set()), []);
  assert.deepEqual(reportRowsForCompanies(checkedReportRows(rows, new Set()), new Set(['A'])), []);
});
