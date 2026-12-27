import type { QueryClient } from '@tanstack/react-query';
import { refreshInBackground } from './backgroundReads';
import { pendingPlanRead } from './planReadPriority';
import { queryKeys } from './queryKeys';

const pollMs = 60_000;
const resumeDelayMs = 5_000;
const quietMs = 15_000;

// D1 changes do not emit Postgres rows. Reuse the two mounted, authenticated
// list queries (including their revision hints, offline merge and denial
// handling). This timer neither writes cache data nor marks a stream live.
export function observeDelegatedPlanLists(client: QueryClient, current: () => boolean) {
  let available: boolean | undefined;
  let closed = false;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  function schedule(delay: number) {
    clear();
    const stamp = generation;
    const live = () => !closed && available === true && stamp === generation && current();
    async function tick() {
      if (!live()) return;
      // Serial reads only. A picker opened during the first transfer wins
      // priority before the next one. Never cancel an existing foreground or
      // post-write request to make room for this speculative refresh.
      for (const queryKey of [queryKeys.reserves(), queryKeys.sitePlans()]) {
        if (!live()) return;
        const query = client.getQueryCache().find({ queryKey, exact: true });
        if (!query || !query.isActive() || query.state.fetchStatus !== 'idle') continue;
        while (live()) {
          const reader = pendingPlanRead();
          if (!reader) break;
          await reader;
        }
        const ready = () => {
          if (!live() || pendingPlanRead() || !query.isActive() ||
              query.state.fetchStatus !== 'idle' || client.getQueryCache().get(query.queryHash) !== query) return false;
          // The existing startup, network recovery and manual paths go first.
          // A recent update is only a throttle, never proof of authorization.
          const age = Date.now() - query.state.dataUpdatedAt;
          return !query.state.dataUpdatedAt || age < 0 || age >= quietMs;
        };
        if (ready()) await refreshInBackground(client, { queryKey, exact: true }, ready);
      }
    }
    timer = setTimeout(() => {
      timer = undefined;
      // A transport failure is handled by the owner query. No tight retries,
      // SQL fallback or second interval while the current pass is running.
      void tick().catch(() => undefined).finally(() => { if (live()) schedule(pollMs); });
    }, delay);
  }
  function update(enabled: boolean) {
    if (closed || enabled === available) return;
    const initial = available === undefined;
    available = enabled;
    generation++;
    clear();
    if (enabled) schedule(initial ? pollMs : resumeDelayMs);
  }
  function close() {
    closed = true;
    generation++;
    clear();
  }
  return { update, close };
}
