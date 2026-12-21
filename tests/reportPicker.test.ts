import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import {
  appliedChips, changeVisible, emptyFilters, initialPicker, initialSnapshot, pickerModel, quickFilters,
  reportGroups, reportItems, reportMatches, searchItems, selectionMatches,
  todayStamp, toggleFilter, type Filters, type PickerProps, type ReportSource, type Scope,
} from '../lib/reportPicker';
import { buildGlobalReportHtml } from '../vercel-app/lib/reportBuilder';

const plan = { id: 'spa', name: 'SPA', fileType: 'image', uri: 'data:image/png;base64,AA' };
const second = { id: 'hall', name: 'Entrée' };
const day = Date.UTC(2026, 11, 28);
const props = {
  planId: plan.id, plans: [plan, second], language: 'fr',
  onLanguage() {}, onSubmit() {}, onClose() {},
} as const;
function items<T extends ReportSource>(rows: readonly T[], scope: Scope = 'plan', hasPhoto?: PickerProps<T>['hasPhoto']) {
  return reportItems<T>({ ...props, rows, hasPhoto }, scope, 'fr', day);
}
const rows = [
  { id: 'a', plan_id: 'spa', plan_number: 1, title: 'Gaine débranchée', company_name: ' Clim ', photo_uri: 'p1', status: 'open', priority: 'high', deadline: '2026-12-27' },
  { id: 'b', planId: 'spa', planNumber: 5, title: 'Boîtier', companies: ['CLIM','Électricité'], photoUri: 'p2', status: 'in_progress', priority: 'high', deadline: '2026-12-28' },
  { id: 'c', planId: 'spa', planNumber: 15, company: 'Clim', zone: 'Réserve été', photos: [{ uri: 'p3' }], status: 'waiting', priority: 'low', deadline: '2027-01-04T20:00:00Z' },
  { id: 'd', planId: 'spa', planNumber: 25, photos: [{ uri: ' ' }], status: 'verification', priority: 'medium', deadline: '2027-01-05' },
  { id: 'e', planId: 'spa', planNumber: 68, companyName: 'Électricité', photos: [], status: 'closed', priority: 'critical', deadline: '2026-12-20' },
];
const all = items(rows);
function matching(filters: Partial<Filters>) {
  return all.filter(r => reportMatches(r, { ...emptyFilters(), ...filters })).map(r => r.id);
}

it('limits the report to the current plan or supplied batch and excludes deleted, archived, missing and duplicate IDs', () => {
  const other = { id: 'second', planId: second.id, planNumber: 5 };
  const eligible = [other, ...rows, rows[1], { id: '', planId: 'spa' },
    { ...rows[0], id: 'f', archived_at: 'date' }, { ...rows[0], id: 'g', deleted_at: 'date' },
    { ...rows[1], id: 'h', archivedAt: 'date' }, { ...rows[1], id: 'i', deletedAt: 'date' }];
  assert.deepEqual(items(eligible.reverse()).map(r => r.number), [1,5,15,25,68]);
  assert.deepEqual(searchItems(items(eligible,'global'), '#5').map(r => r.id).sort(), ['b','second']);
  assert.deepEqual(items([rows[1]], 'list').map(r => r.row), [rows[1]]);
  assert.deepEqual(items([], 'list'), []);
  assert.equal(items([{ ...rows[1], plan_number: null }])[0].number, null);
  const moved = { ...rows[1], plan_id: null };
  assert.deepEqual(items([moved]), []);
  assert.equal(items([moved], 'global')[0].number, null);
  assert.deepEqual(items([{...rows[1], id: ' '}]), []);
});

it('matches only the exact pin number and accepts unaccented company, title, plan and location searches', () => {
  assert.deepEqual(searchItems(all,'  #5 ').map(r => r.id), ['b']);
  assert.deepEqual(searchItems(all,'1').map(r => r.id), ['a']);
  assert.deepEqual(searchItems(all,'GAINE DEBRANCHEE').map(r => r.id), ['a']);
  assert.deepEqual(searchItems(all,'electricite').map(r => r.id), ['b','e']);
  assert.deepEqual(searchItems(all,'reserve ete').map(r => r.id), ['c']);
  assert.equal(searchItems(all,'spa').length, 5);
});

it('keeps Open distinct from Not closed, combines presets with advanced criteria and never restores all on last uncheck', () => {
  const quick = quickFilters('fr', emptyFilters());
  const idsFor = (key: string) => matching(quick.find(p => p.key === key)!.filters);
  assert.deepEqual(idsFor('all'), ['a','b','c','d','e']);
  assert.deepEqual(idsFor('active'), ['a','b','c','d']);
  assert.deepEqual(idsFor('open'), ['a']);
  assert.deepEqual(idsFor('review'), ['d']);
  assert.deepEqual(idsFor('closed'), ['e']);
  assert.deepEqual(idsFor('late'), ['a']);
  const high = toggleFilter(emptyFilters(), 'priority', 'high');
  const filtered = quickFilters('fr', high).find(p => p.key === 'active')!.filters;
  assert.deepEqual(matching(filtered), ['a','b']);
  assert.deepEqual(high.status, null);
  const groups = reportGroups(all, 'fr', filtered);
  assert.equal(appliedChips(groups, filtered, 'fr').length, 2);
  for (const { key, options } of groups) {
    const chosen = toggleFilter(emptyFilters(), key, options[0].key);
    const none = toggleFilter(chosen, key, options[0].key);
    assert.deepEqual(none[key], []);
    assert.deepEqual(matching(none), []);
    assert.equal(chosen[key]?.length, 1);
  }
});

