import type { Reserve } from '../constants/types';

type Placement = Pick<Reserve, 'id' | 'planId' | 'planNumber'>;

/** A number belongs to one reserve on one plan, never to the form or its clone. */
export function numberForPlacement(next: Placement, source?: Placement | null): number | null {
  if (!source || next.id !== source.id || !next.planId || next.planId !== source.planId) return null;
  return source.planNumber ?? null;
}

/**
 * Pending photo, status or comment writes keep local edits authoritative, but
 * the number still comes from Supabase as soon as the create is acknowledged.
 * A response from a previous plan cannot number an optimistic move.
 */
export function syncPendingPlanNumbers<T extends Placement>(
  merged: T[],
  fresh: readonly T[],
  pendingIds: ReadonlySet<string>,
): T[] {
  if (!pendingIds.size) return merged;
  const server = new Map(fresh.map(row => [row.id, row] as const));
  return merged.map(row => {
    if (!pendingIds.has(row.id)) return row;
    const remote = server.get(row.id);
    if (!remote) return row;
    const planNumber = numberForPlacement(row, remote);
    return row.planNumber === planNumber ? row : { ...row, planNumber };
  });
}

/** Fetch all authorized rows, including older placements beyond PostgREST's cap. */
export async function readReservePages<T extends { id: string }>(
  read: (from: number, to: number) => Promise<{
    data: T[] | null;
    error: unknown;
    count: number | null;
  }>,
  signal?: AbortSignal,
): Promise<T[]> {
  const rows: T[] = [];
  const ids = new Set<string>();
  const limit = 1000;
  let total: number | null = null;
  for (;;) {
    // A replacement query owns the next snapshot. Stop even when a native
    // fetch delivers a late page despite its transport being cancelled.
    if (signal?.aborted) throw new Error('Reserve read cancelled');
    const { data, error, count } = await read(rows.length, rows.length + limit - 1);
    if (signal?.aborted) throw new Error('Reserve read cancelled');
    if (error) throw error;
    // Let the hook retry without replacing the cache with a partial snapshot.
    if (!data || (total !== null && count !== total)) throw new Error('Reserve snapshot changed');
    total = count;
    for (const row of data) {
      if (ids.has(row.id)) throw new Error('Reserve pages overlapped');
      ids.add(row.id);
      rows.push(row);
    }
    if (total === null ? data.length < limit : rows.length === total) return rows;
    if (!data.length || (total !== null && rows.length > total)) throw new Error('Incomplete reserve snapshot');
  }
}
