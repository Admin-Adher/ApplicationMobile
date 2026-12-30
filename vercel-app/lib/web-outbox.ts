export type PlanWriteKind = 'reserve_status' | 'reserve_edit' | 'reserve_assigned_lift' | 'create_reserve' | 'reserve_delete' | 'plan_annotation' | 'plan_progress';

export type WebQueuedOperation = {
  key: string;
  owner: string;
  kind: PlanWriteKind | 'send_message' | 'reserve_edit_full' | 'field_write' | 'visit_reserves' | 'reserve_lift' | 'reserve_comment' | 'terrain_action' | 'plan_revision' | 'reserve_pin' | 'inventory_product_edit' | 'reserve_workflow' | 'create_chantier' | 'message_reaction';
  payload: Record<string, unknown>;
  createdAt: number;
  files?: unknown;
  prepared?: unknown;
  error?: string;
  failure?: 'version_conflict';
  planStatus?: 'queued' | 'uncertain' | 'denied';
};

export class ReserveEditConflict extends Error {}

// A revision may move every pin. Deleting a visit can unlink reserves
// and changing OPR items can also update them. Such batches cannot be
// reconciled from a single reserveId or safely split client-side.
export function legacyPlanBatch(kind: WebQueuedOperation['kind'], payload: Record<string, unknown>) {
  if (kind === 'plan_revision') return true;
  if (kind !== 'field_write') return false;
  const { table, writes } = payload;
  if (table === 'site_plans' || table === 'reserves' || table === 'site_plan_progress') return true;
  if (table === 'lots') return !Array.isArray(writes) || writes.some(write => !write || write.action === 'delete');
  if (table !== 'visites' && table !== 'chantiers' && table !== 'oprs' && table !== 'companies' &&
      table !== 'photos') return false;
  return !Array.isArray(writes) || writes.some(write => {
    if (!write || typeof write !== 'object') return true;
    if (table === 'oprs') {
      // The old delete contains no snapshot of the reserve links in items.
      if (write.action === 'delete') return true;
      if (!Array.isArray(write.fields?.items)) return false;
      return write.action !== 'insert' || write.fields.items.some((item: Record<string,unknown> | null) =>
        item?.reserveId || item?.reserve_id || item?.status === 'reserve');
    }
    if (table === 'photos') return write.action === 'delete' || !!write.before?.reserve_id || !!write.fields?.reserve_id ||
      (write.action === 'update' && Object.hasOwn(write.fields ?? {},'reserve_id'));
    if (table === 'chantiers' || table === 'companies') {
      if (write.action === 'delete') return true;
      const keys = table === 'chantiers'
        ? ['name','company_ids','buildings','organization_id','deleted_at','id']
        : ['name','organization_id','deleted_at','id'];
      return write.action === 'update' && keys.some(key => Object.hasOwn(write.fields ?? {},key));
    }
    return write.action === 'delete' || (Object.hasOwn(write.fields ?? {},'reserve_ids') &&
      (write.action !== 'insert' || !Array.isArray(write.fields.reserve_ids) || write.fields.reserve_ids.length > 0));
  });
}

export function isReserveEditConflict(operation: WebQueuedOperation) {
  return (operation.kind === 'reserve_edit' || operation.kind === 'reserve_edit_full') &&
    (operation.failure === 'version_conflict' ||
      /^La réserve a (changé depuis cette modification|été modifiée entre-temps)\./.test(operation.error ?? ''));
}

export function canDiscardReserveChange(operation: WebQueuedOperation) {
  if (operation.planStatus) return !sheet(operation.kind) && operation.planStatus === 'denied';
  return isReserveEditConflict(operation) || (Boolean(operation.error) &&
    (operation.kind === 'reserve_edit' || operation.kind === 'reserve_edit_full' || operation.kind === 'reserve_status' || operation.kind === 'reserve_lift'));
}

const DB_NAME = 'buildtrack-web-outbox-v1';
const STORE = 'operations';
const listeners = new Set<() => void>();

