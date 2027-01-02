import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabaseUrl } from '../vercel-app/lib/supabase-public-config';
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
      signal, priority: 'high', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', mode: 'cors',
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

describe('per-opening breakdown', () => {
  const origin = 'https://preview.invalid';
  const endpoint = origin + '/api/copilot/file';
  const pdf = 'https://test.r2.cloudflarestorage.com/files/private.pdf?X-Amz-Signature=' + 'a'.repeat(64);
  const resource = (name: string, startTime: number, duration: number, extra: object = {}) =>
    ({ name, startTime, duration, initiatorType: 'fetch', ...extra } as PerformanceResourceTiming);
  const post = resource(endpoint, 120, 180, { responseStatus: 200, serverTiming: [
    { name: 'auth', duration: 12.2 }, { name: 'plan', duration: 103 }, { name: 'resolver', duration: 90 },
    { name: 'visibility', duration: 75 }, { name: 'sign', duration: 0, description: 'private' },
    { name: 'private', duration: 9 }, { name: 'cfprojection', duration: NaN },
  ] });

  function setup(entries: PerformanceEntry[], exact: PerformanceEntry[] = []) {
    let time = 100;
    vi.stubGlobal('window', { location: { origin } });
    vi.stubGlobal('PerformanceObserver', undefined);
    vi.spyOn(performance, 'now').mockImplementation(() => time);
    vi.spyOn(performance, 'getEntriesByType').mockImplementation(() => entries);
    vi.spyOn(performance, 'getEntriesByName').mockImplementation(name => name === pdf ? exact : []);
    vi.stubGlobal('fetch', async () => { time = 510; return new Response('%PDF-1.6'); });
    return (at: number) => { time = at; };
  }
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('uses the exact R2 PDF and only whitelisted server durations, independently of paint order', async () => {
    const setTime = setup([
      resource(endpoint, 20, 200), resource(endpoint, 110, 30, { responseStatus: 403 }),
      resource('https://elsewhere.invalid/api/copilot/file', 115, 3), resource(endpoint, 130, 9, { initiatorType: 'img' }),
      post, resource(endpoint, 400, 40), resource(supabaseUrl + '/rest/v1/site_plans', 200, 300),
      resource(pdf.replace('private.pdf', 'photo.jpg'), 310, 50),
    ], [resource(pdf, 15, 20), resource(pdf, 320, 180)]);
    const clock = startPlanTiming(true);
    const release = clock.subscribe(vi.fn());
    setTime(310);
    await readTimingPdf(pdf, new AbortController().signal);
    setTime(570);
    clock.volume();
    setTime(730);
    clock.pdf();
    expect(clock.snapshot()).toEqual({
      syncAtClick: true, overlap: true, volume: 470, pdf: 630, total: 630,
      api: 180, server: { auth: 12, plan: 103, resolver: 90, visibility: 75, sign: 0 },
      r2: 180, pdfAfterR2: 230, volumeAfterApi: 270,
    });
    expect(JSON.stringify(clock.snapshot())).not.toMatch(/private|https|Signature|description/);
    release();
  });

  it('measures simultaneous model and PDF transfers without double counting', async () => {
    const setTime = setup([resource(endpoint, 120, 470, { serverTiming: [{name:'joint',duration:0}] })]);
    const clock = startPlanTiming(false);
    const release = clock.subscribe(vi.fn());
    setTime(310);
    await readTimingPdf(pdf, new AbortController().signal);
    setTime(710);
    clock.pdf();
    setTime(730);
    clock.volume();
    expect(clock.snapshot()).toMatchObject({api:470,r2:200,total:630,volumeAfterApi:140});
    release();
  });

  it('uses the buffered observer and actual body read when the resource timeline is full', async () => {
    const setTime = setup([]);
    const observe = vi.fn(), disconnect = vi.fn();
    vi.stubGlobal('PerformanceObserver', class {
      observe = observe;
      disconnect = disconnect;
      takeRecords() { return [post]; }
    });
    const clock = startPlanTiming(false);
    const release = clock.subscribe(vi.fn());
    expect(observe).toHaveBeenCalledWith({ type: 'resource', buffered: true });
    setTime(310);
    await readTimingPdf(pdf, new AbortController().signal);
    setTime(610);
    clock.pdf();
    setTime(840);
    clock.volume();
    expect(clock.snapshot()).toMatchObject({ api: 180, r2: 200, pdfAfterR2: 100, volumeAfterApi: 540, total: 740 });
    expect(disconnect).toHaveBeenCalledOnce();
    release();
  });

  it('does not guess between concurrent valid API requests or report other R2 downloads', () => {
    const setTime = setup([post, resource(endpoint, 150, 100), resource(pdf, 310, 200)]);
    const clock = startPlanTiming(false);
    const release = clock.subscribe(vi.fn());
    setTime(530);
    clock.pdf();
    setTime(590);
    clock.volume();
    expect(clock.snapshot()).toEqual({ syncAtClick: false, pdf: 430, volume: 490, total: 490 });
    release();
  });

  it('accepts a sync response that finishes later, without changing the paints or listening after close', () => {
    const setTime = setup([post]);
    let deliver!: (entry: PerformanceEntry) => void;
    const disconnect = vi.fn();
    vi.stubGlobal('PerformanceObserver', class {
      constructor(callback: (list: unknown, source: unknown) => void) {
        deliver = entry => callback({ getEntries: () => [entry] }, this);
      }
      observe() {}
      disconnect = disconnect;
      takeRecords() { return []; }
    });
    const clock = startPlanTiming(true);
    const release = clock.subscribe(vi.fn());
    setTime(320);
    clock.pdf();
    setTime(400);
    clock.volume();
    const paints = clock.snapshot();
    setTime(1200);
    deliver(resource(supabaseUrl + '/rest/v1/chantiers', 410, 200));
    expect(clock.snapshot()).toBe(paints);
    deliver(resource(supabaseUrl + '/rest/v1/chantiers', 250, 800));
    expect(clock.snapshot()).toEqual({ ...paints, overlap: true });
    expect(disconnect).toHaveBeenCalledOnce();
    release();

    const next = startPlanTiming(true);
    const close = next.subscribe(vi.fn());
    close();
    expect(disconnect).toHaveBeenCalledTimes(2);
    const initial = next.snapshot();
    deliver(post);
    expect(next.snapshot()).toBe(initial);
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
  it('waits for the visible SVG when reopening in PDF trace mode',()=>{
    const {canvas,frame,done}=setup();
    Object.assign(canvas,{tagName:'svg',width:{},height:{}});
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
