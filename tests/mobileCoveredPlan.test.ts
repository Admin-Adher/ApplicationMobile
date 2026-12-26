import { describe, it } from 'vitest';
import { strict as assert } from 'node:assert';
import { URL } from 'node:url';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const viewer = readFileSync(new URL('../components/PdfPlanViewer.tsx', import.meta.url), 'utf8');
const drawing = readFileSync(new URL('../components/copilot/MobilePlanPreview.tsx', import.meta.url), 'utf8');

function canvas(fail = false) {
  const events: string[] = [];
  const scope = {
    window: {} as { setReaderForeground(visible: boolean): void },
    post: ({ count }: { count: number }) => events.push('pages ' + count),
    renderPage: (page: number) => {
      events.push('render ' + page);
      return fail ? Promise.reject(new Error('bad page')) : Promise.resolve(true);
    },
    showFirstPage: undefined as unknown as (doc: { numPages: number }) => Promise<boolean>,
    renderRequestId: 1, pdfDoc: null, pageCount: 0,
  };
  const start = viewer.indexOf('var readerForeground=false;');
  const end = viewer.indexOf('var pendingRaster=null;', start);
  assert.ok(start >= 0 && end > start);
  runInNewContext(viewer.slice(start, end), scope);
  return { scope, events, cover: scope.window.setReaderForeground };
}

describe('PDF startup while the native reader is in front', () => {
  it('does not parse or paint the first page until the same document is uncovered', async () => {
    const { scope, events, cover } = canvas();
    const document = { numPages: 12 };
    cover(true);
    const started = scope.showFirstPage(document);
    cover(true);
    await Promise.resolve();
    assert.deepEqual(events, []);
    assert.equal(scope.pdfDoc, null);
    cover(false);
    cover(false);
    assert.equal(await started, true);
    assert.equal(scope.pdfDoc, document);
    assert.deepEqual(events, ['pages 12', 'render 1']);
    assert.ok(viewer.includes('}).then(showFirstPage).then(function(){'));
  });

  it('starts visible documents immediately and propagates the original render failure', async () => {
    const { scope, events, cover } = canvas(true);
    const started = scope.showFirstPage({ numPages: 4 });
    assert.deepEqual(events, ['pages 4', 'render 1']);
    cover(true);
    cover(false);
    await assert.rejects(started, /bad page/);
    assert.equal(events.length, 2);
    cover(true);
    const deferred = scope.showFirstPage({ numPages: 5 });
    cover(false);
    await assert.rejects(deferred, /bad page/);
    assert.equal(events.length, 4);
  });

  it('bounds the initial Android hold and never clears an already submitted source', () => {
    const start = viewer.indexOf('const setReaderForeground = useCallback(');
    const end = viewer.indexOf('useImperativeHandle(ref', start);
    assert.ok(start >= 0 && end > start);
    const script = viewer.slice(start, end).replace('visible: boolean', 'visible');
    const delayed: boolean[] = [];
    const scope = {
      useCallback: (callback: unknown) => callback,
      readerForeground: { current: false }, submitted: { current: false },
      Platform: { OS: 'android' }, deferredCapture: { current: null },
      setHoldPdfBoot: (hold: boolean) => delayed.push(hold),
      inject: () => {},
    };
    const cover = runInNewContext(script + '\nsetReaderForeground', scope);
    cover(true);
    cover(true);
    cover(false);
    scope.submitted.current = true;
    cover(true);
    cover(false);
    assert.deepEqual(delayed, [true, false, false, false]);
    scope.Platform.OS = 'ios';
    scope.submitted.current = false;
    cover(true);
    assert.equal(delayed.length, 4);
    assert.ok(viewer.includes('submitted.current = !!html;'));
    assert.ok(viewer.includes('() => !delayPdfBoot && resolvedUri'));
    assert.ok(viewer.includes('setTimeout(() => setHoldPdfBoot(false), 10_000)'));
    assert.ok(viewer.includes('return () => clearTimeout(timer);'));
  });

  it('keeps new pins independent from the bitmap and ignores superseded image events', () => {
    assert.ok(drawing.includes('const bitmap = React.useMemo'));
    assert.ok(drawing.includes('[parallel, scale, w, h, left, top]'));
    assert.match(drawing,/parallel && \(scale === 1 .*return StyleSheet\.absoluteFill/);
    assert.ok(drawing.includes('style={imageStyle}'));
    assert.ok(drawing.includes('[imageSource, copy.page, page, imageStyle, parallel, size]'));
    assert.ok(drawing.includes('live.imageSource !== imageSource'));
    assert.ok(drawing.includes('callbacks.current.imageSource === imageSource'));
    assert.ok(drawing.indexOf('layer.items.map(pin =>') > drawing.indexOf('{bitmap}'));
  });
});