it('normalizes company groups, supports multiple companies without duplicated rows, and intersects all five filters', () => {
  const companies = reportGroups(all, 'fr', emptyFilters()).find(g => g.key === 'company')!.options;
  assert.deepEqual(companies.map(c => c.key).sort(), ['', 'clim', 'électricité']);
  assert.deepEqual(matching({ company: [''] }), ['d']);
  assert.deepEqual(matching({ company: ['clim','électricité'] }), ['a','b','c','e']);
  assert.deepEqual(matching({ company: ['clim'], status: ['open','in_progress'], priority: ['high'], photo: ['with'], due: ['soon'] }), ['b']);
  assert.deepEqual(matching({ photo: ['without'] }), ['d','e']);
  assert.deepEqual(items(rows, 'plan', row => row.id === 'd').filter(r => r.photo).map(r => r.id), ['d']);
});

it('evaluates due dates as calendar days across a year change, excluding closed and invalid deadlines', () => {
  assert.equal(todayStamp(new Date(2026, 11, 28, 23, 59)), day);
  assert.deepEqual(matching({ due: ['late'] }), ['a']);
  assert.deepEqual(matching({ due: ['soon'] }), ['b','c']);
  const invalid = items(['', 'wrong', '2026-02-29', '2026-13-40'].map((deadline,i) => ({...rows[0],id:String(i),deadline})));
  assert.ok(invalid.every(r => !r.dueKey && !r.overdue && !r.deadline));
  assert.equal(all.find(r => r.id === 'e')!.deadline, '');
});

it('renders only the chosen plan pins and titles in the report HTML across export languages', () => {
  const source = [1,5,68].map(n => ({
    id: 'row-' + n, title: 'Issue-' + n, num: n, planNumber: n, planX: n, planY: 20,
    company: 'Clim', priority: 'high', photos: [], planId: plan.id, status: n === 5 ? 'closed' : 'open',
  }));
  const active = quickFilters('fr', emptyFilters()).find(p => p.key === 'active')!.filters;
  const reserves = items([...source].reverse()).filter(r => reportMatches(r, active)).map(r => r.row);
  for (const language of ['fr','es','en']) {
    const payload = {
      usePlanPinNumbers: true, chantierName: 'Site', generatedAt: '2026-12-28T00:00:00Z',
      companyFilter: null, recipients: [], sendByEmail: false, language, plans: [plan], reserves,
    };
    const html = buildGlobalReportHtml(payload);
    assert.deepEqual(Array.from(html.matchAll(/<text [^>]+>(\d+)<\/text>/g), m => m[1]), ['1','68']);
    assert.ok(html.includes('Issue-1') && html.includes('Issue-68') && !html.includes('Issue-5'));
  }
});

it('retains explicit unchecks through refresh and reopen, without selecting newly arrived rows', () => {
  const snapshot = initialSnapshot(rows, 'site:spa');
  const removed = changeVisible(snapshot, [rows[1]], false);
  assert.equal(snapshot.ids.size, 5);
  const refreshed = [...rows].reverse().concat({ ...rows[0], id: 'new' });
  const reopened = initialSnapshot(refreshed, 'site:spa', removed);
  assert.equal(selectionMatches(reopened.ids, refreshed.filter(r => !['b','new'].includes(r.id))), true);
  assert.equal(selectionMatches(reopened.ids, [rows[0], rows[1], rows[2], rows[3]]), false);
  const none = changeVisible(reopened, refreshed, false);
  assert.equal(initialSnapshot(rows, 'site:spa', none).ids.size, 0);
  assert.equal(initialSnapshot(rows, 'site:hall', none).ids.size, 5);
  assert.deepEqual([...changeVisible(none, [rows[3]], true).ids], ['d']);
});

it('previews and submits only the same filtered rows, blocks empty or stale submissions and ignores double taps', async () => {
  const sent: string[][] = [];
  const input: PickerProps<(typeof rows)[number]> = {
    ...props, rows, onSubmit: selected => { sent.push(selected.map(r => r.id)); },
  };
  let state = initialPicker(input);
  const lock = { current: false };
  const render = () => pickerModel(input, state, apply => { state = apply(state); }, lock,
    reportItems(input, state.scope, input.language, day));
  render().toggle('b');
  render().setQuery('clim');
  render().selectVisible(false);
  render().beginPreview();
  assert.equal(render().preview, false);
  await render().submit('share');
  render().setQuery('');
  assert.deepEqual(render().selected.map(r => r.id), ['d','e']);
  render().setFilters({...emptyFilters(), status: ['closed']});
  render().beginPreview();
  input.rows = [...rows].reverse();
  assert.equal(render().stale, false);
  const confirmation = render();
  await confirmation.submit('email', 'nobody@example.invalid');
  await Promise.all([confirmation.submit('print'), confirmation.submit('print')]);
  assert.deepEqual(sent, [['e']]);
  render().endPreview();
  render().setFilters(emptyFilters());
  render().beginPreview();
  input.rows = rows.filter(r => r.id !== 'd');
  assert.equal(render().stale, true);
  await render().submit('download');
  assert.deepEqual(sent, [['e']]);
});
