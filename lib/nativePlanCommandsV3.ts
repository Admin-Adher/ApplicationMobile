import { canonicalApiBaseUrl } from './apiBase';
import { privateMediaClientHeaders } from './clientVersion';
import { nativePlanSyncV3 } from './nativePlanSyncV3';
import { publishAfterDurableWrite } from './queuePublication';
import { planCommandBody, uuid, type NativePlanCommand } from './nativePlanFormsV3';
import { getSupabaseAuthenticatedSession } from './supabaseRest';
export type { NativePlanCommand } from './nativePlanFormsV3';

type Owner = NonNullable<Parameters<typeof nativePlanSyncV3>[0]> & { name?: string | null };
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
type Result = 'pending' | 'published' | 'denied' | 'uncertain' | 'deferred' | 'invalid';
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export function nativePlanWritesV3(actor: Actor) {
  const org = process.env.EXPO_PUBLIC_PLAN_WRITES_V3_ORG;
  return !!org && uuid.test(org) && actor?.organizationId === org && nativePlanSyncV3(actor);
}

// No RPC name or SQL payload is stored. An older client can only reject this
// queue entry as incomplete. A disabled pilot must retain it for review too.
export function validNativePlanCommand(row: Row, actor: Actor) {
  const command = row.planCommand;
  if (!actor || !nativePlanWritesV3(actor) || !actor.name || !command || command.state !== 'queued' ||
      row.op !== 'rpc' || row.table !== (command.kind === 'annotate' ? 'site_plans' :
        command.kind === 'progress' ? 'site_plan_progress' : 'reserves') || row.rpc || row.data || row.conflictCheck ||
      !uuid.test(actor.id) || command.owner !== actor.id || command.org !== actor.organizationId ||
      !uuid.test(command.operation)) return false;
  return command.kind === 'draft' || !!planCommandBody(command, actor.name);
}

export function legacyReserveMutation(row: Row) {
  return !row.planCommand && (['reserves', 'site_plans', 'site_plan_progress'].includes(row.table) || !!row.conflictCheck ||
    (row.table === 'chantiers' && row.op === 'delete') ||
    row.rpc?.args?.p_table === 'reserves' || ['create_reserve_with_photos', 'append_reserve_status_event',
      'apply_reserve_patch', 'link_reserves_to_visite', 'unlink_reserves_from_visite', 'apply_plan_progress', 'replace_site_plan_file_safely',
      'create_site_plan_revision_with_reserve_migration'].includes(row.rpc?.fn ?? ''));
}

export function planCommandPending(queue: readonly Row[] = [], reserve: string, includeLegacy = false) {
  // A local draft cannot have reached the server. A corrected form may be
  // submitted through the pilot, while rollback still cannot route it to SQL.
  return queue.some(row => (row.planCommand?.reserve === reserve && (!includeLegacy || row.planCommand.kind !== 'draft')) ||
    (includeLegacy && legacyReserveMutation(row) &&
    [row.filter?.value, row.data?.id, row.conflictCheck?.entityId, row.rpc?.args?.p_event?.reserve_id,
      row.rpc?.args?.p_reserve_id, row.rpc?.args?.p_reserve?.id, row.rpc?.args?.p_id].includes(reserve)));
}

// The queue's general dispatch barrier marks a whole pass at once. This
// additional per-operation claim is written only when this POST is ready.
// A crash anywhere after the claim leaves a non-replayable command.
export async function sendNativePlanCommand<T extends Entry>(
  row: T, actor: Actor, signal: AbortSignal, current: () => boolean, store: Store<T>,
): Promise<Result> {
  const command = row.planCommand;
  if (!command || command.state !== 'queued') return 'uncertain';
  if (!actor) return 'deferred';
  if (!row.queueEntryId || row.dispatchState !== 'started' || row.id !== command.operation ||
      !validNativePlanCommand(row, actor)) return 'invalid';
  const payload = planCommandBody(command, actor.name ?? '');
  if (!payload) return 'invalid';
  const { reserve, operation, kind } = command;
  const body = JSON.stringify(payload);
  const origin = canonicalApiBaseUrl();
  if (!/^https:\/\/[a-z\d.-]+(?::\d+)?$/i.test(origin)) return 'invalid';
  const active = () => !signal.aborted && current() && nativePlanWritesV3(actor);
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
    if (ack.result.status === 'forbidden') return 'denied';
    if (kind === 'annotate' || kind === 'progress') {
      if (ack.result.status !== 'ok' || Object.keys(ack.result).length !== (kind === 'progress' ? 2 : 1) ||
          (kind === 'progress' && typeof ack.result.replayed !== 'boolean')) return 'uncertain';
      return ack.refresh;
    }
    const version = ack.result.version;
    if (ack.result.status !== 'ok' || typeof version !== 'number' ||
        !Number.isSafeInteger(version) || version < 1) return 'uncertain';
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
