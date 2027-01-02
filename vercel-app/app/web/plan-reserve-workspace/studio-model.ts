import { floorNumber, legacyPlanRef } from './volume-source';
import type { SwitchPlan } from './plan-switcher-model';

export type StudioMode = 'plan' | 'volume' | 'split';
export function companionSheets<T extends SwitchPlan>(selected: T | undefined, sheets: readonly T[]) {
  // A location name alone cannot disambiguate a missing building ID.
  if (!selected?.project || selected.detail || !selected.buildingId || !selected.level || selected.type !== 'pdf' || !selected.source) return [];
  const floor = floorNumber(selected.level);
  if (floor === undefined) return [];
  return sheets.filter(s => !s.detail && s.id !== selected.id && s.project === selected.project &&
    (s.source.startsWith('btmedia://') || legacyPlanRef(s.source)) && Math.abs((floorNumber(s.level) ?? NaN) - floor) === 1 &&
    s.type === 'pdf' && Boolean(s.source) && s.source !== selected.source &&
    s.buildingId === selected.buildingId && !!s.level && s.level !== selected.level &&
    (!s.levelId || !selected.levelId || s.levelId !== selected.levelId));
}

export function splitPercent(value: number) {
  return Number.isFinite(value) ? Math.min(67, Math.max(33, Math.round(value))) : 50;
}

export function clampMode(mode: StudioMode, editableLayer: boolean, enabled: boolean, compact: boolean): StudioMode {
  if (editableLayer || !enabled) return 'plan';
  return compact && mode === 'split' ? 'volume' : mode;
}