export function canDiscardFieldOperation(operation: WebQueuedOperation) {
  if (operation.planStatus) return sheet(operation.kind) && operation.planStatus === 'denied';
  return Boolean(operation.error) && (
    operation.kind === 'message_reaction' || operation.kind === 'field_write' || operation.kind === 'visit_reserves' || operation.kind === 'plan_progress' ||
    operation.kind === 'reserve_comment' || operation.kind === 'plan_annotation' ||
    operation.kind === 'terrain_action' || operation.kind === 'plan_revision' ||
    operation.kind === 'reserve_pin' || operation.kind === 'inventory_product_edit' || operation.kind === 'reserve_workflow' || operation.kind === 'create_chantier'
  );
}

function openQueue(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: 'key' });
      store.createIndex('owner', 'owner');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('File locale indisponible.'));
    request.onblocked = () => reject(new Error('Fermez les anciens onglets BuildTrack pour ouvrir la file locale.'));
  });
}

async function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>, durable = false): Promise<T> {
  const db = await openQueue();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = durable ? db.transaction(STORE, mode, { durability: 'strict' }) : db.transaction(STORE, mode);
      const result = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(result.result);
      tx.onabort = () => reject(tx.error ?? result.error ?? new Error('Écriture locale interrompue.'));
      tx.onerror = () => reject(tx.error ?? result.error ?? new Error('File locale indisponible.'));
    });
  } finally {
    db.close();
  }
}

export async function listWebOperations(owner: string): Promise<WebQueuedOperation[]> {
  const rows = await transaction<WebQueuedOperation[]>('readonly', store => store.index('owner').getAll(owner));
  return rows.sort((left, right) => left.createdAt - right.createdAt);
}

// Keep D1 commands out of the legacy owner index, including on rollback
// to an older tab. Exactly one unreconciled command is allowed per reserve.
const lane = (owner: string) => 'plan-v3:' + owner;
const sheet = (kind:string) => kind === 'plan_progress' || kind === 'plan_annotation';
function conflictsWithLegacy(row: WebQueuedOperation, pending: WebQueuedOperation[]) {
  const reserve = row.payload.reserveId;
  return pending.some(({kind,payload:p}) => {
    if (legacyPlanBatch(kind,p)) return true;
    if (sheet(row.kind)) return kind === row.kind && p.planId === row.payload.planId;
    return p.reserveId === reserve || p.rowId === reserve ||
      (kind === 'create_reserve' && p.id === reserve) ||
      (Array.isArray(p.reserveIds) && p.reserveIds.includes(reserve));
  });
}
function commandKey(owner:string, kind:string, payload:Record<string,unknown>) {
  const ref = sheet(kind) ? payload.planId : payload.reserveId;
  if (typeof ref !== 'string' || !ref) return null;
  return sheet(kind) ? 'plan-sheet-v3:' + JSON.stringify([owner,kind,ref]) : lane(owner) + ':' + ref;
}

export async function listWorkspaceOperations(owner: string): Promise<WebQueuedOperation[]> {
  const [regular, scoped] = await Promise.all([listWebOperations(owner), listWebOperations(lane(owner))]);
  return regular.concat(scoped.map(row => ({ ...row, owner, planStatus: row.planStatus ?? 'uncertain' })))
    .sort((a,b) => a.createdAt - b.createdAt);
}

export function addPlanStatus(owner: string, payload: Record<string,unknown>) {
  return addPlanWrite(owner,'reserve_status',payload);
}

export async function addPlanWrite(owner: string, kind: PlanWriteKind, payload: Record<string,unknown>) {
  const key = commandKey(owner,kind,payload);
  if (!owner || !key || typeof payload.id !== 'string' || !payload.id) throw Error('Opération de plan invalide.');
  const row: WebQueuedOperation = {
    key, owner: lane(owner), kind,
    payload, planStatus:'queued', createdAt:Date.now(),
  };
  let blocked = false;
  await transaction('readwrite',store => {
    const request = store.index('owner').getAll(owner) as IDBRequest<WebQueuedOperation[]>;
    request.addEventListener('success',() => {
      blocked = conflictsWithLegacy(row,request.result);
      if (!blocked) store.add(row);
    });
    return request;
  },true).catch(() => { throw Error('Envoi non ajouté. Vérifiez la file de synchronisation.'); });
  if (blocked) throw Error('Une opération précédente attend déjà une confirmation.');
  listeners.forEach(listener => listener());
}

