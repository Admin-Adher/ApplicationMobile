import { supabaseUrl } from '../../lib/supabase-public-config';
import type { InspectionStart } from '../../lib/inspection-types';
import { readStart } from '../../lib/inspection-validation';

export type LocalCapture = { start: InspectionStart; file: Blob; owner: string; createdAt: string };
type Call = (body: Record<string, unknown>) => Promise<any>;
const database = 'buildtrack.video-inspections';
const storeName = 'captures';
const sending = new Map<string, Promise<string>>();
const uuid = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
const ownerPattern = new RegExp('^' + uuid + '/' + uuid + '$', 'i');

// A transaction is durable only once it completes. In particular a successful
// request can still be followed by an abort (low disk space, quota, etc.).
async function transact<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(database, 1);
    let blocked = false;
    open.onupgradeneeded = () => {
      const store = open.result.createObjectStore(storeName, { keyPath: ['owner', 'start.id'] });
      store.createIndex('byPlan', ['owner', 'start.planId']);
    };
    open.onblocked = () => { blocked = true; reject(new Error('queue_blocked')); };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      if (blocked) open.result.close();
      else resolve(open.result);
    };
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const request = work(tx.objectStore(storeName));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error ?? new Error('queue_aborted'));
    });
  } finally {
    db.close();
  }
}

function checked({ owner, start, file, createdAt }: LocalCapture): LocalCapture {
  const capture = readStart(start);
  if (!ownerPattern.test(owner) || !Number.isFinite(Date.parse(createdAt)) ||
      !(file instanceof Blob) || file.type !== capture.mime || file.size !== capture.size) {
    throw new Error('invalid_capture');
  }
  return { owner, start: capture, file, createdAt };
}

export async function saveClip(clip: LocalCapture): Promise<void> {
  // Never persist bearer tokens, signed URLs or extra client state. Insert only
  // so an in-flight upload cannot be replaced with a different video.
  const value = checked(clip);
  await transact('readwrite', store => store.add(value));
}

export async function listClips(owner: string, planId: string): Promise<LocalCapture[]> {
  if (!ownerPattern.test(owner) || !planId) return [];
  const clips = await transact<LocalCapture[]>('readonly', store => store.index('byPlan').getAll([owner, planId]));
  return clips.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

async function erase(owner: string, id: string) {
  await transact('readwrite', store => store.delete([owner, id]));
}

export async function removeClip(owner: string, id: string): Promise<void> {
  if (!ownerPattern.test(owner) || sending.has(owner + '/' + id)) throw new Error('queue_busy');
  await erase(owner, id);
}

function destination(value: unknown, owner: string, id: string) {
  if (typeof value !== 'string') throw new Error('invalid_upload_url');
  const url = new URL(value);
  const [user, org] = owner.split('/');
  const path = '/storage/v1/object/upload/sign/inspection-videos/' + [org, user, id, 'video'].join('/');
  if (url.protocol !== 'https:' || url.origin !== new URL(supabaseUrl).origin ||
      url.username || url.password || url.hash || url.pathname !== path || !url.searchParams.get('token')) {
    throw new Error('invalid_upload_url');
  }
  return url;
}

async function upload({ start, file, owner }: LocalCapture, call: Call): Promise<string> {
  const { id } = start;
  const ticket = await call({ ...start, action: 'start' });
  if (ticket?.id !== id) throw new Error('inspection_mismatch');
  if (ticket.uploadUrl !== undefined) {
    const url = destination(ticket.uploadUrl, owner, id);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10 * 60_000);
    try {
      const response = await fetch(url, {
        method: 'PUT', body: file, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': start.mime, 'x-upsert': 'false' }, signal: controller.signal,
      });
      // Another tab can have completed the same PUT first. A duplicate object
      // is never overwritten. Only the authenticated server can acknowledge it.
      if (!response.ok && response.status !== 400 && response.status !== 409) throw new Error('upload_failed');
    } finally { window.clearTimeout(timeout); }
  }
  const receipt = await call({ action: 'complete', id });
  if (receipt?.id !== id || !['ready', 'analyzing', 'review', 'failed', 'committed'].includes(receipt.status)) {
    throw new Error('unconfirmed_capture');
  }
  await erase(owner, id);
  return id;
}

export async function sendClip(clip: LocalCapture, call: Call): Promise<string> {
  const value = checked(clip);
  const key = value.owner + '/' + value.start.id;
  const active = sending.get(key);
  if (active) return active;
  const task = upload(value, call).finally(() => { sending.delete(key); });
  sending.set(key, task);
  return task;
}
