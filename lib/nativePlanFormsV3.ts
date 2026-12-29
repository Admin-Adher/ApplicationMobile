import type { Reserve, UserPermissions } from '../constants/types';
import type { ReserveStatusEventPayload } from './reserveOutbox';
import { sheetBody, type SheetIntent } from './nativePlanSheetsV3';

export type PlanIntent =
  | { kind: 'assigned-lift'; companyId: string; baseVersion: number; fromStatus: string; reason: string }
  | { kind: 'create'; plan: string; fields: Record<string, unknown> }
  | { kind: 'edit'; baseVersion: number; patch: Record<string, unknown> }
  | { kind: 'delete'; baseVersion: number; deletedAt: string }
  | { kind: 'status'; event: ReserveStatusEventPayload };
export type PlanDraft = { kind: 'draft'; action: string; input: unknown };
export type NativePlanCommand = (((PlanIntent | PlanDraft) & { reserve: string }) | (SheetIntent & { reserve?: never })) & {
  owner: string; org: string; site: string; operation: string;
  state: 'queued' | 'uncertain';
};

export const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const text = (value: unknown, limit = 255): value is string =>
  typeof value === 'string' && value.length <= limit && !/[\0\uD800-\uDFFF]/u.test(value);
const id = (value: unknown): value is string => text(value) && value !== '' && value.trim() === value;
const instant = (value: unknown) => text(value, 24) && value.length === 24 &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const date = (value: unknown) => text(value, 10) && instant(value + 'T00:00:00.000Z');
const version = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
const keys = (value: unknown, allowed: string[]) => !!value && typeof value === 'object' &&
  !Array.isArray(value) && Object.keys(value).every(key => allowed.includes(key));
const editable: Record<string, string> = {
  title: 'title', description: 'description', building: 'building', zone: 'zone', level: 'level',
  priority: 'priority', deadline: 'deadline', planX: 'plan_x', planY: 'plan_y',
};
const links = ['building_id', 'level_id', 'lot_id'];
const extras = ['created_at', 'kind', 'status', 'company', 'companies', 'responsable_nom', ...links];
const statuses = ['open', 'in_progress', 'waiting', 'verification', 'closed'];

export type CommentRights = Pick<UserPermissions, 'canCreate' | 'canEdit'> & Partial<Pick<UserPermissions, 'canEditOwn'>>;
type CommentActor = { id: string; role?: string } | null | undefined;
type CommentChange = { action: 'add'; content: string } | { action: 'edit'; id: string; content: string } |
  { action: 'delete'; id: string };

export function canWritePlanComment(actor: CommentActor, rights?: CommentRights) {
  return !!actor && uuid.test(actor.id) && ['admin', 'conducteur', 'chef_equipe'].includes(actor.role ?? '') &&
    rights?.canEdit === true && rights.canCreate === true;
}

const exactFields = (value: unknown, fields: string[]): value is Record<string, unknown> =>
  keys(value, fields) && Object.keys(value as object).length === fields.length &&
  Object.getPrototypeOf(value) === Object.prototype;
const validCommentText = (value: unknown) =>
  text(value, 500) && !!value.length && value === value.trim();

// An individual comment is the entire patch. Never mix a scalar edit,
// author metadata, client dates or status changes into this operation.
function validCommentPatch(patch: Record<string, unknown>, operation: string) {
  if (!exactFields(patch, ['comment'])) return false;
  const c = patch.comment as Record<string, unknown> | null;
  if (!c || !text(c.id, 128) || !c.id || /[\s\x00-\x1f\x7f-\x9f]/.test(c.id)) return false;
  if (c.action === 'delete') return exactFields(c, ['action', 'id']);
  if (!validCommentText(c.content)) return false;
  if (c.action === 'add') return exactFields(c, ['action', 'id', 'content']) && c.id === operation;
  return c.action === 'edit' && exactFields(c, ['action', 'id', 'content', 'previousContent']) &&
    text(c.previousContent, 500) && c.previousContent.length > 0;
}

