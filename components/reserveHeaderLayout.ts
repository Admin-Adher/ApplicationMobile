// Coordinates are measured inside the tab scene. Bottom tabs, side navigation
// and horizontal safe areas have already been taken out of these bounds.
export function reserveHeaderLayout(
  panel: {width: number; height: number}, fontScale: number, searchFocused: boolean,
) {
  const scale = Math.max(1, fontScale);
  const shortViewport = panel.height < 380 + 100 * (scale - 1);
  const searchOnly = searchFocused && panel.height < 300;
  // Two columns need room for search plus three 48 dp tools and a status.
  const inlineTools = !searchOnly && panel.width >= 520 + 120 * (scale - 1);
  return {
    shortViewport, searchOnly, inlineTools,
    shortPlaceholder: panel.width < 350 || inlineTools || scale > 1.1,
    scrollTools: shortViewport && !inlineTools && !searchOnly,
    compactBatch: panel.width < 630 * scale,
  };
}
