import { Platform } from 'react-native';
import { canonicalApiBaseUrl } from './apiBase';
import { privateMediaClientHeaders } from './clientVersion';
import { nativePlanSyncV3 } from './nativePlanSyncV3';
import { legacySheet } from './nativePlanSheetsV3';
import { publishAfterDurableWrite } from './queuePublication';
import { canWritePlanComment, planCommandBody, uuid, type CommentRights, type NativePlanCommand } from './nativePlanFormsV3';
import { getSupabaseAuthenticatedSession } from './supabaseRest';
export type { NativePlanCommand } from './nativePlanFormsV3';

type Owner = NonNullable<Parameters<typeof nativePlanSyncV3>[0]> & { name?: string | null; companyId?: string | null };
type Actor = Owner | null | undefined;
type Row = {
  table: string;
  op: string;
  rpc?: { fn: string; args?: Record<string, any> };
  filter?: { column: string; value: string };
  data?: Record<string, any>;
  conflictCheck?: { entityId: string };
  planCommand?: NativePlanCommand;
};
type Entry = Row & { id: string; queueEntryId?: string; dispatchState?: string };
type Store<T> = {
  readCurrent: () => readonly T[];
  write: (next: T[]) => Promise<void>;
  publish: (next: T[]) => void;
};
type Result = 'pending' | 'published' | 'denied' | 'uncertain' | 'deferred' | 'invalid' |
  'version_conflict' | 'conflict' | 'deleted' | 'not_found' | 'invalid_payload' | 'duplicate_operation_mismatch';
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

// A reader rollout is read-only until writes are enabled for that same org.
// Neither a missing role nor mismatched flags can re-enable PostgreSQL.
export function nativePlanWriteScopeV3(actor: Pick<Owner, 'organizationId'> | null | undefined) {
  const org = actor?.organizationId;
  return (Platform.OS === 'android' || Platform.OS === 'ios') &&
    typeof org === 'string' && !!org && org !== '*' && org.trim() === org &&
    (org === process.env.EXPO_PUBLIC_PLAN_SYNC_V3_ORG || org === process.env.EXPO_PUBLIC_PLAN_WRITES_V3_ORG);
}

export function nativePlanWritesV3(actor: Actor) {
  const org = process.env.EXPO_PUBLIC_PLAN_WRITES_V3_ORG;
  return !!org && uuid.test(org) && actor?.organizationId === org && nativePlanSyncV3(actor);
}

export function canRequestAssignedLift(actor: Actor, rights?: CommentRights) {
  return Platform.OS === 'android' && process.env.EXPO_PUBLIC_PLAN_SUBCONTRACTOR_LIFTS === 'assigned-text-v1' &&
    actor?.role === 'sous_traitant' && !!actor.companyId && rights?.canEditOwn === true && nativePlanWritesV3(actor);
}

// No RPC name or SQL payload is stored. An older client can only reject this
// queue entry as incomplete. A disabled pilot must retain it for review too.
const commentEdit = (command: NativePlanCommand) =>
  command.kind === 'edit' && record(command.patch) &&
  (Object.prototype.hasOwnProperty.call(command.patch, 'comment') || Object.prototype.hasOwnProperty.call(command.patch, 'lift'));

export function validNativePlanCommand(row: Row, actor: Actor, rights?: CommentRights) {
  const command = row.planCommand;
  if (!actor || !nativePlanWritesV3(actor) || !actor.name || !command || command.state !== 'queued' ||
      row.op !== 'rpc' || row.table !== (command.kind === 'annotate' ? 'site_plans' :
        command.kind === 'progress' ? 'site_plan_progress' : 'reserves') || row.rpc || row.data || row.conflictCheck ||
      !uuid.test(actor.id) || command.owner !== actor.id || command.org !== actor.organizationId ||
      !uuid.test(command.operation)) return false;
  if (commentEdit(command) && !canWritePlanComment(actor, rights)) return false;
  if (command.kind === 'assigned-lift' && (!canRequestAssignedLift(actor, rights) || actor.companyId !== command.companyId)) return false;
  return command.kind === 'draft' || !!planCommandBody(command, actor.name);
}

const reserveRpcs = new Set([
  'create_reserve_with_photos', 'append_reserve_status_event', 'apply_reserve_patch',
  'link_reserves_to_visite', 'unlink_reserves_from_visite',
  'soft_delete_chantier', 'delete_web_visit', 'update_web_opr_items',
  'apply_web_reserve_form', 'apply_web_reserve_edit', 'apply_web_reserve_pin', 'apply_web_reserve_comment',
  'apply_web_reserve_lift', 'sign_web_reserve_lift', 'trash_web_reserve', 'apply_web_reserve_workflow',
]);
const siteKeys = ['name', 'buildings', 'company_ids', 'organization_id', 'deleted_at', 'id'];

export function referencesReserve(item: unknown) {
  return record(item) && !!(item.reserveId || item.reserve_id || item.status === 'reserve');
}

