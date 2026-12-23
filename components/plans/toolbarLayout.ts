export const PLAN_TOOL_MAX_WIDTH = 200;
export const PLAN_INLINE_TITLE_WIDTH = 282;

/** Use the actual tab content width. Expo's tablet sidebar and safe areas
 * are outside it, and both side panels must leave a usable document column. */
export function planToolbarLayout(width: number, height: number, fontScale: number,
  reservePanel: number, railWidth: number) {
  const scale = Math.max(1, fontScale);
  const landscape = height < 420;
  const tablet = !landscape && width >= reservePanel + 360;
  const rail = tablet && width >= reservePanel + railWidth + 420;
  const column = width - (tablet ? reservePanel : 0) - (rail ? railWidth : 0);
  const inline = landscape && column >= PLAN_INLINE_TITLE_WIDTH + 18 + 5 * 48 + 4 * 4;
  // Reserve exact space for the document title, chat shortcut, options and gaps.
  // Keep the labels of both primary tools on one line even with large text.
  const button = 48;
  const gap = 4;
  const actionWidth = column - (inline ? PLAN_INLINE_TITLE_WIDTH + 18 + button + gap : 24);
  // Icon + gap + padding = 32 dp. The longest translated label fits in 82 dp at 100%.
  const namedWidth = Math.max(120, 32 + Math.ceil(82 * scale));
  const primarySpace = 2 * namedWidth + button + 2 * gap;
  const showLabels = namedWidth <= PLAN_TOOL_MAX_WIDTH && actionWidth >= primarySpace;
  return {
    tablet, rail, inline, landscape, showLabels,
    // Keep at least 232 dp for the arrows + selected plan. Narrow screens
    // move the existing pin size controls into the plan's options sheet.
    pinControlsInline: !landscape && column >= 24 + 232 + 52 + 160 && scale <= 1.4,
    showProgressLabel: showLabels && actionWidth >= primarySpace + namedWidth + gap,
    progressInMenu: showLabels && actionWidth < primarySpace + button + gap,
    compact: height < 620 || scale > 1.4,
    // Use the full picker in place of cropped building, level and plan chips.
    usePicker: width < 720 * scale,
  };
}
