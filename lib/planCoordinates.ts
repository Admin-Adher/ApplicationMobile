// The shared storage and display unit is a percentage of the rendered page.
// In particular, 0.5 means half a percent even when both axes are close to 0.
export function planPercent(value: number): number {
  const bounded = Math.max(0, Math.min(100, value));
  return Math.round(bounded * 1000) / 1000;
}

export function normalizePlanPercent(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) ? planPercent(n) : null;
}

export function planPoint(x: number, y: number) {
  if (![x, y].every(n => Number.isFinite(n) && n >= 0 && n <= 100)) return null;
  return { x: planPercent(x), y: planPercent(y) };
}

type Placement = { planId?: string; planX?: number; planY?: number };

// A photo, title or status edit may carry a stale copy of the marker. Keep
// the latest cached position and omit it entirely from every such write,
// including updates queued before the server has returned a row version.
export function reservePlacementForEdit(draft: Placement, latest: Placement | null, intent?: 'placement') {
  const { planId, planX, planY } = intent === 'placement' ? draft : latest ?? draft;
  return {
    local: { planId, planX, planY },
    patch: intent === 'placement'
      ? { plan_id: planId ?? null, plan_x: planX ?? null, plan_y: planY ?? null }
      : {},
  };
}
