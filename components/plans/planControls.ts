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
type ScopedPlan = NamedPlan & { id: string; buildingId?: string | null; levelId?: string | null };
type Structure = readonly { id: string; name: string; levels: readonly { id: string; name: string }[] }[];

// Hermes builds can differ in their support for Intl numeric sorting.
function byName(a: string, b: string) {
  const tokens = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/\d+|\D+/g) ?? [];
  const left = tokens(a), right = tokens(b);
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] === right[i]) continue;
    if (/^\d/.test(left[i]) && /^\d/.test(right[i])) {
      const diff = Number(left[i]) - Number(right[i]);
      if (diff) return diff;
    } else return left[i] < right[i] ? -1 : 1;
  }
  return left.length - right.length;
}

export function comparePlans(a: ScopedPlan, b: ScopedPlan) {
  return byName(a.name, b.name) || byName(a.building ?? '', b.building ?? '')
    || byName(a.level ?? '', b.level ?? '') || byName(a.id, b.id);
}

// Scope belongs to a building. Two levels called RDC need not have the same ID.
export function scopeForPlan(plan: ScopedPlan | undefined | null, buildings: Structure) {
  if (!buildings.length) return { building: plan?.building || 'all', level: plan?.level || 'all' };
  const building = buildings.find(b => plan?.buildingId ? b.id === plan.buildingId : b.name === plan?.building);
  const level = building?.levels.find(l => plan?.levelId ? l.id === plan.levelId : l.name === plan?.level);
  return { building: building?.id ?? 'all', level: level?.id ?? 'all' };
}

export function plansInScope<T extends ScopedPlan>(plans: T[], buildings: Structure, building: string, level: string) {
  if (building === '__none__') return plans.filter(p => !p.buildingId && !p.building);
  const selected = buildings.find(b => b.id === building);
  const buildingName = buildings.length ? selected?.name : building;
  const levelName = buildings.length ? selected?.levels.find(l => l.id === level)?.name : level;
  return plans.filter(p => (
    building === 'all' || (buildings.length && p.buildingId ? p.buildingId === building : !!buildingName && p.building === buildingName)
  ) && (
    level === 'all' || (buildings.length && p.levelId ? p.levelId === level : !!levelName && p.level === levelName)
  ));
}

export function planPosition<T extends { id: string }>(plans: T[], activeId: string | null) {
  const index = Math.max(0, plans.findIndex(plan => plan.id === activeId));
  return { current: plans[index], previous: plans[index - 1], next: plans[index + 1],
    position: plans.length ? index + 1 : 0, count: plans.length };
}

export function countOpenByPlan(rows: readonly {
  planId?: string | null; kind?: string; status: string; deletedAt?: string | null; archivedAt?: string | null
}[]) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (!row.planId || row.kind === 'observation' || row.archivedAt || row.deletedAt || row.status === 'closed') continue;
    counts.set(row.planId, (counts.get(row.planId) ?? 0) + 1);
  }
  return counts;
}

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
    plan: 'Plano', choose: 'Elegir un plano', previous: 'Plano anterior', next: 'Plano siguiente',
    level: 'Este nivel', building: 'Este edificio', site: 'Toda la obra', pinSize: 'Tamaño de marcadores',
    open: (n: number) => n === 1 ? '1 incidencia abierta' : n + ' incidencias abiertas',
    all: 'Todos los planos', search: 'Plano, edificio, nivel…', empty: 'Ningún plano encontrado',
    progress: 'Avance', followWork: 'Seguir los trabajos', options: 'Opciones del plano', noPlan: 'No hay plano disponible. ¿Crear la reserva sin plano?',
    without: 'Sin plano',
  };
  if (locale.startsWith('en')) return {
    plan: 'Plan', choose: 'Choose a plan', previous: 'Previous plan', next: 'Next plan',
    level: 'This level', building: 'This building', site: 'Entire site', pinSize: 'Marker size',
    open: (n: number) => n === 1 ? '1 open issue' : n + ' open issues',
    all: 'All plans', search: 'Plan, building, level…', empty: 'No plans found',
    progress: 'Progress', followWork: 'Track work', options: 'Plan options', noPlan: 'No plan available. Create the item without a plan?',
    without: 'Without a plan',
  };
  return {
    plan: 'Plan', choose: 'Choisir un plan', previous: 'Plan précédent', next: 'Plan suivant',
    level: 'Ce niveau', building: 'Ce bâtiment', site: 'Tout le chantier', pinSize: 'Taille des repères',
    open: (n: number) => n === 1 ? '1 réserve ouverte' : n + ' réserves ouvertes',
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
