import type { PlanDrawing, SitePlan } from '../constants/types';
import { canonicalApiBaseUrl } from './apiBase';
import { privateMediaClientHeaders } from './clientVersion';
import { nativePlanSyncV3 } from './nativePlanSyncV3';
import type { NativePlanCommand } from './nativePlanFormsV3';
import { sanitizePlanDrawings } from './plan-annotations/model';
import { readProgress, type ProgressChange, type ProgressOperation } from './plan-progress/core';
import { getSupabaseAuthenticatedSession } from './supabaseRest';

type Owner = NonNullable<Parameters<typeof nativePlanSyncV3>[0]>;
export type SheetIntent =
  | { kind: 'annotate'; plan: string; sourceRef: string; added: PlanDrawing[]; removed: string[] }
  | { kind: 'progress'; plan: string; sourceRef: string; changes: ProgressChange[] };
type Scope = { owner: string; org: string; site: string; operation: string };
type Sheet = Scope & SheetIntent;
type QueueRow = {
  terminal?: boolean;
  planCommand?: { kind: string; plan?: string; sourceRef?: string; owner: string; org: string; site: string };
  rpc?: { fn?: string; args?: Record<string, unknown> };
  table?: string;
  filter?: { value: string };
  data?: { id?: string };
};
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
const exact = (v: unknown, fields: string[]) => record(v) && Object.keys(v).length === fields.length &&
  fields.every(key => Object.prototype.hasOwnProperty.call(v, key));
const id = (v: unknown, n = 255): v is string => typeof v === 'string' && v.length > 0 && v.length <= n &&
  v.trim() === v && Array.from(v).every(ch => ch.charCodeAt(0) > 31 && ch.charCodeAt(0) !== 127);
