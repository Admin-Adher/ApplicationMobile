import { describe, expect, it } from 'vitest';
import { planToolbarLayout } from '../components/plans/toolbarLayout';

describe('Plans responsive toolbars', () => {
  it('keeps both main actions named at 360 dp and the progress shortcut in options', () => {
    expect(planToolbarLayout(360, 685, 1, 340, 260)).toMatchObject({
      showLabels: true, progressInMenu: true, usePicker: true, tablet: false, inline: false,
    });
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
        for (const fontScale of [1, 1.15, 1.35, 2]) {
          const ui = planToolbarLayout(width, height, fontScale, 340, 260);
          const column = width - (ui.tablet ? 340 : 0) - (ui.rail ? 260 : 0);
          const chat = ui.inline ? 46 + 4 : 0;
          const progress = ui.progressInMenu ? 0 : (ui.showProgressLabel ? 140 : 48) + 4;
          const primary = ui.showLabels ? 240 : 94;
          expect(primary + 8 + chat + progress + 48).toBeLessThanOrEqual(column - (ui.inline ? 204 : 24));
        }
      }
    }
  });
});
