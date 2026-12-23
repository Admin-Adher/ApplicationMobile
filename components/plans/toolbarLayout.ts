/** Use the actual tab content width. Expo's tablet sidebar and safe areas
 * are outside it, and both side panels must leave a usable document column. */
export function planToolbarLayout(width: number, height: number, fontScale: number,
  reservePanel: number, railWidth: number) {
  const scale = Math.max(1, fontScale);
  const landscape = height < 420;
  const tablet = !landscape && width >= reservePanel + 360;
  const rail = tablet && width >= reservePanel + railWidth + 420;
  const column = width - (tablet ? reservePanel : 0) - (rail ? railWidth : 0);
  const inline = landscape && column >= 496;
  const actionWidth = inline ? column - 256 : column - 24;
  // Two 120 dp action bases, an options button and two 4 dp gaps.
  const showLabels = actionWidth >= 56 + 240 * scale;
  return {
    tablet, rail, inline, landscape, showLabels,
    showProgressLabel: actionWidth >= 480 * scale,
    progressInMenu: showLabels && actionWidth < 108 + 240 * scale,
    compact: height < 620 || scale > 1.4,
    // Use the full picker in place of cropped building, level and plan chips.
    usePicker: width < 720 * scale,
  };
}
