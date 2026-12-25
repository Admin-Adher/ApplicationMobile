import type { QueryClient, QueryFilters } from '@tanstack/react-query';
import { pendingPlanRead } from './planReadPriority';

// Only for speculative refreshes. The mutation queue owns its own post-write
// reconciliation even when the user has left the screen or the app is offline.
export function createReadQueue(waitForReader = pendingPlanRead) {
  let running = 0;
  const jobs: Array<() => Promise<void>> = [];
  function pump() {
    while (running < 2 && jobs.length) {
      const job = jobs.shift()!;
      running++;
      void job().finally(() => { running--; pump(); });
    }
  }
  return function schedule(task: () => Promise<void>, current: () => boolean) {
    return new Promise<void>((resolve, reject) => {
      jobs.push(async () => {
        try {
          if (current()) {
            const wait = waitForReader();
            if (wait) await wait;
            if (current()) await task();
          }
          resolve();
        } catch (error) { reject(error); }
      });
      pump();
    });
  };
}

export const backgroundRead = createReadQueue();

// Waiters share a queued task by query object identity, never by key or
// account name. Keep no snapshots and never serve data from this queue.
const queued = new WeakMap<object, { live: Set<() => boolean>; done: Promise<void> }>();

export async function refreshInBackground(
  client: QueryClient, filters: QueryFilters, current: () => boolean,
) {
  const cache = client.getQueryCache();
  const targets = cache.findAll({ ...filters, type: 'active' });
  await Promise.all(targets.map(query => {
    const existing = queued.get(query);
    if (existing) { existing.live.add(current); return existing.done; }
    const live = new Set([current]);
    const valid = () => cache.get(query.queryHash) === query && query.isActive() &&
      [...live].some(isLive => isLive());
    const done = backgroundRead(async () => {
      await client.refetchQueries(
        { type: 'active', predicate: candidate => candidate === query },
        { cancelRefetch: false },
      );
    }, valid).finally(() => { queued.delete(query); });
    queued.set(query,{live,done});
    return done;
  }));
}

// Share exactly one unfinished connectivity observation between an Android
// wake and the periodic probe. In particular count each failed probe once.
export function oneProbe<T>(run: () => Promise<T>) {
  let active: Promise<T> | undefined;
  return () => {
    if (!active) active = Promise.resolve().then(run).finally(() => { active = undefined; });
    return active;
  };
}
