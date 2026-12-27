import { createVisibleSync, isVisibleReadDenied } from '../../lib/visibleSync';
import type { AuthScopedLoadLease } from './auth-load-guard';
import { boundedRead, readSupabase } from './bounded-read';
import { sameWorkspaceAuthority } from './progressive-workspace-load';

type Profile = { id: string; organization_id?: string | null; role: string };
type Owner = { id: string; organizationId: string; role: string };
type Params = Parameters<Parameters<ReturnType<typeof createVisibleSync>['read']>[3]>[0];
type Query = (params: Params, signal: AbortSignal) =>
  PromiseLike<{ data: unknown; error: unknown; status?: number }>;
type Row = { id: string; deleted_at?: string | null };
type WebSession = { access_token: string; user: { id: string; is_anonymous?: boolean } };
type PlanSync = { organizationId?: string; getSession: () => Promise<WebSession | null> };

// Same-origin, user-authorized read. Never give this transport a database
// fallback or capture a bearer at mount time. The lease also covers Auth.
async function readPlanList(params: Params, signal: AbortSignal, current: () => boolean, pilot: PlanSync) {
  function check() {
    if (signal.aborted || !current()) throw Object.assign(new Error('Lecture annulée.'), { name: 'AbortError' });
  }
  check();
  const session = await pilot.getSession();
  check();
  if (!session?.access_token || session.user?.id !== params.p_owner || session.user.is_anonymous ||
      params.p_org !== pilot.organizationId) {
    throw Object.assign(new Error('Session modifiée.'), { status: 401 });
  }
  const response = await fetch('/api/plan-sync', {
    method: 'POST', signal, mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store',
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json',
      Authorization: 'Bearer ' + session.access_token,
      'X-BuildTrack-Client': 'web', 'X-BuildTrack-Client-Version': 'web-current',
      'X-BuildTrack-Media-Protocol': '1',
    },
    body: JSON.stringify(params),
  });
  check();
  if (response.status !== 200 || response.redirected) {
    throw Object.assign(new Error('Synchronisation indisponible.'), { status: response.status });
  }
  if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new Error('Réponse de synchronisation invalide.');
  }
  const data = await response.json();
  check();
  if (!data || data.error || data.fallback || Object.keys(data).length !== 5 ||
      !Array.isArray(data.items) || data.items.length > 2000 ||
      data.items.some((entry: unknown) => !Array.isArray(entry) || entry.length !== 3 ||
        typeof entry[1] !== 'string' || entry[1].length > 64 ||
        !/^\d+\/\d+\/\(\d+,\d+\)$/.test(entry[1]) ||
        (entry[2] !== null && (typeof entry[2]?.chantier_id !== 'string' || !entry[2].chantier_id)))) throw new Error('Liste incomplète.');
  return { data };
}

// One instance per mounted portal. No versions are derived from React state,
// storage, edited rows or Realtime events. The server confirms every visible ID.
export function createWorkspaceVisibleSync(enabled: boolean, query: Query, pilot?: PlanSync) {
  const org = pilot?.organizationId;
  const configured = !!org && org !== '*' && org.trim() === org;
  const delegates = (profile: Profile | null | undefined) => configured && !!profile?.id &&
    profile.organization_id === org && !!profile.role && profile.role !== 'super_admin';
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
    const delegated = delegates(profile);
    if ((!enabled && !delegated) || (table !== 'site_plans' && table !== 'reserves')) return full();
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
      const list = sync[table];
      const rows: Row[] = delegated && pilot
        ? await list.read(owner, lease.signal, current, params => boundedRead(
          signal => readPlanList(params, signal, current, pilot), { signal: lease.signal, retries: 0 }))
        : await list.read(owner, lease.signal, current, async params => {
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
    if (!enabled && !configured) return operation();
    const result = pending.then(operation);
    pending = result.then(() => undefined, () => undefined);
    return result;
  }

  return { read, reset, store, delegates };
}

export function lostVisibleRows(before: Row[], after: Row[]) {
  if (!before.length) return false;
  const ids = new Set(after.map(row => row.id));
  return before.some(row => !ids.has(row.id));
}
