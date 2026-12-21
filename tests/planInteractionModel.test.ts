import { describe, expect, it } from 'vitest';
import {
  PLAN_PIN_TOUCH_TARGET,
  calculatePdfFitScale,
  resolvePlanCanvasTapIntent,
  shouldRefitPdfOnResize,
} from '../vercel-app/app/web/plan-reserve-workspace/plan-interaction';
import { shouldRenderWorkspaceDetail } from '../vercel-app/app/web/plan-reserve-workspace/useResponsiveWorkspace';

describe('BuildTrack mobile plan interaction model', () => {
  it('fits the plan to the real viewport without artificial overscaling', () => {
    expect(calculatePdfFitScale(304, 760)).toBe(0.4);
    expect(calculatePdfFitScale(760, 760)).toBe(1);
    expect(calculatePdfFitScale(1200, 760)).toBe(1.2);
    expect(calculatePdfFitScale(0, 760)).toBe(1);
    expect(calculatePdfFitScale(476, 2800)).toBe(0.17);
    expect(calculatePdfFitScale(308, 2800)).toBe(0.11);
  });

  it('fits landscape and portrait drawings inside both available axes', () => {
    expect(calculatePdfFitScale(1080, 2800, 480, 1867)).toBe(480 / 1867);
    expect(calculatePdfFitScale(960, 800, 460, 1024)).toBe(460 / 1024);
    expect(calculatePdfFitScale(304, 8000, 400, 5200)).toBe(304 / 8000);
    expect(calculatePdfFitScale(1600, 800, 1200, 600)).toBe(1.2);
    // Keep actual layout precision, including on narrow screens and scans.
    for (const w of [288, 304, 390, 997, 1080, 1440]) {
      for (const h of [220, 400, 520, 800]) {
        for (const [width, height] of [[8000, 5200], [2800, 1867], [2480, 3508], [320, 240]]) {
          const fit = calculatePdfFitScale(w, width, h, height);
          expect(width * fit).toBeLessThanOrEqual(w + 1e-8);
          expect(height * fit).toBeLessThanOrEqual(h + 1e-8);
        }
      }
    }
  });

  it('responds to either dimension in fit mode and leaves manual zoom alone', () => {
    expect(shouldRefitPdfOnResize('fit', 390, 533)).toBe(true);
    expect(shouldRefitPdfOnResize('manual', 390, 533)).toBe(false);
    expect(shouldRefitPdfOnResize('fit', 390.1, 390.4)).toBe(false);
    expect(shouldRefitPdfOnResize('fit', 390, 0)).toBe(false);
    expect(shouldRefitPdfOnResize('fit', 390, 390, 480, 320)).toBe(true);
    expect(shouldRefitPdfOnResize('fit', 390, 390, 320, 480)).toBe(true);
    expect(shouldRefitPdfOnResize('manual', 390, 390, 320, 480)).toBe(false);
    expect(shouldRefitPdfOnResize('fit', 390, 533, 320, 0)).toBe(false);
    expect(shouldRefitPdfOnResize('fit', 390, 390, 320, 320)).toBe(false);
  });

  it('requires an explicit create mode before a canvas tap creates a reserve', () => {
    const base = {
      placementActive: false,
      moveMode: false,
      canMovePins: true,
      focusedReserveId: null,
      canCreate: true,
    };

    expect(resolvePlanCanvasTapIntent({ ...base, createModeActive: false })).toBe('none');
    expect(resolvePlanCanvasTapIntent({ ...base, createModeActive: true })).toBe('create-reserve');
    expect(resolvePlanCanvasTapIntent({ ...base, placementActive: true, createModeActive: true })).toBe('place-existing-pin');
    expect(resolvePlanCanvasTapIntent({ ...base, focusedReserveId: 'r1', createModeActive: true })).toBe('clear-focus');
    expect(resolvePlanCanvasTapIntent({ ...base, moveMode: true, focusedReserveId: 'r1', createModeActive: false })).toBe('move-focused-pin');
  });

  it('keeps detail media out of compact list mode and meets the touch target floor', () => {
    expect(shouldRenderWorkspaceDetail(true, false)).toBe(false);
    expect(shouldRenderWorkspaceDetail(true, true)).toBe(true);
    expect(shouldRenderWorkspaceDetail(false, false)).toBe(true);
    expect(PLAN_PIN_TOUCH_TARGET).toBeGreaterThanOrEqual(44);
  });
});