const source = (v: unknown): v is string => id(v, 4096) && !/[?#]/.test(v) &&
  !/^(?:file|content|http|blob|data|ph|assets-library|btlocal|javascript):/i.test(v) &&
  (!v.includes(':') || /^https:\/\//.test(v) || (v.startsWith('btmedia://') && uuid.test(v.slice(10))));
const invalid = () => Error('Données d’avancement incompatibles. Rouvrez ce plan en ligne.');
const incompatible = () => Error('Cette modification contient des données non prises en charge. Conservez votre saisie.');
const safe = (value: unknown, depth = 0): boolean => {
  if (depth > 32) return false;
  if (Array.isArray(value)) return value.every(item => safe(item, depth + 1));
  if (record(value)) return Object.entries(value).every(([key, item]) =>
    !['__proto__', 'constructor', 'prototype', 'price', 'billed', 'amount', 'cost'].includes(key) &&
    (!/photo|attachment|media|^(?:uri|url|blockers)$/i.test(key) || (Array.isArray(item) && !item.length)) &&
    safe(item, depth + 1));
  if (typeof value === 'string') return !/(?:btmedia:|btlocal:|https?:|data:|file:|content:|blob:|^(?:\/?photos|\/?documents)\/)/i.test(value.trim());
  return value == null || typeof value === 'boolean' || Number.isFinite(value);
};

export function pendingSheet(row: QueueRow, plan: string, kind?: SheetIntent['kind']) {
  const cmd = row.planCommand;
  return !!cmd && (cmd.kind === 'annotate' || cmd.kind === 'progress') && cmd.plan === plan && (!kind || kind === cmd.kind);
}
const sheetRpcs = new Set([
  'apply_plan_progress', 'replace_site_plan_file_safely', 'create_site_plan_revision_with_reserve_migration',
  'soft_delete_site_plan', 'create_web_plan_revision', 'remove_web_plan_file', 'replace_web_plan_file',
  'apply_web_plan_annotations',
]);
const sheetTable = (table: unknown) => table === 'site_plans' || table === 'site_plan_progress';

export function legacySheet(row: QueueRow, plan?: string) {
  if (row.planCommand) return false;
  const args = row.rpc?.args;
  if (!sheetTable(row.table) && !sheetTable(args?.p_table) && !sheetRpcs.has(row.rpc?.fn ?? '')) return false;
  return plan === undefined || [row.filter?.value, row.data?.id, args?.p_id, args?.p_plan_id, args?.p_parent_plan_id,
      record(args?.p_new_plan) ? args.p_new_plan.id : undefined].includes(plan);
}

function normalized(drawings: PlanDrawing[]) {
  if (!Array.isArray(drawings) || !safe(drawings)) throw incompatible();
  const cleaned = sanitizePlanDrawings(drawings);
  if (cleaned.length !== drawings.length || cleaned.some(drawing => !id(drawing.id, 128))) throw incompatible();
  return cleaned;
}

// A changed drawing is a removal followed by an addition with the same ID.
// Compare the whole incoming plan first. Never split a file/metadata edit.
export function annotationIntent(previous: SitePlan | undefined, next: SitePlan): SheetIntent | null {
  if (!previous || !source(previous.uri) || next.deletedAt || next.fileDeletedAt || next.replacedByPlanId ||
      next.isLatestRevision === false || !['image','pdf'].includes(next.fileType ?? '') ||
      [...Object.keys(previous), ...Object.keys(next)].some(key => key !== 'annotations' &&
        JSON.stringify(previous[key as keyof SitePlan]) !== JSON.stringify(next[key as keyof SitePlan]))) throw incompatible();
  const before = normalized(previous.annotations ?? []);
  const after = normalized(next.annotations ?? []);
  const prior = new Map(before.map(item => [item.id, JSON.stringify(item)]));
  const later = new Map(after.map(item => [item.id, JSON.stringify(item)]));
  const added = after.filter(item => prior.get(item.id) !== later.get(item.id));
  const removed = before.filter(item => prior.get(item.id) !== later.get(item.id)).map(item => item.id);
  if (!added.length && !removed.length) return null;
  return { kind: 'annotate', plan: next.id, sourceRef: previous.uri, added, removed };
}

const checkChange = (change: ProgressChange, plan: string) => {
  if (!exact(change, ['target','key','before','after']) || !id(change.key, 600) ||
      change.before === undefined || change.after === undefined || !safe(change)) return false;
  if (change.target === 'calibrations') return change.key.startsWith(plan + ':') && change.key.length > plan.length + 1 &&
    [change.before, change.after].every(n => n === null || (typeof n === 'number' && n > 0 && n <= 1e9));
  if (change.target !== 'elements' || !record(change.after) || !Object.keys(change.after).length) return false;
  // Deleting an entire element would require comparing an unredacted price.
  if (change.before === null) return change.after.id === change.key && change.after.docId === plan;
  return record(change.before) && !['id','docId','blockers'].some(key => key in (change.after as object));
};

export function progressIntent(operation: ProgressOperation): SheetIntent {
  const { planId: plan, sourceRef, changes } = operation;
  const clean = changes.map(change => {
    // The embedded editor represents a missing, redacted price as zero on
    // newly drawn elements. It must not be sent as a financial instruction.
    if (change.target === 'elements' && change.before === null && record(change.after) && change.after.price === 0) {
      const after = { ...change.after };
      delete after.price;
      return { ...change, after };
    }
    return change;
  });
  if (!clean.every(change => checkChange(change, plan))) throw incompatible();
  return { kind: 'progress', plan, sourceRef, changes: clean };
}

export function sheetBody(command: Sheet) {
  const { plan, operation, sourceRef } = command;
  if (!id(plan) || !source(sourceRef)) return null;
  if (command.kind === 'annotate') {
    const { added, removed } = command;
    if (!Array.isArray(added) || !Array.isArray(removed) || added.length > 2000 || removed.length > 20000 ||
        !removed.every(value => id(value, 128)) || !(added.length + removed.length) ||
        new Set(removed).size !== removed.length) return null;
    try { return { operation, plan, added: normalized(added), removed }; } catch { return null; }
  }
  const { changes } = command;
  if (!Array.isArray(changes) || !changes.length || changes.length > 500 ||
      !changes.every(change => checkChange(change, plan))) return null;
  return { operation, plan, sourceRef, changes };
}

// Read only the pinned PDF. Never use a financial cache or another API when
// the account, sheet or source has changed, even while the response is read.
export async function readNativeSheetProgress(
  actor: Owner, site: string, plan: string, sourceRef: string, current: () => boolean, signal: AbortSignal,
) {
  const origin = canonicalApiBaseUrl();
  const org = actor.organizationId;
  const pinned = () => current() && !signal.aborted && nativePlanSyncV3(actor) && !!org &&
    uuid.test(org) && org === process.env.EXPO_PUBLIC_PLAN_WRITES_V3_ORG &&
    id(site) && site !== '*' && site === process.env.EXPO_PUBLIC_PLAN_WRITES_V3_SITE;
  if (!pinned() || !id(plan) || !source(sourceRef) || !/^https:\/\/[a-z\d.-]+(?::\d+)?$/i.test(origin)) throw invalid();
  const session = await getSupabaseAuthenticatedSession();
  if (!pinned() || !session?.accessToken || session.userId !== actor.id) throw invalid();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener('abort',cancel);
  const timer = setTimeout(cancel,60_000);
  try {
    const response = await fetch(origin + '/api/plan-command/read-progress', {
      method:'POST', credentials:'omit', redirect:'error', signal:controller.signal,
      headers: { ...privateMediaClientHeaders(), 'Content-Type':'application/json',
        Authorization:'Bearer ' + session.accessToken, Accept:'application/json' },
      body: JSON.stringify({ plan, sourceRef }),
    });
    if (!pinned() || controller.signal.aborted || response.redirected || response.status !== 200 ||
        response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw invalid();
    const value = await response.json();
    if (!pinned() || controller.signal.aborted || !exact(value, ['actor','org','site','plan','sourceRef','document']) ||
        value.actor !== actor.id || value.org !== org || value.site !== site || value.plan !== plan ||
        value.sourceRef !== sourceRef || !exact(value.document,['elements','calibrations','billed']) ||
        !exact(value.document.billed,[]) || !safe(value.document.elements) || !safe(value.document.calibrations)) throw invalid();
    const document = readProgress(value.document);
    if (document.elements.some(item => item.docId !== plan) ||
        Object.keys(document.calibrations).some(key => !key.startsWith(plan + ':'))) throw invalid();
    return document;
  } catch {
    throw invalid();
  } finally {
    signal.removeEventListener('abort',cancel);
    clearTimeout(timer);
  }
}

// Keep the authoritative list unmodified. Pending drawings are visible only
// to their owner and on the exact document from which the delta was created.
export function previewAnnotations(
  plan: SitePlan, owner: Owner, queue: readonly {
    terminal?: boolean; planCommand?: NativePlanCommand;
  }[],
) {
  let annotations = plan.annotations;
  for (const row of queue) {
    const command = row.planCommand;
    if (row.terminal || command?.kind !== 'annotate' || command.plan !== plan.id ||
        command.owner !== owner.id || command.org !== owner.organizationId || command.site !== plan.chantierId ||
        command.sourceRef !== plan.uri || !command.added || !command.removed) continue;
    const body = sheetBody(command);
    if (!body || !('added' in body) || !body.added || !body.removed) continue;
    const removed = new Set(body.removed);
    annotations = (annotations ?? []).filter(item => !removed.has(item.id));
    const known = new Set(annotations.map(item => item.id));
    annotations.push(...body.added.filter(item => !known.has(item.id)));
  }
  return annotations === plan.annotations ? plan : { ...plan, annotations };
}
