// A pin belongs to its plan, never to the current list or search result.
type NumberedReserve = {
  id?: unknown;
  plan_number?: unknown;
  planNumber?: unknown;
};

export function isPlanNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function storedPlanNumber(row: NumberedReserve | null | undefined): number | undefined {
  // An explicit SQL null (for example during a move) supersedes a cached alias.
  const value = row?.plan_number !== undefined ? row.plan_number : row?.planNumber;
  return isPlanNumber(value) ? value : undefined;
}

export function hasPlanNumberField(row: NumberedReserve) {
  return row.plan_number !== undefined || row.planNumber !== undefined;
}

export function planNumberForReport<T extends NumberedReserve & { plan_id?: unknown; planId?: unknown }>(row: T) {
  if (!(row.plan_id ?? row.planId)) return row;
  // Preserve null in JSON so the renderer can distinguish an unassigned pin
  // from older clients which only sent a positional index.
  return { ...row, planNumber: storedPlanNumber(row) ?? null };
}

export function reserveReference(row: NumberedReserve & { id: string; plan_id?: unknown; planId?: unknown }) {
  if (!(row.plan_id ?? row.planId)) return row.id;
  return '#' + (storedPlanNumber(row) ?? '…') + ' · ' + row.id;
}

export function orderedPlanSelection<T extends NumberedReserve>(reserves: readonly T[]) {
  return reserves.map(reserve => ({ reserve, number: storedPlanNumber(reserve) }))
    .sort((a, b) => (a.number ?? Infinity) - (b.number ?? Infinity));
}
