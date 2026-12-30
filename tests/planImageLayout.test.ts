import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it } from 'vitest';
import { planImageLayout } from '../lib/copilot/plan-image-layout';

it('publishes the measured original image once in either native event order', () => {
  const page = {};
  const before = planImageLayout();
  assert.equal(before.decoded(page, 1920, 1080), undefined);
  assert.equal(before.layout(page, 0, 340), undefined);
  assert.equal(before.layout(page, 620, 340), 1920 / 1080);
  assert.equal(before.layout(page, 340, 620), undefined);
  const after = planImageLayout();
  assert.equal(after.layout(page, 620, 340), undefined);
  assert.equal(after.decoded(page, 1920, 1080), 1920 / 1080);
});

it('does not unlock for the previous page, a failed load or invalid dimensions', () => {
  const old = {}, next = {};
  const replaced = planImageLayout();
  assert.equal(replaced.decoded(old, 500, 300), undefined);
  assert.equal(replaced.layout(next, 600, 400), undefined);
  assert.equal(replaced.decoded(next, 0, 300), null);
  assert.equal(replaced.decoded(next, 500, Number.NaN), null);
  assert.equal(replaced.decoded(next, 500, 300), 500 / 300);
  const failed = planImageLayout();
  failed.decoded(old, 500, 300);
  failed.clear();
  assert.equal(failed.layout(old, 600, 400), undefined);
});

it('skips only the empty Android V2 PDF shell and keeps the original measured image and bridge checks', () => {
  const source = (p:string) => readFileSync(resolve(import.meta.dirname,'../components',p),'utf8');
  const viewer = source('PdfPlanViewer.tsx');
  assert.match(viewer, /waitForDocument = process\.env\.EXPO_PUBLIC_PLAN_READER_V2 === '1' &&\s*Platform\.OS === 'android' && !isImagePlan && !html/);
  assert.ok(viewer.includes('if (bridge.current.source === webViewSource) bridge.current.onMessage(event);'));
  const preview = source('copilot/MobilePlanPreview.tsx');
  assert.ok(preview.includes('if (!parallel && !(w > 0 && h > 0)) return null;'));
  assert.ok(preview.includes('const bitmap = React.useMemo('));
  assert.ok(preview.includes('if (live.imageSource !== imageSource) return;'));
  assert.ok(preview.includes('if (callbacks.current.imageSource === imageSource)'));
  assert.ok(preview.includes('size.layout(live.imageSource, width, height)'));
  assert.ok(preview.includes('size.decoded(imageSource, source?.width ?? 0, source?.height ?? 0)'));
  assert.ok(preview.includes('if (callbacks.current.imageSource !== imageSource) size.clear();'));
  assert.ok(preview.includes('width: w, height: h, left, top'));
  assert.ok(preview.includes('resizeMode="contain"'));
  const sheet = source('copilot/MobilePlan.tsx');
  assert.ok(sheet.includes('const ready = !!preview && preview.images[0] === decoded;'));
});