// A cache miss, a legacy snake_case relation or an ambiguous ID cannot
// establish that a destructive operation only affects a gallery item.
export function linkedOrUnknownPhoto(rows: readonly unknown[] | undefined, id: string) {
  if (!id || !Array.isArray(rows)) return true;
  const found = rows.filter(row => record(row) && row.id === id);
  return found.length !== 1 || found[0].reserveId != null || found[0].reserve_id != null ||
    found[0].deletedAt != null || found[0].deleted_at != null;
}

export function changesReserveLinks(table: unknown, change: unknown) {
  return record(change) && ((table === 'visites' && change.target === 'reserve_ids') ||
    (table === 'oprs' && change.target === 'items' &&
      (referencesReserve(change.before) || referencesReserve(change.after) || !change.key)));
}

// Inspect the RPC target as well as the queue label. Historical operations
// can change links indirectly, and a whole-list update can remove a link.
export function legacyReserveMutation(row: Row, linkedPhoto?: (id: string) => boolean) {
  if (row.planCommand) return false;
  const { table, op, data, rpc } = row;
  const args = rpc?.args;
  if (table === 'reserves' || !!row.conflictCheck || args?.p_table === 'reserves' || legacySheet(row) ||
      reserveRpcs.has(rpc?.fn ?? '') || (rpc?.fn === 'apply_web_terrain_action' && args?.p_action === 'reserve_archive')) return true;
  if (op === 'delete' && ['chantiers','visites','oprs','lots','companies'].includes(table)) return true;
  if (table === 'companies' && (op === 'update' || op === 'upsert') &&
      ['name','organization_id','deleted_at','id'].some(key => Object.prototype.hasOwnProperty.call(data ?? {},key))) return true;
  if (table === 'chantiers' && (op === 'update' || op === 'upsert') &&
      siteKeys.some(key => Object.prototype.hasOwnProperty.call(data ?? {}, key))) return true;
  if (table === 'photos' && (data?.reserve_id ||
      ((op === 'update' || op === 'upsert') && Object.prototype.hasOwnProperty.call(data ?? {}, 'reserve_id')))) return true;
  const photo = rpc?.fn === 'soft_delete_photo' ? args?.p_photo_id
    : table === 'photos' && row.filter?.column === 'id' ? row.filter.value : undefined;
  if (rpc?.fn === 'soft_delete_photo' || (op === 'delete' && table === 'photos'))
    return typeof photo !== 'string' || !photo || linkedPhoto?.(photo) !== false;
  if (typeof photo === 'string' && linkedPhoto?.(photo)) return true;
  if (table === 'visites' && record(data) && 'reserve_ids' in data &&
      (op !== 'insert' || !Array.isArray(data.reserve_ids) || data.reserve_ids.length > 0)) return true;
  if (table === 'oprs' && Array.isArray(data?.items) &&
      (op !== 'insert' || data.items.some(referencesReserve))) return true;
  return rpc?.fn === 'apply_terrain_patch' && Array.isArray(args?.p_changes) &&
    args.p_changes.some((change: unknown) => changesReserveLinks(args.p_table, change));
}

export function blockedNativePlanMutation(row: Row, current: Actor, original: Actor, linkedPhoto?: (id: string) => boolean) {
  // An old queue may predate the current account's organization assignment.
  const args = row.rpc?.args;
  const scoped = nativePlanWriteScopeV3(current) || nativePlanWriteScopeV3(original) ||
    [row.data?.organization_id, args?.p_organization_id, args?.p_reserve?.organization_id,
      args?.p_new_plan?.organization_id].some(organizationId => nativePlanWriteScopeV3({ organizationId }));
  return scoped && legacyReserveMutation(row, linkedPhoto);
}

export function planCommandPending(queue: readonly Row[] = [], reserve: string, includeLegacy = false) {
  // A local draft cannot have reached the server. A corrected form may be
  // submitted through the pilot, while rollback still cannot route it to SQL.
  return queue.some(row => (row.planCommand?.reserve === reserve && (!includeLegacy || row.planCommand.kind !== 'draft')) ||
    (includeLegacy && legacyReserveMutation(row) &&
    ([row.filter?.value, row.data?.id, row.data?.reserve_id, row.conflictCheck?.entityId, row.rpc?.args?.p_event?.reserve_id,
      row.rpc?.args?.p_reserve_id, row.rpc?.args?.p_reserve?.id, row.rpc?.args?.p_id].includes(reserve) ||
      (Array.isArray(row.rpc?.args?.p_reserve_ids) && row.rpc.args.p_reserve_ids.includes(reserve)))));
}