// Atomically mark the operation before fetch. A crash, failed response or
// restarted sync leaves an explicit hold. No automatic replay, even when
// two tabs try to drain the queue without the Web Locks API.
export async function transitionPlanStatus(
  op: WebQueuedOperation, next: 'uncertain' | 'denied' | 'acknowledged' | 'discard',
) {
  if (!['reserve_status','reserve_edit','reserve_assigned_lift','create_reserve','reserve_delete','plan_annotation','plan_progress'].includes(op.kind) ||
      op.key !== commandKey(op.owner,op.kind,op.payload)) return false;
  const expected = next === 'uncertain' ? 'queued' : next === 'discard' ? 'denied' : 'uncertain';
  let changed = false;
  await transaction('readwrite',store => {
    // IndexedDB processes these two reads in order in the same transaction.
    // An older tab may have added work after the D1 command was queued.
    const pending = next === 'uncertain' ? store.index('owner').getAll(op.owner) : null;
    const request = store.get(op.key) as IDBRequest<WebQueuedOperation | undefined>;
    request.addEventListener('success',() => {
      const row = request.result;
      if (!row || row.owner !== lane(op.owner) || row.kind !== op.kind || row.planStatus !== expected ||
          row.payload.id !== op.payload.id || JSON.stringify(row.payload) !== JSON.stringify(op.payload)) return;
      if (pending && conflictsWithLegacy(row,pending.result)) return;
      if (next === 'acknowledged' || next === 'discard') store.delete(op.key);
      else store.put({ ...row, planStatus: next, error: next === 'uncertain'
        ? 'Confirmation en attente. Aucun renvoi automatique.'
        : 'Opération refusée. Vérifiez vos droits et la version du plan.' });
      changed = true;
    });
    return request;
  },true);
  if (changed) listeners.forEach(listener => listener());
  return changed;
}

export async function saveWebOperation(operation: WebQueuedOperation) {
  await transaction('readwrite', store => store.put(operation));
  listeners.forEach(listener => listener());
}

export async function saveWebOperations(operations: WebQueuedOperation[]) {
  if (!operations.length) return;
  await transaction('readwrite', store => {
    let result = store.put(operations[0]);
    for (const operation of operations.slice(1)) result = store.put(operation);
    return result;
  });
  listeners.forEach(listener => listener());
}

export async function removeWebOperation(key: string) {
  await transaction('readwrite', store => store.delete(key));
  listeners.forEach(listener => listener());
}

// The old draft stays recoverable until the new one has been written.
export async function changeQueuedReserveEdit(owner: string, next: WebQueuedOperation | null, replaces?: string) {
  let refusal = '';
  await transaction('readwrite', store => {
    const request = store.index('owner').getAll(owner) as IDBRequest<WebQueuedOperation[]>;
    request.addEventListener('success', () => {
      const rows = request.result;
      const previous = rows.find(row => row.key === replaces);
      if (replaces && (!previous || !canDiscardReserveChange(previous) ||
        (next && (!isReserveEditConflict(previous) || previous.payload.reserveId !== next.payload.reserveId)))) {
        refusal = 'Ce brouillon a déjà été traité dans un autre onglet.';
        return;
      }
      if (next && rows.some(row => row.key !== replaces && row.payload.reserveId === next.payload.reserveId)) {
        refusal = 'Une modification de cette réserve est déjà dans la file.';
        return;
      }
      if (replaces) store.delete(replaces);
      if (next) store.add(next);
    });
    return request;
  });
  if (refusal) throw new Error(refusal);
  listeners.forEach(listener => listener());
}

export function listenWebOperations(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function isWebNetworkFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const detail = error as { name?: string; message?: string; code?: string; status?: number };
  if (detail.status && detail.status >= 500) return true;
  if (detail.code && ['57014', '08000', '08003', '08006', 'REST_TIMEOUT', '40001', '40P01'].includes(detail.code)) return true;
  return /failed to fetch|network ?error|load failed|network request failed|connexion interrompue|timeout|timed out|temporarily unavailable/i.test(detail.message ?? '');
}
