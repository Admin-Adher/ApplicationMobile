import type { Catalog, Input, Lang, Task } from './contracts';

// The plan picker does not need the site's full lists of visits, contacts,
// documents and reserves. The preview loads its own pins under caller RLS.
export function catalogInput(projectId: string, lang: Lang, task: Task): Input {
  return { projectId, lang, task: 'catalog', ...(task === 'plan' ? { catalogFor: 'plan' as const } : {}) };
}

// Mount the selected reader while the picker loads. This contains no asset,
// cached bytes or permissions. /file independently authorizes each preview.
// Never replace a negative permission check or a stale selection with this.
export function openingPlan(task: Task, choice?: string, label?: string): Catalog | undefined {
  if (task !== 'plan' || !choice) return;
  return { project: '', enabled: false, canCreate: false, canExport: false,
    plans: [{ id: choice, label: label || '' }], reserves: [], visits: [], companies: [], documents: [] };
}

export function isPlanCatalog(value: unknown, planId: string): value is Catalog {
  if (!value || typeof value !== 'object') return false;
  const c = value as Partial<Catalog>;
  return typeof c.project === 'string' && typeof c.enabled === 'boolean' &&
    typeof c.canCreate === 'boolean' && typeof c.canExport === 'boolean' &&
    [c.reserves,c.visits,c.companies,c.documents].every(Array.isArray) &&
    Array.isArray(c.plans) && c.plans.every(p => p && typeof p.id === 'string' && typeof p.label === 'string') &&
    c.plans.some(p => p.id === planId);
}
