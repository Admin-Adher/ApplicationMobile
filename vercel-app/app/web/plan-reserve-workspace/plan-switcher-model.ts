import { normalizeWorkspaceText as fold } from './workspace-model';

export type SwitchPlan = {
  id: string;
  project: string;
  name: string;
  buildingId: string;
  building: string;
  levelId: string;
  level: string;
  revision: string;
  source: string;
  type: string;
  count: number;
  detail?: boolean;
};

// Older plans only carry the location label. Never join two different, known IDs.
function samePlace(id: string, label: string, otherId: string, otherLabel: string) {
  if (id && otherId) return id === otherId;
  return fold(label) === fold(otherLabel) && (!!label || (!id && !otherId));
}

export function planSequence(plans: SwitchPlan[], selectedId: string, locale: string) {
  const selected = plans.find(plan => plan.id === selectedId);
  if (!selected) return null;
  const { compare } = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
  const byName = (a: SwitchPlan, b: SwitchPlan) => compare(a.name, b.name)
    || compare(a.revision, b.revision) || a.id.localeCompare(b.id);
  const project = plans.filter(plan => plan.project === selected.project)
    .sort((a, b) => compare(a.building, b.building) || compare(a.level, b.level) || byName(a, b));
  const level = project.filter(plan => plan.id === selected.id || (
    samePlace(plan.buildingId, plan.building, selected.buildingId, selected.building)
    && samePlace(plan.levelId, plan.level, selected.levelId, selected.level)
  )).sort(byName);
  const index = level.findIndex(plan => plan.id === selectedId);
  return { selected, project, level, index, previous: level[index - 1], next: level[index + 1] };
}

export function findSwitchPlans(plans: SwitchPlan[], query: string) {
  const terms = fold(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return plans;
  return plans.filter(plan => {
    const text = fold([plan.name, plan.building, plan.level, plan.revision].join(' '));
    return terms.every(term => text.includes(term));
  });
}
