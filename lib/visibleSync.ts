import { mergeWithCache } from './offlineCacheMerge';
import { pendingIdsForTable, type PendingIdQueuedOperation } from './offlineQueuePendingIds';

type Collection = 'reserves' | 'site_plans';
interface Owner { id: string; role: string; organizationId?: string | null }
type Entry = { rev: string; body: string };
type Snapshot = { owner: Owner; org: string | null; rows: Map<string, Entry>; start: number; strict: boolean };
type Params = { p_owner: string; p_kind: Collection; p_org: string | null; p_known: Record<string, string> };
type Response = { data: any; error?: { code?: string } | null };
type Row = { id: string };
const MAX_ROWS = 2000;
const MAX_SNAPSHOT_CHARS = 4 * 1024 * 1024;
const MAX_AGE = 5 * 60_000;

class ScopeMismatch extends Error {
  constructor() { super('Mismatched list scope'); }
}

// An explicit refusal is different from an unreachable service. Only a
// successful scoped read can lift the restriction after access was denied.
export function isVisibleReadDenied(error: unknown): boolean {
  if (error instanceof ScopeMismatch) return true;
  if (!error || typeof error !== 'object') return false;
  const { code, status } = error as { code?: string; status?: number };
  return status === 401 || status === 403 ||
    ['42501','PGRST301','PGRST302','PGRST303'].includes(code ?? '');
}

// Raw server rows are detached from optimistic edits. Never persist a version
// token or reuse it for another account, mount, organisation or collection.
export function createVisibleSync(kind: Collection) {
  let snapshot: Snapshot | undefined;
  let generation = 0;
  let unavailable = false;
  let deniedOwner: string | undefined;
  function reset() { generation++; snapshot = undefined; unavailable = false; }

  async function read(
    owner: Owner, signal: AbortSignal, current: () => boolean,
    get: (params: Params) => Promise<Response>, full?: () => Promise<Row[]>,
  ): Promise<Row[]> {
    const sequence = ++generation;
    function check() {
      if (sequence !== generation || signal.aborted || !current()) {
        const error = new Error('Superseded list read');
        error.name = 'AbortError';
        throw error;
      }
    }
    try {
      const result = await load(owner, get, full, check);
      check();
      deniedOwner = undefined;
      return result;
    } catch (error) {
      // A late refusal cannot hide a later owner's successfully read rows.
      check();
      if (isVisibleReadDenied(error)) deny(owner.id);
      throw error;
    }
  }

  function deny(owner: string) {
    snapshot = undefined;
    deniedOwner = owner;
  }

  function local<T extends Row>(owner: string | undefined, rows: T[] | null, queue: readonly PendingIdQueuedOperation[]) {
    return owner && deniedOwner === owner ? visibleLocalRows(kind, [], rows, queue) : rows;
  }

  async function load(
    owner: Owner, get: (params: Params) => Promise<Response>, full: (() => Promise<Row[]>) | undefined, check: () => void,
  ): Promise<Row[]> {
    const org = owner.role === 'super_admin' ? null : owner.organizationId || null;
    const now = Date.now();
    // The delegated transport supplies no SQL fallback. Its revision stamps
    // cannot be reused by the old reader, even for the same mounted owner.
    const strict = !full;
    const base = snapshot?.owner === owner && snapshot.org === org && snapshot.strict === strict &&
      now >= snapshot.start && now - snapshot.start < MAX_AGE ? snapshot : undefined;
    const fallback = async () => {
      check();
      snapshot = undefined;
      if (!full) throw new Error('Incomplete delegated list');
      const all = await full();
      check();
      return all;
    };
    check();
    if (unavailable && full) return fallback();
    const known: Record<string, string> = Object.create(null);
    base?.rows.forEach(({ rev }, id) => { known[id] = rev; });
    const { data, error } = await get({ p_owner: owner.id, p_kind: kind, p_org: org, p_known: known });
    check();
    if (error) {
      // Do not turn auth failures, outages or overload into a second request.
      if (strict || (error.code !== 'PGRST202' && error.code !== '42883')) throw error;
      unavailable = true;
      return fallback();
    }
    if (data?.fallback === true) { if (full) unavailable = true; return fallback(); }
    if (!data || typeof data !== 'object') throw new Error('Empty list response');
    if (data.owner !== owner.id || data.kind !== kind || data.org !== org) {
      snapshot = undefined;
      throw new ScopeMismatch();
    }
    if (!Array.isArray(data.items) || data.items.length !== data.count || data.count > MAX_ROWS) {
      return fallback();
    }
    const rows = new Map<string, Entry>();
    // Also detect duplicates after the snapshot retention budget is spent.
    const seen = new Set<string>();
    const all: Row[] = [];
    let chars = 0;
    // Give native input and drawing a turn during both cold serialization
    // and reconstruction. The snapshot is published only after the last row.
    let sliceStart = Date.now();
    for (const item of data.items) {
      if (all.length && all.length % 32 === 0 &&
          (all.length % 128 === 0 || Date.now() - sliceStart >= 5)) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        check();
        sliceStart = Date.now();
      }
      if (!Array.isArray(item) || item.length !== 3) return fallback();
      const [id, rev, body] = item;
      if (typeof id !== 'string' || !id || seen.has(id) || typeof rev !== 'string' || !rev) return fallback();
      seen.add(id);
      if (body === null) {
        const prev = base?.rows.get(id);
        if (!prev || prev.rev !== rev) return fallback();
        chars += prev.body.length;
        rows.set(id, prev);
        all.push(JSON.parse(prev.body));
      } else {
        if (body?.id !== id) return fallback();
        if (org && body.organization_id !== org) throw new ScopeMismatch();
        if (chars <= MAX_SNAPSHOT_CHARS) {
          const serialized = JSON.stringify(body);
          chars += serialized.length;
          if (chars <= MAX_SNAPSHOT_CHARS) rows.set(id, { rev, body: serialized });
        }
        all.push(body);
      }
    }
    check();
    if (chars > MAX_SNAPSHOT_CHARS) {
      // The response is still complete. Do not retain oversized snapshots
      // or keep reattempting them for the duration of this mounted session.
      if (full) unavailable = true;
      snapshot = undefined;
    } else {
      snapshot = { owner, org, rows, start: base?.start ?? now, strict };
    }
    return all;
  }
  return { read, reset, local, deny };
}

