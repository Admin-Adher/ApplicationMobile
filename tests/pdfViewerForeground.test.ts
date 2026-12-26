import { describe, it } from 'vitest';
import { strict as assert } from 'node:assert';
import { URL } from 'node:url';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { reusePdfRuntime } from '../lib/pdfjsRuntime';

const viewer = readFileSync(new URL('../components/PdfPlanViewer.tsx', import.meta.url), 'utf8');
const sheet = readFileSync(new URL('../components/copilot/MobileCopilot.tsx', import.meta.url), 'utf8');

describe('Native PDF while the plan reader covers it', () => {
  it('encodes a complete bundled runtime once and retries a missing or changed asset', () => {
    let calls = 0;
    const encode = reusePdfRuntime((source, worker) => ({ source, worker, call: ++calls }));
    const first = encode('module', 'worker');
    assert.equal(encode('module', 'worker'), first);
    assert.notEqual(encode('module', null), encode('module', null));
    assert.notEqual(encode(null, 'worker'), encode(null, 'worker'));
    assert.equal(encode('module', 'worker'), first);
    const changed = encode('module', 'other');
    assert.notEqual(changed, first);
    assert.notEqual(encode('new', 'other'), changed);
    assert.equal(calls, 7);
    assert.ok(viewer.includes('inlinePdfRuntime(pdfJsSource, pdfJsWorkerSource)'));
    assert.ok(viewer.includes('const safePlanUri = serializeForInlineScript(planUri)'));
  });

  it('runs the actual WebView continuation exactly once, or discards it on a new render', () => {
    const start = viewer.indexOf('var readerForeground=false;');
    const end = viewer.indexOf('var pendingRaster=null;', start);
    assert.ok(start >= 0 && end > start);
    const scope = {
      window: {} as { setReaderForeground(visible: boolean): void },
      renderRequestId: 1,
      continueDrawing: undefined as unknown as (id: number, step: () => void) => void,
    };
    runInNewContext(viewer.slice(start, end), scope);
    const events: string[] = [];
    scope.continueDrawing(1, () => events.push('first'));
    scope.window.setReaderForeground(true);
    scope.continueDrawing(1, () => events.push('rest'));
    scope.window.setReaderForeground(true);
    assert.deepEqual(events, ['first']);
    scope.window.setReaderForeground(false);
    scope.window.setReaderForeground(false);
    assert.deepEqual(events, ['first', 'rest']);
    scope.window.setReaderForeground(true);
    scope.continueDrawing(1, () => events.push('stale'));
    scope.renderRequestId++;
    scope.window.setReaderForeground(false);
    scope.continueDrawing(1, () => events.push('stale'));
    scope.continueDrawing(2, () => events.push('next'));
    assert.deepEqual(events, ['first', 'rest', 'next']);
  });

  it('resumes the original viewer on sheet cleanup and preserves precision, access checks and source ownership', () => {
    assert.ok(sheet.includes('const viewer = viewerRef?.current;'));
    assert.ok(sheet.includes('return () => viewer?.setReaderForeground?.(false);'));
    assert.ok(viewer.includes('setReaderForeground(readerForeground.current);'));
    assert.ok(viewer.includes('renderTask.onContinue=function(step){continueDrawing(requestId,step);}'));
    assert.ok(viewer.includes('var INITIAL_RENDER_QUALITY=2;'));
    assert.ok(viewer.includes('var MAX_ADAPTIVE_RENDER_QUALITY=4;'));
    assert.ok(viewer.includes('if (bridge.current.source === webViewSource) bridge.current.onMessage(event);'));
    assert.ok(viewer.includes('if (!canCreate) return;'));
    assert.ok(viewer.includes('if (!canMovePins || !reserves.some('));
    assert.ok(viewer.includes('if (!canAnnotate) {'));
    assert.ok(viewer.includes('if (expected === activeFallbackKeyRef.current)'));
  });
});