export function commentPlanIntent(
  row: Reserve | undefined, actor: CommentActor, rights: CommentRights | undefined,
  operation: string, change: CommentChange,
): PlanIntent | null {
  if (!actor || !canWritePlanComment(actor, rights) || !row || !id(row.planId) || row.deletedAt ||
      !['add', 'edit', 'delete'].includes(change?.action) ||
      !version(row.version) || !Array.isArray(row.comments) || !uuid.test(operation)) return null;
  const key = change.action === 'add' ? operation : change.id;
  const matches = row.comments.filter(c => c?.id === key);
  if (change.action === 'add' ? matches.length !== 0 || row.history?.some(h => h.id === key) :
      matches.length !== 1 || matches[0].authorId !== actor.id) return null;
  if (change.action !== 'delete' && typeof change.content !== 'string') return null;
  const comment = change.action === 'add' ? { action: 'add', id: key, content: change.content.trim() } :
    change.action === 'edit' ? { action: 'edit', id: key, content: change.content.trim(), previousContent: matches[0].content } :
    { action: 'delete', id: key };
  const patch = { comment };
  return validCommentPatch(patch, operation) ? { kind: 'edit', baseVersion: row.version, patch } : null;
}

// Never infer a lift from a form diff. Only a text action is eligible, and
// the resulting comment must fit the normal comment limit, including its label.
function validLiftPatch(patch: Record<string, unknown>) {
  if (!exactFields(patch, ['lift']) ||
      !exactFields(patch.lift, ['action', 'plan', 'fromStatus', 'reason'])) return false;
  const { action, plan, fromStatus, reason } = patch.lift;
  if (!id(plan) || !printable(plan) || !text(reason, 500) || !validCommentText(reason)) return false;
  if (action === 'request') return (fromStatus === 'open' || fromStatus === 'in_progress' || fromStatus === 'waiting') &&
    ('Demande de levée — ' + reason).length <= 500;
  return action === 'reject' && fromStatus === 'verification' && ('Levée refusée — ' + reason).length <= 500;
}

export function liftPlanIntent(
  row: Reserve | undefined, actor: CommentActor, rights: CommentRights | undefined,
  operation: string, action: 'request' | 'reject', reason: string,
): PlanIntent | null {
  if (!row || row.deletedAt || row.archivedAt || !version(row.version) || !canWritePlanComment(actor, rights) ||
      !uuid.test(operation) || !Array.isArray(row.comments) || !Array.isArray(row.history) ||
      row.comments.some(c => c?.id === operation) || row.history.some(h => h?.id === operation)) return null;
  const patch = { lift: { action, plan: row.planId, fromStatus: row.status, reason } };
  return validLiftPatch(patch) ? { kind: 'edit', baseVersion: row.version, patch } : null;
}

const printable = (value: string) => Array.from(value).every(ch => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127);
function validHistory(h: any, name: string) {
  return keys(h, ['id', 'action', 'author', 'createdAt', 'oldValue', 'newValue']) &&
    id(h.id) && printable(h.id) && !/\s/.test(h.id) && id(h.action) && printable(h.action) &&
    h.author === name && id(name) && instant(h.createdAt) &&
    [h.oldValue, h.newValue].every(value => value == null || text(value, 4096));
}

const locationKeys = ['building_id', 'level_id', 'building', 'level'];
function validRelink(value: unknown) {
  if (!keys(value, ['plan', 'lot_id', ...locationKeys])) return false;
  const x = value as Record<string, unknown>;
  const key = (v: unknown) => id(v) && printable(v) && v !== '*';
  const has = (k: string) => Object.prototype.hasOwnProperty.call(x, k);
  if (!key(x.plan) || (has('lot_id') && x.lot_id !== null && !key(x.lot_id))) return false;
  return locationKeys.some(has) ? locationKeys.every(k => key(x[k])) : has('lot_id');
}

