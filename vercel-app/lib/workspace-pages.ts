import { readSupabase } from './bounded-read';
import { yieldWorkspacePage } from './plan-read-priority';

const PAGE_SIZE = 1000;
const HEAVY_PAGE_SIZE = 200;
const MIN_PAGE_SIZE = 50;

/**
 * Galleries, signatures and comment history make these rows much larger
 * than the rest of the workspace. Keep pages sequential inside their existing
 * queue slot. Never expose a partial table, even on cancellation or retry.
 */
export async function readWorkspacePages<T>(
  table: string,
  read: (signal: AbortSignal, from: number, to: number) =>
    PromiseLike<{ data: T[] | null; error: unknown; status?: number }>,
  options: { limit?: number; signal?: AbortSignal; onProgress?: () => void } = {},
): Promise<T[]> {
  const heavy = table === 'reserves' || table === 'photos' || table === 'messages';
  let pageSize = heavy ? HEAVY_PAGE_SIZE : PAGE_SIZE;
  const rows: T[] = [];
  const limit = options.limit ?? Infinity;
  let pausedMs = 0;
  while (rows.length < limit) {
    // Re-read the last row as a boundary check on large, frequently edited
    // tables. Offset drift must not silently remove or duplicate a reserve.
    const overlap = heavy && rows.length ? 1 : 0;
    // Keep cold first pages immediate. Never hold an SDK request open
    // while yielding the next heavy range to a foreground drawing.
    if (overlap) pausedMs = await yieldWorkspacePage(pausedMs, options.signal);
    const from = rows.length - overlap;
    let attempts = 0;
    let count = 0;
    const page = await readSupabase<T[]>(signal => {
      // Only a transient error can enter the second attempt. Restart *this*
      // page at the same offset, with fewer rows and no extra retry budget.
      if (attempts++ && heavy) pageSize = Math.max(MIN_PAGE_SIZE, Math.floor(pageSize / 2));
      count = Math.min(pageSize + overlap, limit - from);
      return read(signal, from, from + count - 1);
    }, { signal: options.signal });
    if (options.signal?.aborted) throw Object.assign(new Error('Lecture annulée.'), { name: 'AbortError' });
    if (overlap) {
      const expected = (rows[rows.length - 1] as { id?: unknown })?.id;
      if (expected == null || (page?.[0] as { id?: unknown })?.id !== expected) {
        throw new Error('Données modifiées pendant la synchronisation. Réessayez.');
      }
    }
    const items = page ?? [];
    rows.push(...items.slice(overlap));
    options.onProgress?.();
    if (items.length < count) break;
  }
  return rows;
}

/** Preserve the initial guard when stuck, but do not abort unrelated tables
 * just because other datasets consumed the first slots in the read queue. */
export function workspaceReadDeadline(cancel: () => void) {
  const started = Date.now();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const progress = () => {
    if (stopped) return;
    clearTimeout(timer);
    const remaining = 120_000 - (Date.now() - started);
    const expire = () => { stopped = true; cancel(); };
    if (remaining <= 0) expire();
    else timer = setTimeout(expire, Math.min(40_000, remaining));
  };
  progress();
  return { progress, stop() { stopped = true; clearTimeout(timer); } };
}
