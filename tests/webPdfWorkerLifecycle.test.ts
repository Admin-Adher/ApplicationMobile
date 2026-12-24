import { describe, expect, it, vi } from 'vitest';

import {
  configurePdfJsWorker,
  createDedicatedPdfLoadingTask,
} from '../vercel-app/app/web/plan-reserve-workspace/pdfjs-client';

describe('BuildTrack web PDF worker lifecycle', () => {
  it('clears the shared worker port and configures the bundled worker URL', () => {
    const sharedWorker = { shared: true };
    const pdfjs = {
      GlobalWorkerOptions: {
        workerPort: sharedWorker,
        workerSrc: '',
      },
    };

    configurePdfJsWorker(pdfjs, '/_next/static/pdf.worker.test.mjs');

    expect(pdfjs.GlobalWorkerOptions.workerPort).toBeNull();
    expect(pdfjs.GlobalWorkerOptions.workerSrc).toBe('/_next/static/pdf.worker.test.mjs');
  });

  it('opens successive plans with isolated workers and destroys each session once', async () => {
    const workers: Array<{ id: number; destroyed: boolean; destroy: ReturnType<typeof vi.fn> }> = [];
    const loadingTasks: Array<{ destroy: ReturnType<typeof vi.fn> }> = [];
    class FakePdfWorker {
      id = workers.length + 1;
      destroyed = false;
      destroy = vi.fn(() => {
        this.destroyed = true;
      });

      constructor() {
        workers.push(this);
      }
    }
    const getDocument = vi.fn(({ worker }: { worker: FakePdfWorker }) => {
      const loadingTask = {
        promise: Promise.resolve({}),
        destroy: vi.fn(async () => undefined),
        worker,
      };
      loadingTasks.push(loadingTask);
      return loadingTask;
    });
    const pdfjs = {
      GlobalWorkerOptions: { workerPort: null, workerSrc: '/worker.mjs' },
      PDFWorker: FakePdfWorker,
      getDocument,
    };

    const firstPlan = createDedicatedPdfLoadingTask(pdfjs, { url: '/plans/first.pdf' });
    const secondPlan = createDedicatedPdfLoadingTask(pdfjs, { url: '/plans/second.pdf' });

    expect(getDocument).toHaveBeenNthCalledWith(1, expect.objectContaining({
      url: '/plans/first.pdf',
      worker: workers[0],
    }));
    expect(getDocument).toHaveBeenNthCalledWith(2, expect.objectContaining({
      url: '/plans/second.pdf',
      worker: workers[1],
    }));
    expect(workers[0]).not.toBe(workers[1]);

    await firstPlan.destroy();
    await firstPlan.destroy();
    expect(loadingTasks[0].destroy).toHaveBeenCalledTimes(1);
    expect(workers[0].destroy).toHaveBeenCalledTimes(1);
    expect(workers[0].destroyed).toBe(true);
    expect(workers[1].destroyed).toBe(false);

    await secondPlan.destroy();
    expect(loadingTasks[1].destroy).toHaveBeenCalledTimes(1);
    expect(workers[1].destroy).toHaveBeenCalledTimes(1);
    expect(workers[1].destroyed).toBe(true);
  });
});

describe('local decoders for scanned plans', () => {
  it('only requests bundled decoder binaries and preserves an explicit reader factory', async () => {
    const getDocument = vi.fn((_options: Record<string, unknown>) => ({}));
    const pdfjs = { PDFWorker: class {}, getDocument };
    const custom = class {};
    createDedicatedPdfLoadingTask(pdfjs, { url: '/drawing.pdf' });
    createDedicatedPdfLoadingTask(pdfjs, { url: '/reader.pdf', BinaryDataFactory: custom });
    expect(getDocument.mock.calls[1][0].BinaryDataFactory).toBe(custom);
    const opts = getDocument.mock.calls[0][0];
    expect(opts.useWorkerFetch).toBe(false);
    const Decoder = opts.BinaryDataFactory as new () => {
      fetch(input: { kind: string; filename: string }): Promise<Uint8Array>;
    };
    const loader = new Decoder();
    const request = vi.fn(async (_url: URL, _init: RequestInit) => new Response(new Uint8Array([5, 6])));
    vi.stubGlobal('fetch', request);
    try {
      await expect(loader.fetch({ kind: 'wasmUrl', filename: '../another.wasm' })).rejects.toThrow();
      await expect(loader.fetch({ kind: 'other', filename: 'jbig2.wasm' })).rejects.toThrow();
      expect(request).not.toHaveBeenCalled();
      for (const filename of ['jbig2.wasm', 'openjpeg.wasm']) {
        await expect(loader.fetch({ kind: 'wasmUrl', filename })).resolves.toEqual(new Uint8Array([5, 6]));
      }
      expect(request).toHaveBeenCalledTimes(2);
      for (const [, init] of request.mock.calls) {
        expect(init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
