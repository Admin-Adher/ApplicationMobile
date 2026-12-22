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

export function revise(
  current: InspectionItem,
  change: Partial<InspectionItem>,
  context: InspectionContext,
  lang: InspectionLanguage,
): InspectionItem {
  const next = { ...current, ...change, confirmed: false };
  if (change.at !== undefined) delete next.photoRef;
  const match = matchInspection(next, context, lang);
  const old = matchInspection(current, context, lang);
  // A manually chosen company stays in place. A new lot or zone can update a suggestion.
  if (change.companyId !== undefined && change.companyId !== current.companyId) {
    next.responsible = change.companyId === match.companyId ? match.responsible : '';
  } else if (change.lotId !== undefined || change.zone !== undefined) {
    if (!current.companyId || current.companyId === old.companyId) {
      next.companyId = match.companyId;
      if (current.companyId !== next.companyId || current.responsible === old.responsible) {
        next.responsible = match.responsible;
      }
    }
  }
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