function content(fields: Record<string, unknown>, create: boolean, name: string) {
  if (!keys(fields, [...Object.values(editable), 'history', ...(create ? extras : ['relink'])]) ||
      !Object.keys(fields).some(field => field !== 'history')) return false;
  for (const [key, value] of Object.entries(fields)) {
    if (key === 'relink') {
      if (!validRelink(value) || !Array.isArray(fields.history) || 'building' in fields || 'level' in fields) return false;
      continue;
    }
    if (links.includes(key) && (!id(value) || !printable(value) || value === '*')) return false;
    if (key === 'history') {
      if (!Array.isArray(value) || value.length > 1 || (!create && value.length !== 1) ||
          !value.every(entry => validHistory(entry, name))) return false;
      continue;
    }
    if (value === null) continue;
    if (key === 'plan_x' || key === 'plan_y') {
      if (typeof value !== 'number' || value < 0 || value > 100 ||
          !/^[0-9]{1,3}(?:[.][0-9]{1,20})?$/.test(String(value))) return false;
    } else if (key === 'companies') {
      if (!Array.isArray(value) || value.length > 100 || !value.every(id)) return false;
    } else if (!text(value, key === 'description' ? 65536 : 4096)) return false;
  }
  if (fields.priority != null && !['low', 'medium', 'high', 'critical'].includes(String(fields.priority))) return false;
  return !create || (typeof fields.title === 'string' && !!fields.title.trim() &&
    (!fields.building_id || id(fields.building)) && (!fields.level_id || (!!fields.building_id && id(fields.level))) &&
    (instant(fields.created_at) || date(fields.created_at)) &&
    (fields.kind == null || ['reserve', 'observation'].includes(String(fields.kind))) &&
    fields.status === 'open' && fields.plan_x != null && fields.plan_y != null);
}

function validEvent(e: ReserveStatusEventPayload, owner: string, name: string, reserve: string) {
  if (!keys(e, ['id', 'actor_id', 'actor_name', 'reserve_id', 'from_status', 'to_status', 'occurred_at',
    'reason', 'history_entry', 'closed_at', 'closed_by'])) return false;
  const h = e.history_entry;
  return id(e.id) && e.actor_id === owner && e.actor_name === name && id(name) && e.reserve_id === reserve &&
    statuses.includes(e.from_status ?? '') && statuses.includes(e.to_status) && instant(e.occurred_at) &&
    (e.reason == null || text(e.reason, 4096)) && (e.to_status === 'closed'
      ? e.closed_by === name && (date(e.closed_at) || instant(e.closed_at)) : e.closed_at == null && e.closed_by == null) &&
    validHistory(h, name);
}

// Revalidate persisted drafts at dispatch. Never serialize local metadata,
// unrelated fields, attachments or an arbitrary path supplied by the queue.
export function planCommandBody(command: NativePlanCommand, name: string) {
  const body = validatedBody(command, name);
  if (!body) return null;
  const limit = command.kind === 'delete' || command.kind === 'assigned-lift' ? 4096 : command.kind === 'progress' ? 1_000_000 : 65536;
  let bytes = 0;
  for (const char of JSON.stringify(body)) {
    const cp = char.codePointAt(0)!;
    bytes += cp <= 127 ? 1 : cp <= 2047 ? 2 : cp <= 65535 ? 3 : 4;
    if (bytes > limit) return null;
  }
  return body;
}

function validatedBody(command: NativePlanCommand, name: string) {
  const { operation, reserve, site } = command;
  if (!id(operation) || !uuid.test(operation) || !id(site) || site === '*' ||
      site !== process.env.EXPO_PUBLIC_PLAN_WRITES_V3_SITE) return null;
  if (command.kind === 'annotate' || command.kind === 'progress') return sheetBody(command);
  if (!id(reserve)) return null;
  switch (command.kind) {
    case 'assigned-lift': {
      const { companyId, baseVersion, fromStatus, reason } = command;
      if (!exactFields(command, ['kind','operation','reserve','owner','site','org','state','companyId','baseVersion','fromStatus','reason']) ||
          !id(companyId) || !printable(companyId) || companyId === '*' || !printable(reserve) || reserve === '*' ||
          !version(baseVersion) || !Number.isSafeInteger(baseVersion + 2) ||
          !['open','waiting','in_progress'].includes(fromStatus) || !validCommentText(reason) ||
          ('Demande de levée — ' + reason).length > 500) return null;
      return { operation, reserve, baseVersion, fromStatus, reason };
    }
    case 'status': return validEvent(command.event, command.owner, name, reserve)
      ? { operation, reserve, event: command.event } : null;
    case 'create': return id(command.plan) && content(command.fields, true, name)
      ? { operation, reserve, plan: command.plan, fields: command.fields } : null;
    case 'edit': return version(command.baseVersion) && (validCommentPatch(command.patch, operation) || validLiftPatch(command.patch) ||
      content(command.patch, false, name))
      ? { operation, reserve, baseVersion: command.baseVersion, patch: command.patch } : null;
    case 'delete': return version(command.baseVersion) && instant(command.deletedAt)
      ? { operation, reserve, baseVersion: command.baseVersion, deletedAt: command.deletedAt } : null;
    default: return null;
  }
}

