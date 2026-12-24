import { describe, expect, it } from 'vitest';
import { walls } from '../lib/copilot/plan-enclosures';
import { wallMask } from '../lib/copilot/plan-extract-raster';

// Independent pixel-by-pixel oracle for the single-line pass.
function reference(gray: Uint8Array, width: number, height: number, min: number, gap: number) {
  const mask = new Uint8Array(gray.length);
  function paint(rows: number, cols: number, dy: number, dx: number) {
    for (let row = 0; row < rows; row++) {
      let start = 0, last = 0;
      for (let col = 0; col <= cols; col++) {
        if (col < cols && gray[row * dy + col * dx] < 190) continue;
        if (col - start >= min) {
          const left = last && start - last <= gap ? last : Math.max(0, start - 1);
          for (let i = left; i <= col && i < cols; i++) mask[row * dy + i * dx] = 1;
          last = col;
        }
        start = col + 1;
      }
    }
  }
  paint(height, width, width, 1);
  paint(width, height, 1, width);
  return mask;
}

describe('wall runs on sparse and dense drawings', () => {
  it('keeps short, exact and longer strokes at every sampling offset, including page edges', () => {
    const width = 131, height = 97, gray = new Uint8Array(width * height);
    const sheet = { width, height, pixels: new Uint32Array(gray.length) };
    for (const min of [6, 11, 19]) {
      gray.fill(255);
      for (let row = 0; row < height; row++) {
        const start = row % min;
        const length = min + row % 3 - 1;
        const from = row * width + start;
        gray.fill(189, from, from + length);
        gray.fill(0, from + length + 4, from + length + 4 + min);
        gray.fill(42, (row + 1) * width - length, (row + 1) * width);
      }
      const result = walls(sheet, gray, [], p => p, false, 190, min / width, 4 / width, true);
      expect(result).toEqual(reference(gray, width, height, min, 4));
    }
  });

  it('does not skip a tolerable antialiased pixel exactly at a probe', () => {
    const width = 47, height = 32;
    const pixels = new Uint32Array(width * height).fill(0xffffffff);
    const y = 11 * width;
    // The tenth pixel after the white margin lies inside the wall.
    pixels.fill(0xff000000, y + 15, y + 26);
    pixels[y + 20] = 0xffc7c7c7;
    const sheet = { width, height, pixels };
    expect(wallMask(sheet, 155, 10, 4)[y + 20]).toBe(1);
    expect(wallMask(sheet, 155, 10, 0)[y + 20]).toBe(0);
    pixels[y + 20] = 0xffc8c8c8;
    expect(wallMask(sheet, 155, 10, 4)[y + 20]).toBe(0);
  });
});
