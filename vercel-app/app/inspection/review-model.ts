import { inspectionSourceWarnings, matchInspection } from '../../lib/inspection-matching';
import type { InspectionContext, InspectionDetail, InspectionItem, InspectionLanguage } from '../../lib/inspection-types';

export function clock(seconds: number) {
  const n = Math.floor(seconds);
  return [Math.floor(n / 60), n % 60].map(unit => String(unit).padStart(2, '0')).join(':');
}

export function newFinding(detail: InspectionDetail, time: number): InspectionItem {
  const at = Math.max(0, Math.min(detail.duration, Math.floor(time * 100) / 100));
  const zone = [...detail.zones].reverse().find(z => z.at <= at) ?? detail.zones[0];
  return {
    source: 'manual', id: crypto.randomUUID(), at, x: zone.x, y: zone.y, zone: zone.label,
    title: '', description: '', action: '', trade: '', companyId: '', lotId: '', responsible: '',
    deadline: '', priority: 'medium', confirmed: false, selected: true, warnings: [], duplicateIds: [],
  };
}

// The matcher always reports a missing package first when none is selected.
// In a project without packages that choice is impossible. Keep other alerts (MEP, duplicates).
export function reviewMatch(item: InspectionItem, context: InspectionContext, lang: InspectionLanguage) {
  const match = matchInspection(item, context, lang);
  if (!context.lots.length) match.warnings = match.warnings.slice(1);
  return match;
}

export function revise(
  current: InspectionItem,
  change: Partial<InspectionItem>,
  context: InspectionContext,
  lang: InspectionLanguage,
): InspectionItem {
  // A suggestion is never an instruction to replace a human's choice. Accepting
  // a suggestion sends the corresponding field(s) in change, just like typing.
  const next = { ...current, ...change };
  const changed = (field: keyof InspectionItem) => next[field] !== current[field];
  const moved = changed('x') || changed('y') || changed('zone') || changed('at');
  if (moved) next.pointVerified = false;
  if (moved || changed('title') || changed('description') || changed('companyId') ||
      changed('lotId') || changed('warnings')) next.confirmed = false;
  if (change.at !== undefined) delete next.photoRef;
  const match = reviewMatch(next, context, lang);
  next.duplicateIds = match.duplicateIds;
  next.warnings = [...new Set([...inspectionSourceWarnings(next.warnings), ...match.warnings])];
  return next;
}

export function mergeFindings(a: InspectionItem, b: InspectionItem) {
  const description = [...new Set([a.description, b.title === a.title ? '' : b.title, b.description].filter(Boolean))].join('\n');
  const action = [...new Set([a.action, b.action].filter(Boolean))].join('\n');
  if (description.length > 1500 || action.length > 600) return null;
  return { description, action, warnings: [...new Set([...a.warnings, ...b.warnings])] };
}
