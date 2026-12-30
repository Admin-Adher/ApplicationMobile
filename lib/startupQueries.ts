import { queryKeys } from './queryKeys';

const FOREGROUND_REFRESH_MIN_SLEEP_MS = 5_000;
export const STARTUP_BLOCKING_QUERY_KEYS = [
  queryKeys.chantiers(),
  queryKeys.sitePlans(),
  queryKeys.reserves(),
  queryKeys.companies(),
  queryKeys.tasks(),
  queryKeys.profiles(),
] as const;
const STARTUP_BLOCKING_QUERY_KEY_IDS = new Set(
  STARTUP_BLOCKING_QUERY_KEYS.map(key => JSON.stringify(key)),
);

export function isStartupBlockingQueryKey(queryKey: readonly unknown[]): boolean {
  return STARTUP_BLOCKING_QUERY_KEY_IDS.has(JSON.stringify(queryKey));
}

// AppContext and React Query receive the same native state transitions.
// Only a real return from sleep is handled by the foreground pass.
export function createResumeClock() {
  let backgroundAt: number | undefined;
  return (state: string, now = Date.now()) => {
    if (state === 'inactive' || state === 'background') backgroundAt = now;
    if (state !== 'active') return false;
    const wake = backgroundAt !== undefined && now - backgroundAt > FOREGROUND_REFRESH_MIN_SLEEP_MS;
    backgroundAt = undefined;
    return wake;
  };
}

// A successful, hydrated startup query has a dedicated Android wake pass.
// Keep normal focus recovery for errors, invalidations and paused requests.
export function refetchOnAndroidFocus(
  wake: boolean,
  query: { queryKey: readonly unknown[]; state: { status: string; isInvalidated: boolean; fetchStatus: string } },
  fullWake = false,
) {
  // The verified native wake refreshes these active lists too. Keep focus
  // recovery for unknown screen-specific keys, errors and invalidations.
  const secondary = fullWake && ['photos','visites','lots','oprs','documents'].includes(String(query.queryKey[0]));
  return !wake || (!secondary && !isStartupBlockingQueryKey(query.queryKey)) ||
    query.state.status !== 'success' || query.state.isInvalidated || query.state.fetchStatus === 'paused';
}
