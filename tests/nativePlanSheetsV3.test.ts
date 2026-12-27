import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, it, vi } from 'vitest';
import type { SitePlan, PlanDrawing } from '../constants/types';
import { sendNativePlanCommand, type NativePlanCommand } from '../lib/nativePlanCommandsV3';
import { annotationIntent, previewAnnotations, progressIntent, readNativeSheetProgress, sheetBody, type SheetIntent } from '../lib/nativePlanSheetsV3';
import { progressReplayBarrier } from '../lib/plan-progress/replay-order';
import { ProgressSession } from '../lib/plan-progress/session';

const mock = vi.hoisted(() => ({ session: vi.fn(), post: vi.fn<typeof fetch>() }));
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('../lib/supabaseRest', () => ({ getSupabaseAuthenticatedSession: mock.session }));
vi.mock('../lib/clientVersion', () => ({
  privateMediaClientHeaders: () => ({ 'X-BuildTrack-Client': 'android', 'X-BuildTrack-Build': '1348' }),
}));

const org = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const actor = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', role: 'admin', name: 'Test', organizationId: org };
const operation = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const site = 'sample';
const plan = 'sheet';
const sourceRef = 'btmedia://dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const scope = { owner: actor.id, org, site, operation };
const line: PlanDrawing = { id: 'one', tool: 'line', points: [{ x: 1, y: 1 }, { x: 5, y: 8 }], strokeWidth: 2, color: '#000000', page: 1 };
const baseline: SitePlan = { id: plan, name: 'Test', chantierId: site, uri: sourceRef, fileType: 'pdf', uploadedAt: '2026-03-03', annotations: [line] };
const element = { id: 'work', docId: plan, name: 'Zone', lotId: '["company",null]', kind: 'line', points: line.points, status: 'todo', page: 1 };
const doc = { elements: [element], calibrations: { 'sheet:1': 0.1 }, billed: {} };
const response = { actor: actor.id, org, site, plan, sourceRef, document: doc };
const progress: SheetIntent = { kind: 'progress', plan, sourceRef, changes: [
  { target: 'elements', key: element.id, before: null, after: element },
] };
const annotation: SheetIntent = { kind: 'annotate', plan, sourceRef, added: [line], removed: [] };
const read = (current = () => true) =>
  readNativeSheetProgress(actor, site, plan, sourceRef, current, new AbortController().signal);