// The queue's general dispatch barrier marks a whole pass at once. This
// additional per-operation claim is written only when this POST is ready.
// A crash anywhere after the claim leaves a non-replayable command.
export async function sendNativePlanCommand<T extends Entry>(
  row: T, actor: Actor, signal: AbortSignal, current: () => boolean, store: Store<T>,
  currentRights?: () => CommentRights | undefined,
): Promise<Result> {
  const command = row.planCommand;
  if (!command || command.state !== 'queued') return 'uncertain';
  if (!actor) return 'deferred';
  if (commentEdit(command) && !canWritePlanComment(actor, currentRights?.())) return 'denied';
  if (!row.queueEntryId || row.dispatchState !== 'started' || row.id !== command.operation ||
      !validNativePlanCommand(row, actor, currentRights?.())) return 'invalid';
  const payload = planCommandBody(command, actor.name ?? '');
  if (!payload) return 'invalid';
  const { reserve, operation, kind } = command;
  const body = JSON.stringify(payload);
  const origin = canonicalApiBaseUrl();
  if (!/^https:\/\/[a-z\d.-]+(?::\d+)?$/i.test(origin)) return 'invalid';
  const comment = commentEdit(command);
  const active = () => !signal.aborted && current() && nativePlanWritesV3(actor) &&
    (command.kind !== 'assigned-lift' || (canRequestAssignedLift(actor, currentRights?.()) && actor.companyId === command.companyId)) &&
    (!comment || canWritePlanComment(actor, currentRights?.()));
  if (!active()) return 'deferred';
  const session = await getSupabaseAuthenticatedSession().catch(() => null);
  if (!active() || !session?.accessToken) return 'deferred';
  if (session.userId !== command.owner) return 'denied';
  const headers = { ...privateMediaClientHeaders(), 'Content-Type': 'application/json',
    Accept: 'application/json', Authorization: 'Bearer ' + session.accessToken };
  try {
    await publishAfterDurableWrite<T>({
      ...store,
      assertCurrent: () => { if (!active()) throw Error('Session interrompue.'); },
      compute: queue => {
        if (!queue.includes(row) || queue.filter(item => item.id === operation ||
            item.queueEntryId === row.queueEntryId || (reserve && item.planCommand?.kind !== 'draft' && item.planCommand?.reserve === reserve)).length !== 1) {
          throw Error('Commande remplacée ou dupliquée.');
        }
        return queue.map(entry => entry === row
          ? { ...entry, planCommand: { ...command, state: 'uncertain' as const } } : entry);
      },
    });
  } catch {
    return 'uncertain';
  }
  if (!active()) return 'uncertain';
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timer = setTimeout(cancel, 60_000);
  signal.addEventListener('abort', cancel);
  try {
    const response = await fetch(origin + '/api/plan-command/' + kind, {
      method: 'POST', credentials: 'omit', redirect: 'error', body, headers, signal: controller.signal,
    });
    if (!active() || response.redirected || controller.signal.aborted) return 'uncertain';
    if (response.status === 401 || response.status === 403) return 'denied';
    if (response.status !== 200 || response.headers.get('content-type')?.split(';')[0]
        .trim().toLowerCase() !== 'application/json') return 'uncertain';
    const ack: unknown = await response.json();
    if (!active() || controller.signal.aborted || !record(ack) || ack.error || ack.fallback ||
        !record(ack.result) || ack.result.reserve_id !== reserve ||
        (ack.refresh !== 'pending' && ack.refresh !== 'published')) return 'uncertain';
    if (kind === 'annotate' || kind === 'progress') {
      if (ack.result.status === 'forbidden') return 'denied';
      if (ack.result.status !== 'ok' || Object.keys(ack.result).length !== (kind === 'progress' ? 2 : 1) ||
          (kind === 'progress' && typeof ack.result.replayed !== 'boolean')) return 'uncertain';
      return ack.refresh;
    }
    // Only the normalized reserve receipt proves a rejection. A truncated or
    // malformed response must keep the original non-replayable claim.
    if (ack.result.status !== 'ok') {
      const { status, version, current_version } = ack.result;
      const positive = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
      if (Object.keys(ack).length !== 2 ||
          Object.keys(ack.result).some(key => !['status', 'reserve_id', 'version', 'current_version'].includes(key)) ||
          (version !== undefined && !positive(version)) ||
          (current_version !== undefined && (status !== 'version_conflict' || !positive(current_version)))) return 'uncertain';
      if (status === 'forbidden') return 'denied';
      if (status === 'version_conflict' || status === 'conflict' || status === 'deleted' || status === 'not_found' ||
          status === 'invalid_payload' || status === 'duplicate_operation_mismatch') return status;
      return 'uncertain';
    }
    const version = ack.result.version;
    if (ack.result.status !== 'ok' || typeof version !== 'number' ||
        !Number.isSafeInteger(version) || version < 1) return 'uncertain';
    if (command.kind === 'assigned-lift' && (version !== command.baseVersion + 2 ||
        Object.keys(ack).length !== 2 || Object.keys(ack.result).length !== 3)) return 'uncertain';
    const number = ack.result.plan_number;
    if (kind === 'create' && (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1)) return 'uncertain';
    return ack.refresh;
  } catch {
    return 'uncertain';
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}
