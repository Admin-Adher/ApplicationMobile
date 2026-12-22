import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const base = 'lib/plan-progress/editor/';
const file = (name: string) => readFileSync(base + name, 'utf8');
const app = file('app.js');
const shell = file('shell.html');

function dock(mode: string, count: number, canFinish = true) {
  const elements: Record<string, { hidden?: boolean; disabled?: boolean; setAttribute: () => void }> = {};
  const code = app.slice(app.indexOf('function updateDraftUI()'), app.indexOf('function setTool('));
  runInNewContext(code + '\nupdateDraftUI();', {
    $: (name: string) => elements[name] ??= { setAttribute() {} },
    mode,
    drawing: { points: Array(count).fill({ x: 0, y: 1 }), canFinish: () => canFinish },
    allowUnscaled: true,
    document: { querySelector: () => true },
    icon: () => '',
  });
  return elements;
}

describe('MEP navigation and drawing', () => {
  it('uses the existing reference dialog from the map and hides the shortcut while drawing', () => {
    const target = shell.match(/id="layersShortcut" data-proxy="([^"]+)"/)?.[1];
    expect(target).toBe('openMepLayers');
    expect(file('plan-layers.js')).toContain("button.id='" + target + "'");
    expect(file('plan-layers.css')).toContain('.terrain-mode.is-drawing #layersShortcut{display:none}');
    expect(shell).toContain('aria-controls="mepLayersDialog"');
    expect(shell).toContain('aria-label="Retirer le dernier point du tracé"');
  });

  it('keeps Finish available during manual tracing and enables it only after enough points', () => {
    for (const mode of ['line', 'area']) {
      const min = mode === 'line' ? 2 : 3;
      const empty = dock(mode, 0);
      expect(empty.drawingDock.hidden).toBe(false);
      expect(empty.removeLastPoint.disabled).toBe(true);
      expect(empty.finishDrawing.hidden).toBe(false);
      expect(dock(mode, min - 1).finishDrawing.disabled).toBe(true);
      expect(dock(mode, min).finishDrawing.disabled).toBe(false);
      expect(dock(mode, min, false).finishDrawing.hidden).toBe(true);
    }
    expect(dock('select', 0, false).drawingDock.hidden).toBe(true);
  });

  it('fits the three drawing actions in 320 CSS pixels, with room for borders and gaps', () => {
    const css = file('plan-layers.css');
    const match = /grid-template-columns:(\d+)px minmax\((\d+)px,1fr\) minmax\((\d+)px,1\.35fr\)/.exec(css);
    expect(Boolean(match)).toBe(true);
    const columns = match!.slice(1).map(Number);
    const horizontalPadding = 2 * (4 + 1 + 8);
    const gaps = 2 * 6;
    expect(Math.min(...columns) >= 48).toBe(true);
    expect(columns.reduce((a, b) => a + b) + horizontalPadding + gaps <= 320).toBe(true);
  });
});
