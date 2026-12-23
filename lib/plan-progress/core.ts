import {mepTransitionProblem} from './editor/mep-transition';
/** Shared wire contract. Coordinates use the PDF viewport normalised to 1000 units. */
export type ProgressDocument = {
  elements: Record<string, unknown>[];
  calibrations: Record<string, number>;
  billed: Record<string, number>;
};
export type ProgressChange = { target: 'elements' | 'calibrations' | 'billed'; key: string; before: unknown; after: unknown };
export type ProgressOperation = { id: string; planId: string; sourceRef: string; changes: ProgressChange[] };
export const emptyProgress = (): ProgressDocument => ({ elements: [], calibrations: {}, billed: {} });
/** Match the existing viewer's PDF default for legacy plans without file_type. */
export function canTrackPdfPlan(plan: { uri?: unknown; file_type?: unknown; fileType?: unknown } | null | undefined) {
  if (!plan || typeof plan.uri !== 'string' || !plan.uri) return false;
  // Pending imports change reference after upload. Do not attach coordinates
  // to a temporary file/blob reference that the server cannot authorise/replay.
  if (/^(file|content|blob|ph|assets-library|data):/i.test(plan.uri) || /^[a-z]:[\\/]/i.test(plan.uri)) return false;
  const type = String(plan.file_type ?? plan.fileType ?? '').toLowerCase();
  if (type) return type === 'pdf' || type === 'application/pdf';
  return !/\.(png|jpe?g|gif|webp|dxf)(?:[?#]|$)|^data:image\//i.test(plan.uri);
}
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key,canonical((value as Record<string,unknown>)[key])])) : value ?? null;
const equal = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
export type MepMetadata = {
  discipline: 'plumbing' | 'hvac' | 'cfo' | 'cfa' | 'sprinkler' | 'other';
  network: string; subnetwork: string; zone: string;
  quantityMode: 'drawing' | 'manual' | 'estimate'; plannedQuantity: number | null;
  unit: 'm' | 'u' | 'm²' | 'm³'; weight: number; responsibleId?: string | null;
};
export type MepBlocker = {
  id: string; point: { x: number; y: number }; description: string; photoRefs: string[];
  companyId: string; responsibleId: string | null; dueDate: string | null; openedAt: string;
  status: 'open' | 'assigned' | 'in_progress' | 'resolved' | 'closed';
  blocksProgress: boolean; priority: 'normal' | 'high' | 'critical';
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const positiveMeasure = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 1e9;
/** Local references remain durable offline; the host resolves them before RPC. */
export function validateMepElement(el: Record<string, unknown>) {
  const m = el.mep;
  if (m != null && (!record(m) || Object.keys(m).some(k => !['discipline','network','subnetwork','zone','quantityMode','plannedQuantity','unit','weight','responsibleId'].includes(k)) ||
    !['plumbing','hvac','cfo','cfa','sprinkler','other'].includes(String(m.discipline)) ||
    ['network','subnetwork','zone'].some(k => typeof m[k] !== 'string' || String(m[k]).length > 120) || !String(m.network).trim() ||
    !['drawing','manual','estimate'].includes(String(m.quantityMode)) || !['m','u','m²','m³'].includes(String(m.unit)) || !positiveMeasure(m.weight) ||
    !Object.prototype.hasOwnProperty.call(m,'plannedQuantity') || (m.plannedQuantity !== null && !positiveMeasure(m.plannedQuantity)) ||
    (m.quantityMode === 'manual' && m.plannedQuantity === null) ||
    (m.responsibleId !== undefined && m.responsibleId !== null && (typeof m.responsibleId !== 'string' || !uuid.test(m.responsibleId))) ||
    (m.quantityMode === 'drawing' && m.unit !== ({point:'u',line:'m',area:'m²'} as Record<string,string>)[String(el.kind)]))) throw new Error('Réseau MEP invalide.');
  if (el.room != null && (typeof el.room !== 'string' || el.room.length > 120)) throw new Error('Local invalide.');
  if ((el.duct != null && (el.kind !== 'line' || typeof el.duct !== 'boolean')) ||
      (el.ductWidth != null && (el.kind !== 'line' || typeof el.ductWidth !== 'number' ||
        !Number.isFinite(el.ductWidth) || el.ductWidth < .1 || el.ductWidth > 150))) throw Error('Tracé ou largeur de gaine invalide.');
  for (const key of ['executedRanges','ductRanges'] as const) {
    const ranges=el[key];
    if (ranges == null) continue;
    const mep=key==='executedRanges';
    if (el.kind !== 'line' || mep!==record(m) || !Array.isArray(ranges) || ranges.length > (mep?100:500)) throw new Error('Portions exécutées invalides.');
    let end=0,sum=0;
    for(const range of ranges) {
      if(!Array.isArray(range) || range.length!==2 || range.some(n=>typeof n!=='number'||!Number.isFinite(n)) || range[0]<end || range[0]<0 || range[1]>1 || range[0]>=range[1]) throw new Error('Portions exécutées invalides.');
      sum+=range[1]-range[0];end=range[1];
    }
    const expected=el.status==='todo'?0:el.status==='progress'?Number(el.progressPercent??50)/100:1;
    if(Math.abs(sum-expected)>1e-8 || el.progressPercent!=null && el.status!=='progress' && Math.abs(Number(el.progressPercent)/100-expected)>1e-8) throw new Error('Le pourcentage doit correspondre aux portions exécutées.');
  }
  if (el.blockers === undefined) return;
  if (!Array.isArray(el.blockers) || el.blockers.length > 100) throw new Error('Points bloquants invalides.');
  if(el.blockers.length&&!record(m))throw new Error('Conservez le réseau MEP des points bloquants, y compris clos.');
  const ids = new Set<string>();
  for (const b of el.blockers) {
    if (!record(b) || Object.keys(b).some(k => !['id','point','description','photoRefs','companyId','responsibleId','dueDate','openedAt','status','blocksProgress','priority'].includes(k)) ||
      typeof b.id !== 'string' || !uuid.test(b.id) || ids.has(b.id) || !record(b.point) ||
      typeof b.point.x !== 'number' || !Number.isFinite(b.point.x) || b.point.x < 0 || b.point.x > 1000 ||
      typeof b.point.y !== 'number' || !Number.isFinite(b.point.y) || b.point.y < 0 || b.point.y > 100000 ||
      typeof b.description !== 'string' || !b.description.trim() || b.description.length > 4000 ||
      !Array.isArray(b.photoRefs) || b.photoRefs.length < 1 || b.photoRefs.length > 10 || new Set(b.photoRefs).size !== b.photoRefs.length || b.photoRefs.some((ref: unknown) => typeof ref !== 'string' || !/^(?:btmedia|btlocal):\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref)) ||
      typeof b.companyId !== 'string' || !b.companyId || b.companyId.length > 600 ||
      (b.responsibleId !== null && (typeof b.responsibleId !== 'string' || !uuid.test(b.responsibleId))) ||
      (b.dueDate !== null && (typeof b.dueDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b.dueDate) || !Number.isFinite(Date.parse(b.dueDate)) || new Date(b.dueDate).toISOString().slice(0,10) !== b.dueDate)) ||
      typeof b.openedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(b.openedAt) || !Number.isFinite(Date.parse(b.openedAt)) ||
      !['open','assigned','in_progress','resolved','closed'].includes(String(b.status)) || typeof b.blocksProgress !== 'boolean' ||
      !['normal','high','critical'].includes(String(b.priority)) ||
      !(record(m) && typeof m.zone === 'string' && m.zone.trim() || typeof el.room === 'string' && el.room.trim())) throw new Error('Point bloquant invalide.');
    ids.add(b.id);
  }
}
/** New classifications and new blocker markers need an actual chantier lot.
 * Reading or treating a legacy generic-company work remains supported.
 */
