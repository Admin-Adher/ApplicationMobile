import { afterEach, describe, expect, it, vi } from 'vitest';
import { pdfCenter, pdfSheetId, readPdfPosition, trackPdfPosition } from '../vercel-app/app/web/plan-reserve-workspace/pdf-position';

const owner = 'workspace:alice:orgA';
const id = pdfSheetId('sheet', 'A', ['first', 'second']);
function fakeWindow() {
  const values = new Map<string, string>([[owner, '{}']]);
  const localStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  const host = Object.assign(new EventTarget(), { localStorage, setTimeout, clearTimeout });
  vi.stubGlobal('window', host);
  return { host, values };
}
function box(left: number, top: number, width: number, height: number) {
  return Object.assign(new EventTarget(), { clientWidth: width, clientHeight: height, clientLeft: 1, clientTop: 1,
    getBoundingClientRect: () => ({ left, top }) }) as unknown as HTMLElement;
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('PDF position', () => {
  it('resumes the same page and normalized location, including the last pan before leaving', () => {
    vi.useFakeTimers();
    const { host, values } = fakeWindow();
    const view = box(10, 20, 200, 300);
    const sheet = box(-190, -30, 600, 800);
    expect(pdfCenter(view, sheet)).toEqual({ x: .5, y: .25 });
    const stop = trackPdfPosition(owner, id, 2, 1.25, view, sheet);
    expect(values.has(owner + ':pdf')).toBe(false);
    host.dispatchEvent(new Event('pagehide'));
    expect(readPdfPosition(owner, id, 3)).toEqual({ page: 2, scale: 1.25, x: .5, y: .25 });
    expect(readPdfPosition(owner, id, 1)).toBeNull();
    expect(readPdfPosition(owner + '-other', id, 3)).toBeNull();
    expect(readPdfPosition(owner, pdfSheetId('sheet', 'B', ['first', 'second']), 3)).toBeNull();
    expect(readPdfPosition(owner, pdfSheetId('sheet', 'A', ['first', 'third']), 3)).toBeNull();
    sheet.getBoundingClientRect = box(-40, -30, 600, 800).getBoundingClientRect;
    view.dispatchEvent(new Event('scroll'));
    stop();
    expect(readPdfPosition(owner, id, 2)?.x).toBe(.25);
    expect(vi.getTimerCount()).toBe(0);
    expect(Object.keys(JSON.parse(values.get(owner + ':pdf')!)).sort()).toEqual(['id','page','scale','x','y']);
  });

  it('uses adaptive fit and does not recreate a removed bookmark after logout', () => {
    vi.useFakeTimers();
    const { values } = fakeWindow();
    const view = box(0, 0, 200, 300);
    const sheet = box(0, 0, 200, 300);
    const stop = trackPdfPosition(owner, id, 1, null, view, sheet);
    vi.advanceTimersByTime(250);
    expect(readPdfPosition(owner, id, 1)?.scale).toBeNull();
    view.dispatchEvent(new Event('scroll'));
    values.clear();
    stop();
    expect(values.size).toBe(0);
  });

  it('keeps a manual centre through split layout, a late scroll and an immediate reload after dragging', () => {
    vi.useFakeTimers();
    const { host } = fakeWindow();
    let resize!: () => void;
    const disconnect = vi.fn();
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resize = callback; }
      observe() {}
      disconnect = disconnect;
    });
    const view = Object.assign(box(24, 16, 1200, 700), { scrollLeft: 0, scrollTop: 0 });
    const sheet = box(0, 0, 2000, 1200);
    sheet.getBoundingClientRect = () => ({
      left: 24 + 14 - view.scrollLeft, top: 16 + 14 - view.scrollTop,
    } as DOMRect);
    const saved = { x: .6, y: .4 };
    const stop = trackPdfPosition(owner, id, 1, .9, view, sheet, saved);
    expect(pdfCenter(view, sheet)).toEqual(saved);
    Object.assign(view, { clientWidth: 800, clientHeight: 600 });
    resize();
    expect(pdfCenter(view, sheet)).toEqual(saved);
    view.scrollLeft = 100;
    view.scrollTop = 500;
    view.dispatchEvent(new Event('scroll'));
    expect(pdfCenter(view, sheet)).toEqual(saved);
    view.dispatchEvent(new Event('pointerdown'));
    view.scrollLeft -= 70;
    view.scrollTop += 30;
    host.dispatchEvent(new Event('pagehide'));
    const moved = readPdfPosition(owner, id, 1);
    expect(moved).toEqual({ x: .565, y: .425, scale: .9, page: 1 });
    stop();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores malformed data, unavailable storage and invalid positions', () => {
    const { values } = fakeWindow();
    for (const invalid of [{ page: 0 }, { scale: -1 }, { y: 1.1 }, { x: null }, { page: 1.5 }, { scale: 99 }]) {
      values.set(owner + ':pdf', JSON.stringify({ id, page: 1, scale: null, x: .5, y: .5, ...invalid }));
      expect(readPdfPosition(owner, id, 1)).toBeNull();
    }
    values.set(owner + ':pdf', '{');
    expect(readPdfPosition(owner, id, 1)).toBeNull();
    vi.stubGlobal('window', { get localStorage() { throw new Error('disabled'); } });
    expect(readPdfPosition(owner, id, 1)).toBeNull();
  });
});
