export type KeyedBatchHandler<T> = (keys: string[]) => Promise<Map<string, T>>;

type Deferred<T> = {
  promise: Promise<T>;
  reject: (reason?: unknown) => void;
  resolve: (value: T) => void;
  needed: Set<() => boolean>;
};

export type KeyedBatcher<T> = {
  clear: (reason?: Error) => void;
  request: (key: string, needed?: () => boolean) => Promise<T>;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve, needed: new Set() };
}

const always = () => true;

/**
 * Coalesce component-level reads and bound parallel requests across render
 * bursts. A shared key is skipped only when every subscriber has left before
 * dispatch. An in-flight read is never cancelled for another subscriber.
 */
export function createKeyedBatcher<T>(
  handler: KeyedBatchHandler<T>,
  options?: {
    delayMs?: number;
    maxBatchSize?: number;
    maxInFlight?: number;
    waitBeforeBatch?: () => Promise<void> | undefined;
    missingError?: (key: string) => Error;
  },
): KeyedBatcher<T> {
  const delayMs = Math.max(0, options?.delayMs ?? 20);
  const maxBatchSize = Math.max(1, options?.maxBatchSize ?? 100);
  const maxInFlight = Math.max(1, options?.maxInFlight ?? 1);
  const missingError = options?.missingError ?? (key => new Error(`Missing batch result for ${key}`));

  const queued = new Map<string, Deferred<T>>();
  const pending = new Map<string, Deferred<T>>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;
  let running = 0;

  async function dispatch() {
    const batchGeneration = generation;
    const entries: [string, Deferred<T>][] = [];
    running++;
    try {
      // Keep requests in the queue while waiting. Unmounted subscribers can
      // still withdraw and new requests can join the same network operation.
      try {
        const wait = options?.waitBeforeBatch?.();
        if (wait) await wait;
      } catch (error) {
        if (batchGeneration === generation) {
          for (const item of queued.values()) item.reject(error);
          queued.clear();
        }
        return;
      }
      if (batchGeneration !== generation) return;
      for (const [key, item] of queued) {
        queued.delete(key);
        const wanted = [...item.needed].some(needed => {
          try { return needed(); } catch { return false; }
        });
        if (batchGeneration !== generation) return;
        if (!wanted) {
          pending.delete(key);
          item.reject(Object.assign(new Error('Media read cancelled'), { name: 'AbortError' }));
          continue;
        }
        item.needed.clear();
        entries.push([key, item]);
        if (entries.length >= maxBatchSize) break;
      }
      if (!entries.length) return;
      schedule();
      const results = await handler(entries.map(([key]) => key));
      if (batchGeneration !== generation) return;
      for (const [key, item] of entries) {
        const value = results.get(key);
        if (value === undefined) item.reject(missingError(key));
        else item.resolve(value);
      }
    } catch (error) {
      if (batchGeneration !== generation) return;
      for (const [, item] of entries) item.reject(error);
    } finally {
      if (batchGeneration === generation) {
        running--;
        schedule();
      }
    }
  }

  function schedule() {
    if (timer || running >= maxInFlight || queued.size === 0) return;
    timer = setTimeout(() => {
      timer = null;
      void dispatch();
    }, delayMs);
  }

  const request = (key: string, needed: () => boolean = always): Promise<T> => {
    const existing = pending.get(key);
    if (existing) {
      if (queued.has(key)) existing.needed.add(needed);
      return existing.promise;
    }

    const item = deferred<T>();
    item.needed.add(needed);
    queued.set(key, item);
    pending.set(key, item);
    item.promise.then(
      () => { if (pending.get(key) === item) pending.delete(key); },
      () => { if (pending.get(key) === item) pending.delete(key); },
    );
    schedule();
    return item.promise;
  };

  const clear = (reason = new Error('Batch invalidated')) => {
    generation += 1;
    running = 0;
    if (timer) clearTimeout(timer);
    timer = null;
    for (const [, item] of pending) item.reject(reason);
    queued.clear();
    pending.clear();
  };

  return { clear, request };
}
