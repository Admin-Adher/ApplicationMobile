import { createVisibleSync, isVisibleReadDenied } from '../../lib/visibleSync';
import type { AuthScopedLoadLease } from './auth-load-guard';
import { readSupabase } from './bounded-read';
import { sameWorkspaceAuthority } from './progressive-workspace-load';

type Profile = { id: string; organization_id?: string | null; role: string };
type Owner = { id: string; organizationId: string; role: string };
type Params = Parameters<Parameters<ReturnType<typeof createVisibleSync>['read']>[3]>[0];
type Query = (params: Params, signal: AbortSignal) =>
  PromiseLike<{ data: unknown; error: unknown; status?: number }>;
type Row = { id: string; deleted_at?: string | null };

// One instance per mounted portal. No versions are derived from React state,
// storage, edited rows or Realtime events. The server confirms every visible ID.
export function createWorkspaceVisibleSync(enabled: boolean, query: Query) {
  const sync = { reserves: createVisibleSync('reserves'), site_plans: createVisibleSync('site_plans') };
  let authority: Profile | undefined;
  let owner: Owner | undefined;

  function reset() {
    sync.reserves.reset();
    sync.site_plans.reset();
    authority = owner = undefined;
  }

  async function read(
    table: string, profile: Profile, userId: string, lease: AuthScopedLoadLease,
    options: Record<string, unknown>, full: () => Promise<Row[]>, progress: () => void,
  ): Promise<Row[]> {
    if (!enabled || (table !== 'site_plans' && table !== 'reserves')) return full();
    // A previous queue may dispatch after sign-out or a newer refresh.
    const current = () => lease.isCurrent() && !lease.signal.aborted;
    if (!current()) throw Object.assign(new Error('Lecture annulée.'), { name: 'AbortError' });
    if (profile.id !== userId) throw Object.assign(new Error('Session modifiée.'), { code: '42501' });
    if (!sameWorkspaceAuthority(authority, profile)) reset();
    // A support account must retain its explicit organisation. Never widen
    // project-specific, limited, differently ordered or otherwise scoped reads.
    if (!profile.organization_id || profile.role === 'super_admin' ||
        options.order !== 'created_at' || options.ascending ||
        Object.keys(options).some(key => key !== 'order' && key !== 'ascending')) return full();

    authority = profile;
    owner ??= { id: userId, organizationId: profile.organization_id, role: profile.role };
    try {
      const rows: Row[] = await sync[table].read(owner, lease.signal, current, async params => {
        try {
          const data = await readSupabase(signal => query(params, signal), { signal: lease.signal, retries: 0 });
          return { data };
        } catch (error) {
          const code = (error as { code?: string })?.code;
          if (code === 'PGRST202' || code === '42883') return { data: null, error: { code } };
          throw error;
        }
      }, full);
      progress();
      // The portal hides deleted plans but splits reserves into active and
      // trash only AFTER applying the company filter in the workspace.
      return table === 'site_plans' ? rows.filter(row => row.deleted_at == null) : rows;
    } catch (error) {
      if (current() && isVisibleReadDenied(error)) sync[table].reset();
      throw error;
    }
  }

  // A slow cache.put from an older refresh cannot finish after a subsequent
  // revocation. Queue only local storage operations, never the network reads.
  let pending = Promise.resolve();
  function store<T>(operation: () => Promise<T>): Promise<T> {
    if (!enabled) return operation();
    const result = pending.then(operation);
    pending = result.then(() => undefined, () => undefined);
    return result;
  }

  return { read, reset, store };
}

export function lostVisibleRows(before: Row[], after: Row[]) {
  if (!before.length) return false;
  const ids = new Set(after.map(row => row.id));
  return before.some(row => !ids.has(row.id));
}