const empty = (value: unknown) => value == null || value === '' ||
  (Array.isArray(value) && value.length === 0) ||
  (typeof value === 'object' && Object.keys(value).length === 0);

// Inspect the original form, not a projection which has already discarded
// photos, signatures, links, history or a changed assignment.
export function createPlanIntent(r: Reserve, deadline: string | null): PlanIntent | null {
  const allowed = ['id', 'planId', 'chantierId', 'createdAt', 'kind', 'status', 'company', 'companies',
    'responsableNom', 'history', 'buildingId', 'levelId', 'lotId', ...Object.keys(editable)];
  if (!r.planId || Object.entries(r).some(([field, value]) => !allowed.includes(field) && !empty(value))) return null;
  if ([r.buildingId, r.levelId, r.lotId].some(v => v != null && (!id(v) || !printable(v) || v === '*')) ||
      (r.buildingId && !id(r.building)) || (r.levelId && (!r.buildingId || !id(r.level)))) return null;
  const companies = r.companies ?? (r.company ? [r.company] : []);
  if (r.company && r.company !== companies[0]) return null;
  return { kind: 'create', plan: r.planId, fields: {
    ...(r.buildingId == null ? {} : {building_id: r.buildingId}),
    ...(r.levelId == null ? {} : {level_id: r.levelId}),
    ...(r.lotId == null ? {} : {lot_id: r.lotId}),
    title: r.title, description: r.description, priority: r.priority, deadline, building: r.building,
    zone: r.zone, level: r.level, plan_x: r.planX, plan_y: r.planY, created_at: r.createdAt,
    kind: r.kind ?? null, status: r.status, company: companies[0] ?? '', companies,
    responsable_nom: r.responsableNom ?? null, history: r.history,
  } };
}

export function editPlanIntent(previous: Reserve | null, next: Reserve, deadline: string | null): PlanIntent | null {
  if (!previous || !previous.planId || !version(previous.version) || next.version !== previous.version) return null;
  const patch: Record<string, unknown> = {};
  const moved = previous.buildingId !== next.buildingId || previous.levelId !== next.levelId;
  const lot = previous.lotId !== next.lotId;
  if (moved || lot) {
    const relink = { plan: previous.planId,
      ...(moved ? {building_id: next.buildingId, level_id: next.levelId, building: next.building, level: next.level} : {}),
      ...(lot ? {lot_id: next.lotId ?? null} : {}) };
    if (!validRelink(relink) || previous.archivedAt || previous.deletedAt || previous.visiteId ||
        previous.linkedTaskId || previous.status === 'closed' || previous.enterpriseSignature ||
        previous.enterpriseAcknowledgedAt || Object.keys(previous.companySignatures ?? {}).length) return null;
    patch.relink = relink;
  }
  for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
    const field = key as keyof Reserve;
    if (JSON.stringify(previous[field]) === JSON.stringify(next[field])) continue;
    if ((moved && ['buildingId','levelId','building','level'].includes(key)) || (lot && field === 'lotId')) continue;
    if ((field === 'building' && previous.buildingId) || (field === 'level' && previous.levelId)) return null;
    if (field === 'history') {
      if (!Array.isArray(previous.history) || !Array.isArray(next.history) ||
          next.history.length !== previous.history.length + 1 ||
          JSON.stringify(previous.history) !== JSON.stringify(next.history.slice(0, -1)) ||
          previous.history.some(entry => entry.id === next.history[next.history.length - 1]?.id)) return null;
      patch.history = next.history.slice(-1);
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(editable, key)) return null;
    patch[editable[key]] = field === 'deadline' ? deadline : next[field] ?? null;
  }
  if (patch.relink && (!patch.history || 'building' in patch || 'level' in patch)) return null;
  if ((next.planX == null) !== (next.planY == null)) return null;
  return { kind: 'edit', baseVersion: previous.version, patch };
}
