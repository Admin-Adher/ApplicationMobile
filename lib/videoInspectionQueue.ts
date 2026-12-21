import * as FS from 'expo-file-system/legacy';
import { canonicalApiBaseUrl } from './apiBase';
import { privateMediaClientHeaders } from './clientVersion';
import { SUPABASE_URL } from './supabase';
import { getSupabaseAuthenticatedSession } from './supabaseRest';
import {
  MAX_BYTES, recordingPath, uploadRecording, validId, validRecording,
  type InspectionStart, type LocalRecording,
} from './videoInspection';

export class InspectionError extends Error {
  constructor(public status: number, public data: { error?: string; code?: string }) {
    super(data.code || 'inspection_unavailable');
  }
}

export function inspectionOrigin() {
  const base = canonicalApiBaseUrl();
  return /^https:\/\/[a-z\d.-]+(?::\d+)?$/i.test(base) ? base : '';
}

// The current profile, permissions and network are supplied by the app root.
// No bearer or signed URL is persisted in the offline queue.
let activeOwner = '';
let online = false;
let generation = 0;
const sending = new Set<string>();
const approving = new Set<string>();
const listeners = new Set<() => void>();
const change = () => listeners.forEach(fn => fn());

export function watchRecordings(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function setInspectionSession(owner: string, connected: boolean) {
  if (activeOwner !== owner) generation++;
  activeOwner = owner;
  online = connected;
}

export async function inspectionApi<T>(owner: string, body: Record<string, unknown>, retry = true): Promise<T> {
  const base = inspectionOrigin();
  const epoch = generation;
  const current = () => owner && owner === activeOwner && epoch === generation;
  if (!base || !current() || !online) throw new InspectionError(0, {});
  const session = await getSupabaseAuthenticatedSession({ forceRefresh: !retry });
  if (!current() || session?.userId !== owner.split('/')[0] || !session?.accessToken) {
    throw new InspectionError(401, {});
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), body.action === 'list' ? 15000 : 100000);
  try {
    const response = await fetch(base + '/api/inspections', {
      method: 'POST',
      headers: { ...privateMediaClientHeaders(), 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.accessToken },
      signal: controller.signal, body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => null);
    if (!current()) throw new InspectionError(401, {});
    if (response.status === 401 && retry) return inspectionApi<T>(owner, body, false);
    if (!response.ok || !data) throw new InspectionError(response.status, data ?? {});
    return data as T;
  } finally { clearTimeout(timer); }
}

const folder = (owner: string, id?: string) => recordingPath(FS.documentDirectory, owner, id);

// A new recording stays local until the user explicitly chooses how to send it.
// Metadata is immutable. A second, atomic marker records that decision.
export async function persistRecording(owner: string, source: string, draft: Omit<InspectionStart, 'size' | 'allowAI'>) {
  const file = await FS.getInfoAsync(source);
  if (!file.exists || !file.size || file.size > MAX_BYTES) throw new Error('Invalid video');
  const value: LocalRecording = {
    start: { ...draft, allowAI: false, size: file.size }, capturedAt: Date.now(), owner, queued: false,
  };
  if (!validRecording(value, owner, draft.id, file.size)) throw new Error('Invalid recording');
  const dir = folder(owner, draft.id);
  await FS.makeDirectoryAsync(dir, { intermediates: true });
  await FS.writeAsStringAsync(dir + 'capture.json', JSON.stringify(value));
  await FS.moveAsync({ from: source, to: dir + 'video' });
  change();
  return value;
}

async function readRecording(owner: string, id: string) {
  const dir = folder(owner, id);
  const local: LocalRecording = JSON.parse(await FS.readAsStringAsync(dir + 'capture.json'));
  const info = await FS.getInfoAsync(dir + 'video');
  if (!info.exists || !validRecording(local, owner, id, info.size) || local.queued) return null;
  if ((await FS.getInfoAsync(dir + 'send')).exists) {
    const consent = await FS.readAsStringAsync(dir + 'send');
    if (!['manual', 'ai'].includes(consent)) return null;
    local.start.allowAI = consent === 'ai';
    local.queued = true;
  }
  return local;
}

export async function recordings(owner: string) {
  const dir = folder(owner);
  if (!(await FS.getInfoAsync(dir)).exists) return [];
  const ids = await FS.readDirectoryAsync(dir);
  const all = await Promise.all(ids.filter(validId).map(id => readRecording(owner, id).catch(() => null)));
  return all.filter((row): row is LocalRecording => !!row).sort((a, b) => b.capturedAt - a.capturedAt);
}

export async function removeLocalRecording(owner: string, id: string) {
  if (!owner || activeOwner !== owner || sending.has(id) || approving.has(id)) throw new Error('Recording unavailable');
  await FS.deleteAsync(folder(owner, id), { idempotent: true });
  change();
}

export function isSending(id: string) {
  return sending.has(id);
}

export async function queueRecording(owner: string, id: string, allowAI: boolean) {
  if (approving.has(id)) return;
  approving.add(id);
  try {
    const draft = await readRecording(owner, id);
    if (!draft || draft.queued || !owner || activeOwner !== owner) throw new Error('Invalid recording');
    const dir = folder(owner, id);
    await FS.writeAsStringAsync(dir + 'send.tmp', allowAI ? 'ai' : 'manual');
    await FS.moveAsync({ from: dir + 'send.tmp', to: dir + 'send' });
  } finally { approving.delete(id); }
  change();
  void flushRecordings(owner);
}

const workers = new Map<string, Promise<void>>();
const retryAfter = new Map<string, number>();
const wake = new Set<string>();

export function flushRecordings(owner: string, retryId?: string): Promise<void> {
  if (retryId) retryAfter.delete(retryId);
  if (!owner || activeOwner !== owner || !online) return Promise.resolve();
  const working = workers.get(owner);
  if (working) {
    wake.add(owner);
    return working;
  }
  const epoch = generation;
  const current = () => epoch === generation && online && activeOwner === owner;
  async function run() {
    do {
      wake.delete(owner);
      const pending = (await recordings(owner)).reverse();
      for (const row of pending) {
        const { id } = row.start;
        if (!current()) return;
        if (!row.queued || (retryAfter.get(id) ?? 0) > Date.now()) continue;
        sending.add(id);
        change();
        try {
          const dir = folder(owner, id);
          // The user may have discarded it after this worker read the directory.
          if (!(await FS.getInfoAsync(dir + 'send')).exists) continue;
          await uploadRecording(row, {
            base: SUPABASE_URL, current,
            start: start => inspectionApi(owner, { ...start, action: 'start' }),
            put: async (url, mime) => {
              const result = await FS.uploadAsync(url, dir + 'video', {
                httpMethod: 'PUT', uploadType: FS.FileSystemUploadType.BINARY_CONTENT,
                headers: { 'Content-Type': mime, 'x-upsert': 'false' },
              });
              return result.status;
            },
            complete: recordingId => inspectionApi(owner, { action: 'complete', id: recordingId }),
          });
          retryAfter.delete(id);
          await FS.deleteAsync(dir, { idempotent: true });
        } catch (error) {
          const blocked = error instanceof InspectionError && [400, 403, 404, 409, 413, 422].includes(error.status);
          retryAfter.set(id, Date.now() + (blocked ? 30 * 60_000 : 25_000));
        } finally {
          sending.delete(id);
          change();
        }
      }
    } while (wake.has(owner) && current());
  }
  const task = run().catch(() => undefined).finally(() => {
    workers.delete(owner);
    if (wake.delete(owner)) void flushRecordings(owner);
  });
  workers.set(owner, task);
  return task;
}