function pendingRevisions(queue: readonly PendingIdQueuedOperation[]) {
  const links = new Map<string,string>();
  for (const op of queue) {
    if (op.terminal || op.table !== 'site_plans' || op.op !== 'rpc' ||
        op.rpc?.fn !== 'create_site_plan_revision_with_reserve_migration') continue;
    const child = op.rpc.args?.p_new_plan?.id ?? op.data?.id;
    const parent = op.rpc.args?.p_parent_plan_id;
    if (typeof child === 'string' && child && typeof parent === 'string' && parent && child !== parent)
      links.set(child, parent);
  }
  return links;
}

// Once RLS returned a complete snapshot, the five-minute optimistic grace
// window may not retain removed server rows. Unsent creates remain local.
// Keep the write outbox itself intact for conflict handling on replay.
export function visibleLocalRows<T extends Row>(
  kind: Collection, server: T[], local: T[] | null, queue: readonly PendingIdQueuedOperation[],
) {
  if (!local?.length) return local;
  const keep = pendingIdsForTable(queue.filter(op => !op.terminal &&
    (op.op === 'insert' || op.rpc?.fn === 'create_reserve_with_photos')), kind);
  if (kind === 'site_plans') pendingRevisions(queue).forEach((_,child) => keep.add(child));
  server.forEach(row => keep.add(row.id));
  return local.filter(row => keep.has(row.id));
}

// A pending revision owns its new row, not the previous server row.
// Preserve only the parent's local latest-version marker if still visible.
// In particular an old parent URI can never replace a newly authorized URI.
export function mergeVisiblePlans<T extends Row & { isLatestRevision?: boolean }>(
  server: T[], local: T[] | null, queue: readonly PendingIdQueuedOperation[],
): T[] {
  const revisions = pendingRevisions(queue);
  const pending = pendingIdsForTable(queue, 'site_plans');
  revisions.forEach((_,child) => pending.add(child));
  const merged = mergeWithCache(server, visibleLocalRows('site_plans', server, local, queue), pending, {queueLoaded:true});
  if (!revisions.size) return merged;
  const parents = new Set(merged.map(row => revisions.get(row.id)).filter(Boolean));
  return merged.map(row => parents.has(row.id) ? {...row, isLatestRevision:false} : row);
}
