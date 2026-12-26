import type { QueryClient, QueryFilters } from '@tanstack/react-query';
import { isStartupBlockingQueryKey } from './startupQueries';
import { pendingPlanRead } from './planReadPriority';

// Only for speculative refreshes. The mutation queue owns its own post-write
// reconciliation even when the user has left the screen or the app is offline.
export function createReadQueue(waitForReader = pendingPlanRead, allowOneDuringRead = false) {
  let running = 0;
  let waiting: Promise<void> | undefined;
  type Job = { plain: boolean; run: () => Promise<void> };
  const jobs: Job[] = [];
  function pump() {
    // A real foreground pass keeps one sync lane active during a drawing.
    // Leave pending work in the queue, not parked in the second worker:
    // even the final job can start as soon as the live lane is free.
    const reader = allowOneDuringRead ? waitForReader() : undefined;
    if (!reader) waiting = undefined;
    if (reader && jobs.length && reader !== waiting) {
      waiting = reader;
      void reader.then(() => { if (waiting === reader) pump(); });
    }
    while (running < (reader ? 1 : 2) && jobs.length) {
      // Prefer ordinary project/directory reads to another plan or reserve
      // projection only when both are queued. Never interrupt active fetches.
      const next = reader ? jobs.findIndex(job => job.plain) : -1;
      const job = next > 0 ? jobs.splice(next, 1)[0]! : jobs.shift()!;
      running++;
      void job.run().finally(() => {
        running--;
        pump();
      });
    }
  }
  return function schedule(task: () => Promise<void>, current: () => boolean, plain = false) {
    return new Promise<void>((resolve, reject) => {
      jobs.push({ plain, run: async () => {
        try {
          if (current()) {
            const wait = allowOneDuringRead ? undefined : waitForReader();
            if (wait) await wait;
            if (current()) await task();
          }
          resolve();
        } catch (error) { reject(error); }
      }});
      pump();
    });
  };
}

export const backgroundRead = createReadQueue();
export const foregroundRead = createReadQueue(pendingPlanRead, true);

export function refreshOnAndroidWake(client: QueryClient, current: () => boolean) {
  return refreshInBackground(client, {
    predicate: query => isStartupBlockingQueryKey(query.queryKey),
  }, current, foregroundRead);
}

// Waiters share a queued task by query object identity, never by key or
// account name. Keep no snapshots and never serve data from this queue.
const queued = new WeakMap<object, { live: Set<() => boolean>; done: Promise<void> }>();

export async function refreshInBackground(
  client: QueryClient, filters: QueryFilters, current: () => boolean,
  schedule = backgroundRead,
) {
  const cache = client.getQueryCache();
  const targets = cache.findAll({ ...filters, type: 'active' });
  if (schedule === foregroundRead) {
    // The full Android wake also owns the six screen-critical reads.
    // Start those first while leaving one sync lane active during a drawing.
    targets.sort((a, b) => Number(isStartupBlockingQueryKey(b.queryKey)) -
      Number(isStartupBlockingQueryKey(a.queryKey)));
  }
  await Promise.all(targets.map(query => {
    const existing = queued.get(query);
    if (existing) { existing.live.add(current); return existing.done; }
    const live = new Set([current]);
    const valid = () => cache.get(query.queryHash) === query && query.isActive() &&
      [...live].some(isLive => isLive());
    const read = async () => {
      await client.refetchQueries(
        { type: 'active', predicate: candidate => candidate === query },
        { cancelRefetch: false },
      );
    };
    // Join a React Query request now. Enqueuing it until a worker frees up
    // could issue a second request after the first one has already settled.
    const plain = schedule === foregroundRead && isStartupBlockingQueryKey(query.queryKey) &&
      ['chantiers', 'companies', 'profiles'].includes(String(query.queryKey[0]));
    const work = query.state.fetchStatus === 'fetching' && valid() ? read() : schedule(read, valid, plain);
    const done = work.finally(() => { queued.delete(query); });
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
