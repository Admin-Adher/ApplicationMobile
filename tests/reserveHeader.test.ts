import { describe, expect, it } from 'vitest';
import { reserveHeaderLayout } from '../components/reserveHeaderLayout';

describe('Réserves toolbar inside the usable tab viewport', () => {
  it('keeps the complete filter row under search on a 360 × 806 Android display', () => {
    const height = 806 - 41 - 72 - 48;
    expect(reserveHeaderLayout({width: 360, height}, 1, false)).toMatchObject({
      shortViewport: false, inlineTools: false, scrollTools: false, compactBatch: true,
    });
  });

  it('moves secondary tools into the list before sacrificing search or the results', () => {
    const panel = {width: 320, height: 568 - 24 - 72 - 48};
    expect(reserveHeaderLayout(panel, 1, false).scrollTools).toBe(false);
    expect(reserveHeaderLayout(panel, 1.55, false)).toMatchObject({
      scrollTools: true, inlineTools: false, shortPlaceholder: true,
    });
  });

  it('uses the space left by the side inset in landscape', () => {
    const panel = {width: 568 - 48, height: 320 - 24 - 72};
    expect(reserveHeaderLayout(panel, 1, false)).toMatchObject({
      shortViewport: true, inlineTools: true, scrollTools: false, compactBatch: true,
    });
    expect(reserveHeaderLayout(panel, 1.3, false).scrollTools).toBe(true);
  });

  it.each([320, 360, 568, 844])('keeps the input visible when the keyboard opens at width %i', width => {
    const panel = {width, height: 185};
    expect(reserveHeaderLayout(panel, 1, true)).toMatchObject({
      searchOnly: true, inlineTools: false, scrollTools: false,
    });
    expect(reserveHeaderLayout(panel, 1, false).searchOnly).toBe(false);
  });

  it('keeps batch labels only when the measured width can accommodate them', () => {
    const panel = {width: 768 - 80, height: 980};
    expect(reserveHeaderLayout(panel, 1, false).compactBatch).toBe(false);
    expect(reserveHeaderLayout(panel, 1.3, false).compactBatch).toBe(true);
  });
});