function fixture(intent: SheetIntent) {
  const planCommand: NativePlanCommand = { ...scope, ...intent, state: 'queued' };
  const entry = {
    table: intent.kind === 'annotate' ? 'site_plans' : 'site_plan_progress', op: 'rpc',
    id: operation, queueEntryId: 'entry', dispatchState: 'started', planCommand,
  };
  let disk = [structuredClone(entry)];
  let memory = [entry];
  const store = {
    readCurrent: () => memory,
    write: async (next: typeof memory) => { disk = structuredClone(next); },
    publish: (next: typeof memory) => { memory = next; },
  };
  const send = (row = entry) =>
    sendNativePlanCommand(row, actor, new AbortController().signal, () => true, store);
  return { entry, send, disk: () => disk };
}
beforeEach(() => {
  vi.stubEnv('EXPO_PUBLIC_PLAN_WRITES_V3_ORG', org);
  vi.stubEnv('EXPO_PUBLIC_PLAN_SYNC_V3_ORG', org);
  vi.stubEnv('EXPO_PUBLIC_PLAN_WRITES_V3_SITE', site);
  vi.stubEnv('EXPO_PUBLIC_API_URL', 'https://fixture.invalid/');
  vi.stubGlobal('fetch', mock.post);
  mock.session.mockResolvedValue({ accessToken: 'test-token', userId: actor.id });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

it('sends drawing additions, replacements and removals without changing the owner snapshot or file', () => {
  const changed = { ...line, color: '#ff0000' };
  const intent = annotationIntent(baseline, { ...baseline, annotations: [changed, { ...line, id: 'two' }] });
  assert.ok(intent?.kind === 'annotate');
  assert.deepEqual(intent.added.map(item => item.id), ['one','two']);
  assert.deepEqual(intent.removed, ['one']);
  const queue = [fixture(intent).entry];
  assert.equal(previewAnnotations(baseline, actor, queue).annotations?.length, 2);
  assert.equal(previewAnnotations(baseline, { ...actor, id: 'other' }, queue), baseline);
  assert.equal(previewAnnotations(baseline, actor, [{ ...queue[0], terminal: true }]), baseline);
  assert.equal(baseline.annotations?.length, 1);
  assert.equal(annotationIntent(baseline, baseline), null);
  assert.throws(() => annotationIntent(baseline, { ...baseline, name: 'other' }));
  assert.throws(() => annotationIntent(baseline, { ...baseline, uri: 'file:///phone' }));
  assert.throws(() => annotationIntent(baseline, { ...baseline, annotations: [line, line] }));
  assert.throws(() => annotationIntent(baseline, { ...baseline, annotations: [{ ...line, text: 'data:image/jpeg;base64,abc' }] }));
});

it('posts exactly the route payload, requires the progress receipt and never resends pending or ambiguous commands', async () => {
  for (const [index, command] of [annotation, progress].entries()) {
    const f = fixture(command);
    const result = command.kind === 'progress' ? { status: 'ok', replayed: false } : { status: 'ok' };
    mock.post.mockResolvedValueOnce(Response.json({ result, refresh: 'pending' }));
    assert.equal(await f.send(), 'pending');
    assert.equal(await f.send(f.disk()[0]), 'uncertain');
    const [url, init] = mock.post.mock.calls[index];
    assert.equal(url, 'https://fixture.invalid/api/plan-command/' + command.kind);
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body, sheetBody({ ...scope, ...command }));
    assert.ok(body);
    assert.deepEqual(Object.keys(body).sort(), (command.kind === 'progress'
      ? ['changes','operation','plan','sourceRef'] : ['added','operation','plan','removed']));
  }
  mock.post.mockResolvedValueOnce(Response.json({ result: { status: 'ok' }, refresh: 'published' }));
  const missing = fixture(progress);
  assert.equal(await missing.send(), 'uncertain');
  assert.equal(await missing.send(missing.disk()[0]), 'uncertain');
  assert.equal(mock.post.mock.calls.length, 3);
});

it('preserves order on the same document without blocking unrelated sheets', () => {
  const entry = fixture(progress).entry;
  const barrier = progressReplayBarrier(100, [entry]);
  assert.ok(barrier.deadline(entry));
  assert.ok(!barrier.deadline(fixture({ ...progress, plan: 'other' }).entry));
  assert.ok(!barrier.deadline(fixture(annotation).entry));
  barrier.block(fixture(annotation).entry);
  assert.ok(barrier.deadline(fixture(annotation).entry));
});

it('opens an authenticated redacted sheet in the actual editor session and keeps the original edit identity', async () => {
  mock.post.mockResolvedValueOnce(Response.json(response));
  const enqueue = vi.fn(async () => {});
  const session = new ProgressSession({
    planId: plan, sourceRef, cacheRead: async () => null, cacheWrite: async () => {},
    pending: async () => [], owned: () => true, read, enqueue, newId: () => operation,
  });
  const current = await session.open();
  const [url, init] = mock.post.mock.calls[0];
  assert.equal(url, 'https://fixture.invalid/api/plan-command/read-progress');
  assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer test-token');
  assert.deepEqual(JSON.parse(String(init?.body)), { plan, sourceRef });
  assert.equal(current.elements[0].price, 0);
  await session.save({ ...current, elements: [{ ...current.elements[0], note: 'OK' }] });
  assert.deepEqual(enqueue.mock.calls[0], [{ id: operation, planId: plan, sourceRef, changes: [
    { target: 'elements', key: 'work', before: { note: null }, after: { note: 'OK' } },
  ] }]);
});

it('rejects financial fields, attachments, wrong scopes, old sessions and arbitrary media references', async () => {
  const replies = [
    { ...response, actor: org }, { ...response, sourceRef: 'different' }, { ...response, site: 'other' },
    { ...response, document: { ...doc, billed: { 'sheet:1': 52 } } },
    ...[{ price: 4 }, { price: 0 }, { docId: 'other' }, { note: 'file:///phone' },
      { blockers: [{ photos: [sourceRef] }] }].map(fields =>
      ({ ...response, document: { ...doc, elements: [{ ...element, ...fields }] } })),
  ];
  for (const reply of replies) {
    mock.post.mockResolvedValueOnce(Response.json(reply));
    await assert.rejects(read());
  }
  let live = true;
  mock.post.mockImplementationOnce(async () => { live = false; return Response.json(response); });
  await assert.rejects(read(() => live));
  mock.session.mockResolvedValueOnce({ userId: org, accessToken: 'other-session' });
  await assert.rejects(read());
  assert.equal(mock.post.mock.calls.length, replies.length + 1);
  const create = (after: unknown) => progressIntent({ id: operation, planId: plan, sourceRef,
    changes: [{ target: 'elements', key: element.id, before: null, after }] });
  assert.deepEqual(create({ ...element, price: 0 }), progress);
  assert.throws(() => create({ ...element, price: 5 }));
  assert.throws(() => create({ ...element, blockers: [{ photos: ['file:///phone'] }] }));
  assert.equal(sheetBody({ ...scope, ...progress, sourceRef: 'content://phone' }), null);
  assert.equal(sheetBody({ ...scope, ...progress, changes: [{ target: 'billed', key: 'sheet:1', before: null, after: 12 }] }), null);
});

it('keeps the active pilot away from legacy progress reads, financial caches, uploads and complete plan snapshots', () => {
  const app = readFileSync('app/plan-progress.tsx', 'utf8');
  assert.match(app, /cacheRead: \(\) => pilot \? Promise.resolve\(null\)/);
  assert.match(app, /return readNativeSheetProgress[\s\S]*return readNativeProgress/);
  assert.match(app, /if \(pilot\) throw Error[\s\S]*supabaseRestRpc\('read_project_mep'/);
  assert.match(app, /progressIntent\(operation\)[\s\S]*return;[\s\S]*apply_plan_progress/);
  const plans = readFileSync('hooks/queries/useChantiers.ts', 'utf8').split('const updateSitePlan = useCallback')[1];
  assert.match(plans, /if \(planWrites\)[\s\S]*annotationIntent\([\s\S]*await enqueueOperationDurable\([\s\S]*return;[\s\S]*queryClient.setQueryData/);
});
