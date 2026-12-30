import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKeyedBatcher } from '../lib/mediaBatcher';

afterEach(() => {
  vi.useRealTimers();
});

describe('private media batcher', () => {
  it('coalesces a render burst and deduplicates identical refs', async () => {
    vi.useFakeTimers();
    const handler = vi.fn(async (keys: string[]) => (
      new Map(keys.map(key => [key, `resolved:${key}`]))
    ));
    const batcher = createKeyedBatcher(handler, { delayMs: 20 });

    const first = batcher.request('a');
    const duplicate = batcher.request('a');
    const second = batcher.request('b');
    expect(duplicate).toBe(first);
    expect(handler).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(20);
    await expect(Promise.all([first, duplicate, second])).resolves.toEqual([
      'resolved:a',
      'resolved:a',
      'resolved:b',
    ]);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(['a', 'b']);
  });

  it('rejects a ref omitted by the resolver instead of leaving it pending', async () => {
    vi.useFakeTimers();
    const batcher = createKeyedBatcher(async () => new Map<string, string>(), {
      delayMs: 10,
      missingError: key => new Error(`missing:${key}`),
    });
    const request = batcher.request('missing');
    await vi.advanceTimersByTimeAsync(10);
    await expect(request).rejects.toThrow('missing:missing');
  });

  it('invalidates queued work on an account switch', async () => {
    vi.useFakeTimers();
    const handler = vi.fn(async () => new Map([['a', 'resolved:a']]));
    const batcher = createKeyedBatcher(handler, { delayMs: 20 });
    const request = batcher.request('a');

    batcher.clear(new Error('account changed'));

    await expect(request).rejects.toThrow('account changed');
    await vi.advanceTimersByTimeAsync(20);
    expect(handler).not.toHaveBeenCalled();
  });

  it('invalidates in-flight work with the account-switch reason', async () => {
    vi.useFakeTimers();
    let resolveHandler!: (value: Map<string, string>) => void;
    const batcher = createKeyedBatcher<string>(
      () => new Promise<Map<string, string>>(resolve => { resolveHandler = resolve; }),
      { delayMs: 20 },
    );
    const request = batcher.request('a');
    await vi.advanceTimersByTimeAsync(20);

    batcher.clear(new Error('account changed'));

    await expect(request).rejects.toThrow('account changed');
    resolveHandler(new Map([['a', 'stale-result']]));
    await vi.runAllTimersAsync();
  });
});

describe('private media across scroll frames', () => {
  it('coalesces subsequent frames while the server is busy and drops unmounted rows', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const busy = new Promise<void>(resolve => { release = resolve; });
    const handle = vi.fn(async (keys: string[]) => {
      await busy;
      return new Map(keys.map(key => [key, key]));
    });
    const batcher = createKeyedBatcher(handle);
    const first = batcher.request('first');
    await vi.advanceTimersByTimeAsync(20);
    const calls: Promise<string>[] = [];
    let visible = 0;
    for (let i = 1; i <= 30; i++) {
      visible = i;
      calls.push(batcher.request(String(i), () => visible === i).catch(err => err.name));
      await vi.advanceTimersByTimeAsync(25);
    }
    expect(handle).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(20);
    await expect(first).resolves.toBe('first');
    expect(await Promise.all(calls)).toEqual([...Array(29).fill('AbortError'), '30']);
    expect(handle.mock.calls.map(([keys]) => keys)).toEqual([['first'], ['30']]);
  });

  it('retains shared work if a single subscriber remains during a plan read', async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const reading = new Promise<void>(resolve => { finish = resolve; });
    const handle = vi.fn(async (keys: string[]) => new Map(keys.map(key => [key, key])));
    const batcher = createKeyedBatcher(handle, { waitBeforeBatch: () => reading });
    const old = batcher.request('same', () => false);
    await vi.advanceTimersByTimeAsync(80);
    expect(handle).not.toHaveBeenCalled();
    const current = batcher.request('same', () => true);
    expect(current).toBe(old);
    finish();
    await expect(current).resolves.toBe('same');
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it('keeps bounded slots available after errors and old account completions', async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const blocked = new Promise<void>(resolve => { finish = resolve; });
    const handle = vi.fn(async ([key]: string[]) => {
      if (key === 'old') await blocked;
      if (key === 'failure') throw Error('unavailable');
      return new Map([[key,key]]);
    });
    const batcher = createKeyedBatcher(handle, { maxBatchSize: 1 });
    const stale = expect(batcher.request('old')).rejects.toThrow('switch');
    await vi.advanceTimersByTimeAsync(20);
    batcher.clear(new Error('switch'));
    const failure = expect(batcher.request('failure')).rejects.toThrow('unavailable');
    const fresh = batcher.request('fresh');
    await vi.advanceTimersByTimeAsync(40);
    await Promise.all([stale, failure]);
    await expect(fresh).resolves.toBe('fresh');
    finish();
    await vi.runAllTimersAsync();
    expect(handle.mock.calls.map(([keys]) => keys)).toEqual([['old'], ['failure'], ['fresh']]);
  });
});

it('stops dispatch if the subscriber check invalidates the batch', async () => {
  vi.useFakeTimers();
  const handle = vi.fn(async () => new Map([['a','private']]));
  const batcher = createKeyedBatcher(handle);
  const old = expect(batcher.request('a', () => {
    batcher.clear(new Error('switch'));
    return true;
  })).rejects.toThrow('switch');
  await vi.advanceTimersByTimeAsync(20);
  await old;
  expect(handle).not.toHaveBeenCalled();
});
