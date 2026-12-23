import { describe, expect, it } from 'vitest';
import { firstFrame, LOOP_MS, reflectionsFrame, startupCopy } from '../lib/startup-reflections';
import { scene } from '../lib/startup-scene';

describe('Reflections startup artwork', () => {
  it('uses complete loading labels, including the French final t', () => {
    expect(startupCopy.fr.loading).toBe('Chargement…');
    expect(startupCopy.en.loading).toBe('Loading…');
    expect(startupCopy.es.loading).toBe('Cargando…');
  });

  it('renders a complete first frame and loops without changing the end pose', () => {
    expect(reflectionsFrame(LOOP_MS)).toEqual(firstFrame);
    expect(reflectionsFrame(LOOP_MS * 10 + 250)).toEqual(reflectionsFrame(250));
    expect(firstFrame.birds.match(/M/g)).toHaveLength(3);
    for (const [part, path] of Object.entries(reflectionsFrame(200))) {
      expect(path).not.toBe(firstFrame[part as keyof typeof firstFrame]);
    }
  });

  it('keeps the hook connected to the hoist throughout the cycle', () => {
    for (let ms = 0; ms < LOOP_MS; ms += 40) {
      const frame = reflectionsFrame(ms);
      const points = (d: string) => (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
      const [x1, y1, endX1, endY1, x2, y2, endX2, endY2] = points(frame.cables);
      const [hookX, hookY] = points(frame.hook);
      expect(x2 - x1).toBeCloseTo(3.2, 1);
      expect(endY1).toBeGreaterThan(y1);
      expect(y1).toBe(y2);
      expect(endY1).toBe(endY2);
      expect(hookX).toBeCloseTo((endX1 + endX2) / 2, 1);
      expect(hookY).toBeCloseTo(endY1 + 9, 1);
      expect(Object.values(frame).join('')).not.toMatch(/NaN|undefined|Infinity/);
    }
  });

  it('clips the light to the individual panes on each of the three buildings', () => {
    expect(scene.buildings.map(b => b.windows.match(/Z/g)?.length)).toEqual([168, 240, 96]);
    for (const building of scene.buildings) {
      expect(building.windows).not.toMatch(/NaN|undefined|Infinity/);
      expect(building.shapes.length).toBeLessThan(40);
    }
  });
});
