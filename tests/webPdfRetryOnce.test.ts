import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ScriptTarget, transpileModule } from 'typescript';
import { afterEach, it, vi } from 'vitest';
import { boundedRead } from '../vercel-app/lib/bounded-read';

const page = readFileSync('vercel-app/app/web/page.tsx', 'utf8');
function part(start: string, end: string) {
  const from = page.indexOf(start), to = page.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, start);
  return page.slice(from, to);
}
function compile(source: string) {
  return transpileModule(source, { compilerOptions: { target: ScriptTarget.ES2022 } }).outputText;
}

// Use the actual selection, loading code and click handler. A failed PDF used
// to clear its own grant and remount a reader with a fresh retry counter.
const reader = part('function WebPdfPlan(', 'function useWebPdfAccess(');
const load = compile(part('async function loadPlan() {', 'void loadPlan();') + '\nloadPlan();');
const retry = compile(part('function retryPdfLoad()', 'const openingFailed =') + '\nretryFailedPlan;');
const selection = compile(part('const retrySelectedMedia =', 'const selectedPlanResolvedUri =') + '\nretrySelectedMedia;');
const getPage = compile(part('useEffect(() => {\n    if (!pdfDocument) return;', '}, [pdfDocument, pageNumber]);') + '});');
const uri = 'https://fixture.invalid/drawing.pdf?X-Amz-Signature=private-fixture';
const failure = new Error('Cannot open ' + uri);

afterEach(() => { vi.useRealTimers(); });

for (const mode of ['managed', 'delegated', 'local']) {
  it('only retries a failed ' + mode + ' PDF on one deliberate click', async () => {
    const source = mode === 'local' ? 'blob:local' : 'btmedia://fixture';
    const delegated = vi.fn(), resolve = vi.fn(), reopen = vi.fn();
    const pilotPdf = mode === 'delegated';
    const selected = runInNewContext(selection, {
      pilotPdf, jointRead: undefined, delegatedMedia: { retry: delegated }, legacyMedia: { source },
      isRegistryBackedRef: (ref: string) => ref.startsWith('btmedia://'), retryPrivateMedia: resolve,
    });
    const log = vi.fn(), setError = vi.fn(), setLoading = vi.fn();
    const open = vi.fn(() => ({ loadingTask: { promise: Promise.reject(failure) } }));
    const context = {
      uri: mode === 'local' ? source : uri, isImage: false, cancelled: false, allowExternalOpen: !pilotPdf,
      firstPdf:{}, transfer: undefined,
      onRetryMedia: pilotPdf ? undefined : selected, onManualMediaRetry: pilotPdf ? selected : undefined,
      console: { warn: log, error: log, log }, boundedRead, loadPdfJs: async () => ({}),
      createDedicatedPdfLoadingTask: open, pdfSession: null, paintedSheet: {}, pdfPageRef: {}, imageRef: {},
      setPartialPaint: vi.fn(), setPdfDocument: vi.fn(), setLoading, setError,
      fitModeRef: {}, setScale: vi.fn(), setPageSize: vi.fn(), setRetryVersion: reopen,
    };
    const calls = () => [resolve, delegated, reopen].map(spy => spy.mock.calls.length);
    await runInNewContext(load, context);
    assert.deepEqual(calls(), [0, 0, 0]);
    assert.equal(setError.mock.lastCall?.[0], true);
    assert.equal(setLoading.mock.lastCall?.[0], false);
    const click = runInNewContext(retry, context);
    click();
    const expected = [Number(mode === 'managed'), Number(pilotPdf), Number(mode === 'local')];
    assert.deepEqual(calls(), expected);
    if (mode === 'managed') {
      assert.equal(resolve.mock.calls[0][0], source);
      assert.equal(resolve.mock.calls[0][1].priority, 'critical');
    }
    // A second failure after an explicit retry must leave the reader stopped.
    await runInNewContext(load, { ...context, pdfSession: null });
    assert.equal(open.mock.calls.length, 2);
    assert.deepEqual(calls(), expected);
    assert.equal(log.mock.calls.length, 0);
  });
}

it('gives the worker only fresh bytes during a timed opening and never falls back to the URL', async () => {
  const data = new TextEncoder().encode('%PDF-1.6');
  const readTimingPdf = vi.fn().mockResolvedValueOnce({ data }).mockRejectedValueOnce(failure);
  const open = vi.fn((_pdf: unknown, _source: unknown) => ({ loadingTask: { promise: Promise.reject(failure) } }));
  const context = {
    uri, isImage: false, cancelled: false, firstPdf:{}, transfer: new AbortController(), readTimingPdf,
    boundedRead, loadPdfJs: async () => ({}), createDedicatedPdfLoadingTask: open,
    pdfSession: null, paintedSheet: {}, pdfPageRef: {}, imageRef: {}, setPartialPaint: vi.fn(),
    setPdfDocument: vi.fn(), setLoading: vi.fn(), setError: vi.fn(),
  };
  await runInNewContext(load, context);
  assert.equal(open.mock.calls.length, 1);
  assert.deepEqual(open.mock.calls[0][1], { data });
  await runInNewContext(load, { ...context, pdfSession: null });
  assert.equal(readTimingPdf.mock.calls.length, 2);
  assert.equal(open.mock.calls.length, 1);
  assert.equal(context.setError.mock.lastCall?.[0], true);
});

it('offers the same retry with or without a cached preview and never logs signed PDF errors', () => {
  assert.equal(reader.match(/onClick=\{retryFailedPlan\}/g)?.length, 2);
  assert.doesNotMatch(reader, /console\.(?:warn|error|log|debug|info)\s*\(/);
});

it('stops a stalled page lookup without automatically renewing the grant', async () => {
  vi.useFakeTimers();
  const setError = vi.fn(), setLoading = vi.fn(), retryMedia = vi.fn(), lookup = vi.fn(() => new Promise(() => {}));
  runInNewContext(getPage, {
    useEffect: (run: () => void) => run(), pdfDocument: { getPage: lookup }, pageNumber: 1, boundedRead,
    renderTaskRef: {}, paintedSheet: {}, pdfPageRef: {}, setPartialPaint: vi.fn(), setRenderReady: vi.fn(),
    setError, setLoading, onRetryMedia: retryMedia, onManualMediaRetry: retryMedia,
  });
  await vi.advanceTimersByTimeAsync(20_001);
  assert.equal(lookup.mock.calls.length, 1);
  assert.equal(setError.mock.lastCall?.[0], true);
  assert.equal(setLoading.mock.lastCall?.[0], false);
  assert.equal(retryMedia.mock.calls.length, 0);
});
