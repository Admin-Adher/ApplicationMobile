import { describe, expect, it } from 'vitest';
import { planToolbarLayout, PLAN_TOOL_MAX_WIDTH } from '../components/plans/toolbarLayout';

describe('Plans responsive toolbars', () => {
  it('keeps both main actions named at 360 dp and the progress shortcut in options', () => {
    expect(planToolbarLayout(360, 685, 1, 340, 260)).toMatchObject({
      showLabels: true, progressInMenu: true, usePicker: true, tablet: false, inline: false,
    });
  });
  it('keeps the short labels on small phones and through 130% at 360 dp', () => {
    expect(planToolbarLayout(320, 448, 1, 340, 260).showLabels).toBe(true);
    expect(planToolbarLayout(360, 645, 1.3, 340, 260).showLabels).toBe(true);
    expect(planToolbarLayout(360, 645, 1.5, 340, 260).showLabels).toBe(false);
  });
  it('accounts for the tablet sidebar and never allocates a rail on top of the document', () => {
    expect(planToolbarLayout(768 - 72, 948, 1, 340, 260).tablet).toBe(false);
    expect(planToolbarLayout(1024 - 72, 700, 1, 340, 260)).toMatchObject({ tablet: true, rail: false });
    expect(planToolbarLayout(1280 - 72, 700, 1, 340, 260)).toMatchObject({ tablet: true, rail: true });
  });
  it('keeps a full-width document on a short landscape phone with side insets', () => {
    expect(planToolbarLayout(844 - 72 - 48, 350, 1.3, 340, 260)).toMatchObject({
      tablet: false, rail: false, landscape: true, inline: true,
    });
  });
  it('keeps all action targets within the measured column across font sizes', () => {
    for (const width of [300, 320, 360, 390, 412, 480, 520, 568, 640, 696, 700, 768, 1024, 1250]) {
      for (const height of [260, 568, 726]) {
        for (const fontScale of [1, 1.15, 1.3, 1.35, 1.5, 2, 2.5]) {
          const ui = planToolbarLayout(width, height, fontScale, 340, 260);
          const column = width - (ui.tablet ? 340 : 0) - (ui.rail ? 260 : 0);
          const available = column - (ui.inline ? 204 : 24);
          const named = (ui.showLabels ? 2 : 0) + Number(ui.showProgressLabel);
          const fixed = 1 + Number(ui.inline) + (ui.showLabels ? 0 : 2)
            + Number(!ui.progressInMenu && !ui.showProgressLabel);
          const remaining = available - fixed * 48 - (fixed + named - 1) * 4;
          expect(remaining).toBeGreaterThanOrEqual(0);
          if (named) {
            const each = Math.min(PLAN_TOOL_MAX_WIDTH, remaining / named);
            expect(each).toBeGreaterThanOrEqual(32 + 82 * fontScale);
          }
        }
      }
    }
  });
});
