/** All edits in the filters sheet belong to a disposable snapshot until Apply. */
export interface PlanFilters {
  status: string;
  company: string;
  reserveLevel: string;
  building: string;
  planLevel: string;
  layers: string[];
}

export function clearedFilters(): PlanFilters {
  return { status: 'all', company: 'all', reserveLevel: 'all', building: 'all', planLevel: 'all', layers: [] };
}

export function countFilters(filters: PlanFilters, includeBuilding: boolean, includeLevel: boolean): number {
  const criteria = [filters.status, filters.company, filters.reserveLevel];
  if (includeBuilding) criteria.push(filters.building);
  if (includeLevel) criteria.push(filters.planLevel);
  return criteria.filter(value => value !== 'all').length + Number(filters.layers.length > 0);
}

export function switchScope(filters: PlanFilters, building: string, planLevel: string): PlanFilters {
  if (building === filters.building && planLevel === filters.planLevel) return filters;
  // Reserve levels and DXF layers belong to one file and cannot follow across scopes.
  return { ...filters, building, planLevel, reserveLevel: 'all', layers: [] };
}

type NamedPlan = { name: string; building?: string | null; level?: string | null };

export function planTabName(name: string): string {
  const compact = name.trim().replace(/\.(?:pdf|dxf|jpe?g|png|webp)$/i, '').trim();
  return compact || name.trim();
}

export function matchesPlan(plan: NamedPlan, query: string): boolean {
  const fold = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const text = fold([plan.name, plan.building, plan.level].join(' '));
  return fold(query).trim().split(/\s+/).every(word => text.includes(word));
}

export function planCopy(locale: string) {
  if (locale.startsWith('es')) return {
    all: 'Todos los planos', search: 'Plano, edificio, nivel…', empty: 'Ningún plano encontrado',
    progress: 'Avance', followWork: 'Seguir los trabajos', options: 'Opciones del plano', noPlan: 'No hay plano disponible. ¿Crear la reserva sin plano?',
    without: 'Sin plano',
  };
  if (locale.startsWith('en')) return {
    all: 'All plans', search: 'Plan, building, level…', empty: 'No plans found',
    progress: 'Progress', followWork: 'Track work', options: 'Plan options', noPlan: 'No plan available. Create the item without a plan?',
    without: 'Without a plan',
  };
  return {
    all: 'Tous les plans', search: 'Plan, bâtiment, niveau…', empty: 'Aucun plan trouvé',
    progress: 'Avancement', followWork: 'Suivre les travaux', options: 'Options du plan', noPlan: 'Aucun plan disponible. Créer la réserve sans plan ?',
    without: 'Sans plan',
  };
}

export function confirmedPoint(
  draft: { x: number; y: number; planId: string } | null,
  planId: string | null,
  creating: boolean,
  permissions: { canCreate: boolean; canEdit: boolean },
  canMovePins: boolean,
) {
  if (!draft || !planId || draft.planId !== planId) return null;
  if (creating ? !permissions.canCreate : !permissions.canEdit || !canMovePins) return null;
  if (![draft.x, draft.y].every(n => Number.isFinite(n) && n >= 0 && n <= 100)) return null;
  return { planId, x: Math.round(draft.x), y: Math.round(draft.y) };
}
