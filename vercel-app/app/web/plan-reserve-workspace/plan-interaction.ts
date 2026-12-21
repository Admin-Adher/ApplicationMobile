export const PLAN_PIN_TOUCH_TARGET = 44;

export type PdfZoomMode = 'fit' | 'manual';

export type PlanCanvasTapIntent =
  | 'place-existing-pin'
  | 'move-focused-pin'
  | 'clear-focus'
  | 'create-reserve'
  | 'none';

export function calculatePdfFitScale(
  viewportWidth: number,
  pageWidth: number,
  viewportHeight?: number,
  pageHeight?: number,
) {
  if (![viewportWidth, pageWidth].every(value => Number.isFinite(value) && value > 0)) return 1;
  const widthScale = viewportWidth / pageWidth;
  if (viewportHeight === undefined || pageHeight === undefined) return Math.min(1.2, widthScale);
  if (![viewportHeight, pageHeight].every(value => Number.isFinite(value) && value > 0)) return 1;
  // Keep the full precision for layout. A minimum scale or rounded percentage
  // can introduce a scrollbar even on a page that should fit exactly.
  return Math.min(1.2, widthScale, viewportHeight / pageHeight);
}

export function shouldRefitPdfOnResize(
  mode: PdfZoomMode,
  previousWidth: number,
  nextWidth: number,
  previousHeight = 1,
  nextHeight = 1,
) {
  return mode === 'fit'
    && Number.isFinite(nextWidth)
    && Number.isFinite(nextHeight)
    && nextWidth > 0
    && nextHeight > 0
    && (Math.round(previousWidth) !== Math.round(nextWidth)
      || Math.round(previousHeight) !== Math.round(nextHeight));
}

export function resolvePlanCanvasTapIntent({
  placementActive,
  moveMode,
  canMovePins,
  focusedReserveId,
  canCreate,
  createModeActive,
}: {
  placementActive: boolean;
  moveMode: boolean;
  canMovePins: boolean;
  focusedReserveId?: string | null;
  canCreate: boolean;
  createModeActive: boolean;
}): PlanCanvasTapIntent {
  if (placementActive) return 'place-existing-pin';
  if (moveMode && canMovePins && focusedReserveId) return 'move-focused-pin';
  if (focusedReserveId) return 'clear-focus';
  if (canCreate && createModeActive) return 'create-reserve';
  return 'none';
}
