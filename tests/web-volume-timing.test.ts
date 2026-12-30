import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  afterVisiblePaint, planTimingEnabled, readTimingPdf, startPlanTiming,
} from '../vercel-app/app/web/plan-reserve-workspace/plan-timing';

describe('explicit split-view timings', () => {
  it('only enables instrumentation on demand in a preview deployment', () => {
    expect(planTimingEnabled('preview', '1')).toBe(true);
    for (const env of [undefined, 'development', 'production']) {
      expect(planTimingEnabled(env, '1')).toBe(false);
    }
    for (const flag of [null, undefined, '0', 'true', '']) {
      expect(planTimingEnabled('preview', flag)).toBe(false);
    }
  });

  it.each(['pdf', 'volume'] as const)('waits for both full paints when %s finishes first', first => {
    let time = 150;
    const clock = startPlanTiming(true, () => time);
    const listener = vi.fn();
    const unsubscribe = clock.subscribe(listener);
    const second = first === 'pdf' ? 'volume' : 'pdf';
    time += 2300;
    clock[first]();
    const partial = clock.snapshot();
    expect(partial).toEqual({ syncAtClick: true, [first]: 2300 });
    time += 2700;
    clock[first]();
    expect(clock.snapshot()).toBe(partial);
    clock[second]();
    expect(clock.snapshot()).toEqual({ syncAtClick: true, [first]: 2300, [second]: 5000, total: 5000 });
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('isolates late results and never resets the click time on a retry', () => {
    let time = 0;
    const old = startPlanTiming(true, () => time);
    time += 300;
    const current = startPlanTiming(false, () => time);
    const notify = vi.fn();
    const unsubscribe = old.subscribe(notify);
    unsubscribe();
    old.pdf();
    old.volume();
    expect(notify).not.toHaveBeenCalled();
    expect(current.snapshot()).toEqual({ syncAtClick: false });
    time += 4900;
    current.pdf();
    time += 100.1;
    current.volume();
    expect(current.snapshot().total).toBe(5001);
  });
});

describe('fresh private PDF transfer', () => {
  afterEach(() => vi.unstubAllGlobals());
  const uri = 'https://test.r2.cloudflarestorage.com/files/test?X-Amz-Signature=' + 'a'.repeat(64);
  it('reads the file again, omits credentials and passes only bytes to the PDF worker', async () => {
    const fetch = vi.fn(async () => new Response('%PDF-1.6'));
    vi.stubGlobal('fetch', fetch);
    const { signal } = new AbortController();
    const first = await readTimingPdf(uri, signal);
    const second = await readTimingPdf(uri, signal);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenLastCalledWith(uri, {
      signal, credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', mode: 'cors',
    });
    expect(first).toEqual({ data: new TextEncoder().encode('%PDF-1.6') });
    expect(first.data.buffer).not.toBe(second.data.buffer);
  });
  it('rejects invalid addresses and cancellations without starting a request', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const address of ['blob:test', uri.replace('https:', 'http:'), uri.replace('.com/', '.com.invalid/'),
      uri.split('?')[0], uri + '&X-Amz-Signature=test']) {
      await expect(readTimingPdf(address, new AbortController().signal)).rejects.toThrow('INPUT');
    }
    await expect(readTimingPdf(uri, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('rejects denied, partial, oversized or non-PDF payloads without falling back', async () => {
    for (const response of [
      new Response('%PDF-1', { status: 403 }), new Response('%PDF-1', { status: 206 }),
      new Response('%PDF-1', { headers: { 'content-length': String(101 * 1024 * 1024) } }),
      new Response('<html>'),
    ]) {
      const fetch = vi.fn(async () => response);
      vi.stubGlobal('fetch', fetch);
      await expect(readTimingPdf(uri, new AbortController().signal)).rejects.toThrow();
      expect(fetch).toHaveBeenCalledOnce();
    }
  });
});

describe('canvas presentation', () => {
  afterEach(() => vi.unstubAllGlobals());
  function setup() {
    const canvas = {
      isConnected: true, width: 400, height: 800, clientWidth: 200, clientHeight: 400,
    } as HTMLCanvasElement;
    const page = { hidden: false };
    vi.stubGlobal('document', page);
    const frames = new Map<number, () => void>();
    let id = 0;
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { frames.set(++id, cb); return id; });
    vi.stubGlobal('cancelAnimationFrame', (i: number) => frames.delete(i));
    const frame = () => {
      const callbacks = Array.from(frames.values());
      frames.clear();
      callbacks.forEach(cb => cb());
    };
    const done = vi.fn();
    const cancel = afterVisiblePaint(canvas, done);
    return { canvas, page, frame, cancel, done };
  }
  it('waits for an intervening frame before marking a draw as displayed', () => {
    const { frame, done } = setup();
    frame();
    expect(done).not.toHaveBeenCalled();
    frame();
    expect(done).toHaveBeenCalledOnce();
  });
  it.each(['replaced', 'hidden', 'unmounted', 'collapsed', 'empty'])('rejects a %s canvas', reason => {
    const { canvas, page, frame, cancel, done } = setup();
    frame();
    if (reason === 'replaced') cancel();
    if (reason === 'hidden') page.hidden = true;
    if (reason === 'unmounted') Object.assign(canvas, { isConnected: false });
    if (reason === 'collapsed') Object.assign(canvas, { clientWidth: 0 });
    if (reason === 'empty') canvas.height = 0;
    frame();
    expect(done).not.toHaveBeenCalled();
  });
});
