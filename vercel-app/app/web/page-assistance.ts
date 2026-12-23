import type { Draft } from '../../../lib/copilot/contracts';
import type { ReserveDraft, WebPhotoDraft } from '../../lib/reserve-edit-draft';
import { civilDay } from '../../lib/copilot-input';
import { draftAssignment } from './copilot/model';

type Place = { id: string; name: string };
type Scope = {
  projectId: string;
  companies: { id: string; name?: string }[];
  lots: { id: string; chantier_id?: string; chantierId?: string }[];
  assigned?: string[];
  buildings: (Place & { levels?: Place[] })[];
  restricted?: boolean;
};

export function currentFields(form: ReserveDraft): Partial<Draft> {
  const { title, description, building, level, zone, priority, lotId, deadline, companies } = form;
  return { title, description, building, level, zone, priority: priority as Draft['priority'],
    lotId, deadline, company: companies.join(', ') };
}

// The sign is significant for floor names such as R+1 and R-1.
const placeKey = (name: string) => String(name || '').normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g,' ');

function unique<T extends Place>(names: T[], name: string) {
  const matches = names.filter(item => placeKey(item.name) === placeKey(name));
  return matches.length === 1 ? matches[0] : undefined;
}

// A suggestion belongs to the open form. Never reset its visit, pins, status,
// unselected fields or original media. Invalid references require manual review.
export function applySuggestion(form: ReserveDraft, proposal: Draft, selected: (keyof Draft)[],
  scope: Scope, photo?: WebPhotoDraft) {
  const next = { ...form };
  const skipped: (keyof Draft | 'photo')[] = [];
  if (form.chantierId && form.chantierId !== scope.projectId) {
    skipped.push(...selected);
    if (photo) skipped.push('photo');
    return { next: form, skipped };
  }
  const fields = new Set(selected);
  for (const field of ['title', 'description', 'zone'] as const) {
    if (fields.has(field) && proposal[field]?.trim()) next[field] = proposal[field]!.trim();
  }
  if (fields.has('priority') && ['low', 'medium', 'high', 'critical'].includes(proposal.priority)) {
    next.priority = proposal.priority;
  }
  if (fields.has('deadline') && proposal.deadline) {
    if (civilDay(proposal.deadline) === proposal.deadline) next.deadline = proposal.deadline;
    else skipped.push('deadline');
  }
  const assignment = draftAssignment(proposal, scope.projectId, scope.companies, scope.lots, scope.assigned);
  if (fields.has('company') && proposal.company) {
    if (assignment.companies.length) next.companies = assignment.companies;
    else skipped.push('company');
  }
  if (fields.has('lotId') && proposal.lotId) {
    if (assignment.lotId) next.lotId = assignment.lotId;
    else skipped.push('lotId');
  }

  const requestedBuilding = fields.has('building') && proposal.building?.trim();
  const requestedLevel = fields.has('level') && proposal.level?.trim();
  const building = requestedBuilding || form.building;
  const level = requestedLevel || form.level;
  const buildingChanged = requestedBuilding && placeKey(building) !== placeKey(form.building);
  const levelChanged = requestedLevel && placeKey(level) !== placeKey(form.level);
  const candidate = buildingChanged ? unique(scope.buildings, building)
    : scope.buildings.find(item => item.id === form.buildingId) ?? unique(scope.buildings, building);
  const levels = candidate?.levels ?? [];
  const floor = unique(levels, level);
  // Treat building + level as a pair so a failed match cannot silently move a pin
  // or associate a previously entered floor ID with a different building.
  if ((scope.restricted && !candidate && (requestedBuilding || requestedLevel))
    || (buildingChanged && (form.planId || (form.level && !requestedLevel) || (scope.buildings.length && !candidate)))
    || (levelChanged && form.planId)
    || (requestedLevel && ((levels.length && !floor) || (scope.buildings.length && !candidate)))) {
    if (requestedBuilding) skipped.push('building');
    if (requestedLevel) skipped.push('level');
  } else {
    if (requestedBuilding) {
      next.building = candidate?.name ?? building;
      next.buildingId = candidate?.id ?? '';
    }
    if (requestedLevel) {
      next.level = floor?.name ?? level;
      next.levelId = floor?.id ?? '';
    }
  }

  if (photo && !form.photos.some(p => (p.file && p.file === photo.file) || p.uri === photo.uri)) {
    if (form.photos.length < 6) next.photos = [...form.photos, photo];
    else skipped.push('photo');
  }
  return { next, skipped };
}

export function addConfirmedMarker(form: ReserveDraft, point: { x: number; y: number },
  source: File | string | undefined, id: string): ReserveDraft {
  if (!source || ![point.x, point.y].every(n => Number.isFinite(n) && n >= 0 && n <= 100)) return form;
  const index = form.photos.findIndex(p => typeof source === 'string' ? p.uri === source : p.file === source);
  if (index < 0) return form;
  const photo = form.photos[index];
  const annotations = photo.annotations ?? [];
  const updated: WebPhotoDraft = {
    ...photo, annotations: [...annotations, {
      id, x: point.x, y: point.y, tool: 'dot', coordSpace: 'image', color: '#f68d21',
      label: String(annotations.filter(item => item.tool !== 'pen').length + 1),
    }],
  };
  return { ...form, photos: form.photos.map((p, i) => i === index ? updated : p) };
}
