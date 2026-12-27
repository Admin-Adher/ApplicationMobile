import { readFileSync } from 'node:fs';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import ts from 'typescript';

// Run the actual query options from the hook without initializing React Native,
// a device, the storage SDK or a network client. Only the dependencies used in
// this fixture are supplied. A new dependency must fail the test, not go live.
const source = readFileSync(new URL('../hooks/queries/useChantiers.ts', import.meta.url), 'utf8');
const body = source.split('  const sitePlansQuery = useQuery({')[1].split('\n  });')[0];
const code = ts.transpileModule('const options = {' + body + '\n};', {
  compilerOptions: { target: ts.ScriptTarget.ESNext },
}).outputText;
const key = ['sitePlans', 'all'] as const;
type Row = { id: string };
type Actor = { id: string; role: string; organizationId: string };

function fixture() {
  const user: Actor = { id: 'alice', role: 'conducteur', organizationId: 'mock' };
  const queryClient = new QueryClient({ defaultOptions: { queries: {
    retry: false, staleTime: 15_000, gcTime: Infinity,
  } } });
  let release!: (rows: Row[] | null) => void;
  const cache = new Promise<Row[] | null>(resolve => { release = resolve; });
  const planOwner = { current: user };
  const readNativePlanSyncV3 = vi.fn(async () => [{ id: 'server' }]);
  const writeCache = vi.fn();
  const options = (queueLoaded: boolean) => {
    const methods = {
      queryClient, queueLoaded, planOwner, user, userId: user.id, readNativePlanSyncV3,
      queryKeys: { sitePlans: () => key }, SITE_PLANS_CACHE_KEY: 'synthetic',
      planRows: { local: (_id: string, rows: Row[]) => rows }, queueRef: { current: [] },
      scoped: true, delegated: true, isSupabaseConfigured: true, readCache: () => cache, writeCache,
      isSupabaseSessionValid: async () => true, wakeRead: () => undefined,
      canReadDisk: () => true, sameOwner: () => user === planOwner.current,
      toSitePlan: (row: Row) => row, mergeVisiblePlans: (rows: Row[]) => rows,
    };
    return new Function(...Object.keys(methods), code + '\nreturn options;')(...Object.values(methods));
  };
  return { queryClient, planOwner, readNativePlanSyncV3, writeCache, release, options };
}

describe('Startup hydration of the active plan list', () => {
  it('coalesces a delayed cold read with the startup refresh without publishing an empty success', async () => {
    const { queryClient, readNativePlanSyncV3, options, release } = fixture();
    const observer = new QueryObserver(queryClient, options(false));
    const off = observer.subscribe(() => {});
    try {
      expect(observer.getCurrentResult().fetchStatus).toBe('idle');
      observer.setOptions(options(true));
      const refresh = queryClient.refetchQueries({ queryKey: key, exact: true }, { cancelRefetch: false });
      release(null);
      await refresh;
      expect(observer.getCurrentResult().data).toEqual([{ id: 'server' }]);
      expect(readNativePlanSyncV3).toHaveBeenCalledTimes(1);
    } finally { off(); queryClient.clear(); }
  });

  it('discards delayed offline data after an owner switch', async () => {
    const { queryClient, options, readNativePlanSyncV3, writeCache, planOwner, release } = fixture();
    try {
      const reading = queryClient.fetchQuery(options(true));
      planOwner.current = { ...planOwner.current, id: 'bob' };
      release([{ id: 'previous' }]);
      expect(await reading).toEqual([]);
      expect(readNativePlanSyncV3).not.toHaveBeenCalled();
      expect(writeCache).not.toHaveBeenCalled();
    } finally { queryClient.clear(); }
  });
});
