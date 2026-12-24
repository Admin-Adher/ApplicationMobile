import { describe, expect, it, vi } from 'vitest';
import { prepareReaderWorker } from '../vercel-app/app/web/copilot/reader-worker';

describe('Dedicated plan reader preparation', () => {
  const mock = () => ({ destroy: vi.fn(), promise: Promise.resolve() });
  it('passes ownership to only one document, even on overlapping reads', async () => {
    const worker = mock();
    const slot = prepareReaderWorker(async () => worker);
    expect(await Promise.all([slot.take(),slot.take()])).toEqual([worker,undefined]);
    slot.close();
    expect(worker.destroy).not.toHaveBeenCalled();
  });
  it('releases the worker if cancelled during import', async () => {
    const worker = mock();
    const slot = prepareReaderWorker(async () => worker);
    slot.close();
    expect(await slot.take()).toBeUndefined();
    slot.close();
    expect(worker.destroy).toHaveBeenCalledOnce();
  });
  it('disposes of unused workers and allows the standard fallback', async () => {
    const worker = mock();
    const slot = prepareReaderWorker(async () => worker);
    await Promise.resolve();
    slot.close();
    slot.close();
    expect(worker.destroy).toHaveBeenCalledOnce();
    expect(await prepareReaderWorker(async () => { throw Error('unavailable'); }).take()).toBeUndefined();
    const failed = { ...mock(), promise: Promise.reject(Error('load')) };
    expect(await prepareReaderWorker(async () => failed).take()).toBeUndefined();
    expect(failed.destroy).toHaveBeenCalledOnce();
  });
});
