import { pendingIdsForTable, type PendingIdQueuedOperation } from './offlineQueuePendingIds';

type Collection = 'reserves' | 'site_plans';
interface Owner { id: string; role: string; organizationId?: string | null }
type Entry = { rev: string; body: string };
type Snapshot = { owner: Owner; org: string | null; rows: Map<string, Entry>; start: number };
type Params = { p_owner: string; p_kind: Collection; p_org: string | null; p_known: Record<string, string> };
type Response = { data: any; error?: { code?: string } | null };
type Row = { id: string };
const MAX_ROWS = 2000;
const MAX_SNAPSHOT_CHARS = 4 * 1024 * 1024;
const MAX_AGE = 5 * 60_000;

// Raw server rows are detached from optimistic edits. Never persist a version
// token or reuse it for another account, mount, organisation or collection.
export function createVisibleSync(kind: Collection) {
  let snapshot: Snapshot | undefined;
  let generation = 0;
  let unavailable = false;
  function reset() { generation++; snapshot = undefined; unavailable = false; }

  async function read(
    owner: Owner, signal: AbortSignal, current: () => boolean,
    get: (params: Params) => Promise<Response>, full: () => Promise<Row[]>,
  ): Promise<Row[]> {
    const sequence = ++generation;
    const org = owner.role === 'super_admin' ? null : owner.organizationId || null;
    const now = Date.now();
    const base = snapshot?.owner === owner && snapshot.org === org &&
      now >= snapshot.start && now - snapshot.start < MAX_AGE ? snapshot : undefined;
    function check() {
      if (sequence !== generation || signal.aborted || !current()) {
        const error = new Error('Superseded list read');
        error.name = 'AbortError';
        throw error;
      }
    }
    const fallback = async () => {
      check();
      snapshot = undefined;
      const all = await full();
      check();
      return all;
    };
    check();
    if (unavailable) return fallback();
    const known: Record<string, string> = Object.create(null);
    base?.rows.forEach(({ rev }, id) => { known[id] = rev; });
    const { data, error } = await get({ p_owner: owner.id, p_kind: kind, p_org: org, p_known: known });
    check();
    if (error) {
      // Do not turn auth failures, outages or overload into a second request.
      if (error.code !== 'PGRST202' && error.code !== '42883') throw error;
      unavailable = true;
      return fallback();
    }
    if (data?.fallback === true) { unavailable = true; return fallback(); }
    if (data?.owner !== owner.id || data.kind !== kind || data.org !== org) {
      snapshot = undefined;
      throw new Error('Mismatched list scope');
    }
    if (!Array.isArray(data.items) || data.items.length !== data.count || data.count > MAX_ROWS) {
      return fallback();
    }
    const rows = new Map<string, Entry>();
    const all: Row[] = [];
    let chars = 0;
    for (const item of data.items) {
      if (!Array.isArray(item) || item.length !== 3) return fallback();
      const [id, rev, body] = item;
      if (typeof id !== 'string' || !id || rows.has(id) || typeof rev !== 'string' || !rev) return fallback();
      if (body === null) {
        const prev = base?.rows.get(id);
        if (!prev || prev.rev !== rev) return fallback();
        chars += prev.body.length;
        rows.set(id, prev);
        all.push(JSON.parse(prev.body));
      } else {
        if (body?.id !== id || (org && body.organization_id !== org)) return fallback();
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
      unavailable = true;
      snapshot = undefined;
    } else {
      snapshot = { owner, org, rows, start: base?.start ?? now };
    }
    return all;
  }
  return { read, reset };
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
  server.forEach(row => keep.add(row.id));
  return local.filter(row => keep.has(row.id));
}