export function validateMepTransition(previous: ProgressDocument,next: ProgressDocument,context?: {requireBuilding?:boolean;building?:string}): void {
  const problem=mepTransitionProblem(previous,next,context);if(problem)throw new Error(problem);
  const oldById=new Map(previous.elements.map(el=>[el.id,el]));
  for(const el of next.elements) {
    const old=oldById.get(el.id);
    const newMep=el.mep!=null && old?.mep==null;
    const oldBlockers=new Set(Array.isArray(old?.blockers)?old.blockers.map((b:any)=>b?.id):[]);
    const newBlocker=Array.isArray(el.blockers)&&el.blockers.some((b:any)=>!oldBlockers.has(b?.id));
    if(!newMep&&!newBlocker)continue;
    let group:unknown;try{group=JSON.parse(String(el.lotId));}catch{throw new Error('Choisissez un véritable lot du chantier pour ce réseau MEP.');}
    if(!Array.isArray(group)||group.length!==2||typeof group[1]!=='string'||!group[1].trim())throw new Error('Choisissez un véritable lot du chantier pour ce réseau MEP.');
  }
}
export function readProgress(value: unknown): ProgressDocument {
  if (!record(value) || !Array.isArray(value.elements) || !record(value.calibrations) || !record(value.billed)) throw new Error('Données d’avancement invalides.');
  const ids = new Set<string>();
  for (const el of value.elements) {
    if (!record(el) || typeof el.id !== 'string' || !el.id || ids.has(el.id) || typeof el.docId !== 'string' ||
      !['point','line','area'].includes(String(el.kind)) || !['todo','progress','installed','checked'].includes(String(el.status)) ||
      typeof el.name !== 'string' || !el.name.trim() || el.name.length > 120 || !Number.isInteger(el.page) || Number(el.page) < 1 || Number(el.page) > 2000 ||
      typeof el.lotId !== 'string' || !Array.isArray(el.points) || el.points.length > 1000 ||
      el.points.length < (el.kind === 'point' ? 1 : el.kind === 'line' ? 2 : 3) || (el.kind === 'point' && el.points.length !== 1) ||
      el.points.some(point => !record(point) || typeof point.x !== 'number' || typeof point.y !== 'number' || !Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.x > 1000 || point.y < 0 || point.y > 100000) ||
      (el.progressPercent != null && (typeof el.progressPercent !== 'number' || !Number.isFinite(el.progressPercent) || el.progressPercent < 0 || el.progressPercent > 100)) ||
      (el.price !== undefined && (typeof el.price !== 'number' || !Number.isFinite(el.price) || el.price < 0 || el.price > 1_000_000))) throw new Error('Ouvrage d’avancement invalide.');
    validateMepElement(el);
    ids.add(el.id);
    let group: unknown;
    try { group = JSON.parse(el.lotId); } catch { throw new Error('Entreprise d’avancement invalide.'); }
    if (!Array.isArray(group) || group.length !== 2 || typeof group[0] !== 'string' || !group[0] || (group[1] !== null && typeof group[1] !== 'string')) throw new Error('Entreprise d’avancement invalide.');
  }
  if (ids.size > 10000 || Object.values(value.calibrations).some(n => typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || n > 1e9) ||
    Object.values(value.billed).some(n => typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1e9)) throw new Error('Mesures d’avancement invalides.');
  return { elements: value.elements, calibrations: value.calibrations, billed: value.billed } as ProgressDocument;
}
/** Updates carry only changed fields. Concurrent edits to distinct fields are preserved. */
export function progressDiff(previous: ProgressDocument, next: ProgressDocument): ProgressChange[] {
  const result: ProgressChange[] = [];
  const oldElements = new Map(previous.elements.map(el => [String(el.id), el]));
  const newElements = new Map(next.elements.map(el => [String(el.id), el]));
  for (const id of new Set([...oldElements.keys(), ...newElements.keys()])) {
    const before = oldElements.get(id), after = newElements.get(id);
    if (equal(before, after)) continue;
    if (!before || !after) result.push({ target: 'elements', key: id, before: before ?? null, after: after ?? null });
    else {
      const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
      const fields = [...keys].filter(key => !equal(before[key], after[key]));
      result.push({ target: 'elements', key: id,
        before: Object.fromEntries(fields.map(key => [key, before[key] ?? null])),
        after: Object.fromEntries(fields.map(key => [key, after[key] ?? null])) });
    }
  }
  for (const target of ['calibrations', 'billed'] as const) {
    for (const key of new Set([...Object.keys(previous[target]), ...Object.keys(next[target])])) {
      if (!equal(previous[target][key], next[target][key])) result.push({ target, key, before: previous[target][key] ?? null, after: next[target][key] ?? null });
    }
  }
  return result;
}
/** Used to overlay durable queued changes while offline, without applying stale server snapshots. */
export function overlayProgress(document: ProgressDocument, changes: ProgressChange[]): ProgressDocument {
  const result = JSON.parse(JSON.stringify(document)) as ProgressDocument;
  for (const change of changes) {
    if (change.target === 'elements') {
      const index = result.elements.findIndex(el => el.id === change.key);
      if (change.after === null) { if (index >= 0) result.elements.splice(index, 1); }
      else if (index < 0) { if (change.before === null && record(change.after)) result.elements.push(change.after); }
      else if (record(change.after)) result.elements[index] = { ...result.elements[index], ...change.after };
    } else if (change.after === null) delete result[change.target][change.key];
    else result[change.target][change.key] = Number(change.after);
  }
  return result;
}
export function progressRpc(operation: ProgressOperation) {
  return { p_operation_id: operation.id, p_plan_id: operation.planId, p_source_ref: operation.sourceRef, p_changes: operation.changes };
}
export function progressScope(userId: string, orgId: string, planId: string, sourceRef: string) {
  return 'bt-plan-progress-v1:' + JSON.stringify([userId, orgId, planId, sourceRef]);
}
export function progressGroups(companies: { id: string; name: string; color?: string }[], lots: { id: string; name: string; companyId?: string | null; chantierId?: string | null }[],chantierId?: string) {
  return companies.flatMap(company => {
    // Shared chantier lots are intentionally not owned by one company. The pair
    // [executing company, real lot] records the explicit assignment on the work.
    const assigned = lots.filter(lot => (!lot.companyId || lot.companyId === company.id) && (!chantierId || !lot.chantierId || lot.chantierId === chantierId));
    return (assigned.length ? assigned : [{ id: null, name: 'Ouvrages' }]).map(lot => ({
      id: JSON.stringify([company.id, lot.id]), name: lot.name, company: company.name,
      color: company.color, companyId: company.id, icon: 'building', unit: 'u', kind: 'point', price: 0,
    }));
  });
}
export function editorHtml(template: string, boot: Record<string, unknown>) {
  // JSON is data, never executable HTML. In particular names may contain </script>.
  return template.replace('/* BUILDTRACK_BOOT */', () => 'window.BT_BOOT=' + JSON.stringify(boot).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029') + ';');
}
