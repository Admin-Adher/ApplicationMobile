import type { Reserve } from '../constants/types';

type PlanIssue = Pick<Reserve, 'id' | 'createdAt' | 'planId' | 'status'>;

// Keep the native viewer's stable ordering when several dates are equal.
export function nativePlanNumbers(issues: readonly Pick<PlanIssue, 'id' | 'createdAt'>[]) {
  const sorted = [...issues].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return new Map(sorted.map((r, i) => [r.id, i + 1] as const));
}

// Use the authorized project list before applying any report filter. IDs are
// unique across plans, while each plan starts its own sequence.
export function nativeReportNumbers(
  issues: readonly PlanIssue[],
  currentPlanId: string | null,
  currentNumbers: ReadonlyMap<string, number>,
  includeClosed: boolean,
) {
  const plans = new Map<string, PlanIssue[]>();
  for (const r of issues) {
    if (!r.planId) continue;
    const group = plans.get(r.planId) ?? [];
    group.push(r);
    plans.set(r.planId, group);
  }

  const result = new Map<string, number>();
  for (const [planId, group] of plans) {
    const visible = planId === currentPlanId
      ? currentNumbers
      : nativePlanNumbers(group.filter(r => includeClosed || r.status !== 'closed'));
    // A report may include closed issues hidden from the viewer. Append them
    // without shifting a visible number, even when a closed issue has focus.
    const extra = nativePlanNumbers(group.filter(r => !visible.has(r.id)));
    for (const r of group) {
      result.set(r.id, visible.get(r.id) ?? (visible.size + extra.get(r.id)!));
    }
  }
  return result;
}
