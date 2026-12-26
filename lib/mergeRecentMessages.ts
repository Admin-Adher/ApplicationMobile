import { replaceEqualDeep } from '@tanstack/react-query';

// Merge the fresh server response before deciding whether the UI needs a
// new list. Offline-only rows, local fields and server-side edits all survive.
export function mergeRecentMessages<T extends { id: string }>(
  previous: T[], fresh: T[], compare: (a:T,b:T) => number, trim: (rows:T[]) => T[],
  share: boolean,
): T[] {
  const remaining = new Map(fresh.map(row => [row.id, row]));
  let matched = false;
  let changed = false;
  const rows = previous.map(row => {
    const next = remaining.get(row.id);
    if (!next) return row;
    matched = true;
    remaining.delete(row.id);
    const merged = { ...row, ...next };
    const value = share ? replaceEqualDeep(row, merged) : merged;
    if (value !== row) changed = true;
    return value;
  });
  if (!remaining.size && (!matched || (!changed &&
      rows.every((row,i) => i === 0 || compare(rows[i-1],row) <= 0)))) return previous;
  rows.push(...remaining.values());
  return trim(rows.sort(compare));
}
