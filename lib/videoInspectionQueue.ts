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
const listeners = new Set<(refreshRemote: boolean) => void>();
const change = (refreshRemote = false) => listeners.forEach(fn => fn(refreshRemote));
type Transfer = {
  phase: 'queued' | 'checking' | 'sending' | 'confirming' | 'error';
  percent?: number;
  reason?: 'network' | 'timeout' | 'session' | 'permission' | 'revision' | 'quota' | 'verify' | 'server' | 'local';
};
type StartTicket = { id: string; status: string; uploadUrl?: string; confirmed?: boolean };
const states = new Map<string, Transfer>();
const progressListeners = new Set<() => void>();
const priority = new Set<string>();
const retryAfter = new Map<string, number>();
const cancelActive = new Set<() => void>();
export function transferState(id: string) { return states.get(id); }
export function watchTransfers(fn: () => void) {
  progressListeners.add(fn);
  return () => { progressListeners.delete(fn); };
}
function setTransfer(id: string, value?: Transfer) {
  if (value) states.set(id, value);
  else states.delete(id);
  progressListeners.forEach(fn => fn());
}

export function watchRecordings(fn: (refreshRemote: boolean) => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function setInspectionSession(owner: string, connected: boolean) {
  if (activeOwner !== owner || (online && !connected)) {
    generation++;
    for (const cancel of cancelActive) cancel();
    priority.clear();
    states.clear();
    retryAfter.clear();
  }
  activeOwner = owner;
  online = connected;
}

export async function inspectionApi<T>(owner: string, body: Record<string, unknown>, retry = true, listSignal?:AbortSignal): Promise<T> {
  // Keep the entire review operation (including a token refresh) inside the
  // page's deadline. A timed-out read must not occupy the next manual retry.
  const budget = body.action === 'get' ? 30_000
    : ['save', 'commit', 'frame', 'analyze'].includes(String(body.action)) ? 90_000 : Infinity;
  return requestInspection<T>(owner, body, retry, Date.now() + budget, body.action==='list' ? listSignal : undefined);
}

async function requestInspection<T>(owner: string, body: Record<string, unknown>, retry: boolean, deadline: number, listSignal?:AbortSignal): Promise<T> {
  const checkList = () => { if(listSignal?.aborted) throw new InspectionError(0,{}); };
  checkList();
  function remaining(limit: number) {
    const ms = Math.min(limit, deadline - Date.now());
    if (ms <= 0) throw new InspectionError(0, { code: 'TIMEOUT' });
    return ms;
  }
  const base = inspectionOrigin();
  const epoch = generation;
  const current = () => owner && online && owner === activeOwner && epoch === generation;
  if (!base || !current() || !online) throw new InspectionError(0, {});
  const sessionBudget = remaining(20_000);
  let session = await bounded(getSupabaseAuthenticatedSession({ forceRefresh: !retry }), sessionBudget);
  // A concurrent token rotation can invalidate the first lookup. Re-read the
  // current session once, without another forced refresh or an anonymous request.
  checkList();
  if (!session && retry && current()) {
    const secondBudget = remaining(20_000);
    session = await bounded(getSupabaseAuthenticatedSession({ forceRefresh: false }), secondBudget);
  }
  if (!session && current()) throw new InspectionError(0, {});
  if (!current() || session?.userId !== owner.split('/')[0] || !session?.accessToken) {
    throw new InspectionError(401, {});
  }
  const controller = new AbortController();
  const request = async () => {
    const response = await fetch(base + '/api/inspections', {
      method: 'POST',
      headers: { ...privateMediaClientHeaders(), 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.accessToken },
      signal: controller.signal, body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => null);
    return { response, data };
  };
  const timeout = remaining(['list','start','complete'].includes(String(body.action)) ? 35_000 : 100_000);
  checkList();
  const cancel = () => controller.abort();
  listSignal?.addEventListener('abort',cancel);
  const { response, data } = await bounded(request(), timeout, cancel)
    .finally(()=>listSignal?.removeEventListener('abort',cancel));
  checkList();
  if (!current()) throw new InspectionError(401, {});
  if (response.status === 401 && retry) return requestInspection<T>(owner, body, false, deadline, listSignal);
  if (!response.ok || !data) throw new InspectionError(response.status, data ?? {});
  return data as T;
}

// React Native can leave a network or filesystem promise pending after cancellation.
// Invalidate the attempt locally as well, so it cannot resume a later session.
async function bounded<T>(work: Promise<T>, timeout: number, stop?: () => void): Promise<T> {
  let cancel!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => {
      reject(new InspectionError(0, { code: 'TIMEOUT' }));
      stop?.();
    };
  });
  const timer = setTimeout(cancel, timeout);
  cancelActive.add(cancel);
  try { return await Promise.race([work, cancelled]); }
  finally { cancelActive.delete(cancel); clearTimeout(timer); }
}

async function sendFile(url: string, file: string, row: LocalRecording, current: () => boolean) {
  const { id, mime, size } = row.start;
  let bytes = 0;
  let live = true;
  let cancel!: () => void;
  let idle: ReturnType<typeof setTimeout>;
  const task = FS.createUploadTask(url, file, {
    httpMethod: 'PUT', uploadType: FS.FileSystemUploadType.BINARY_CONTENT,
    headers: { 'Content-Type': mime, 'x-upsert': 'false' },
  }, event => {
    if (!live || !current() || !(event.totalBytesSent > bytes)) return;
    bytes = event.totalBytesSent;
    clearTimeout(idle);
    idle = setTimeout(cancel, 60_000);
    const percent = Math.min(100, Math.floor(100 * bytes / size));
    if (states.get(id)?.percent !== percent) setTransfer(id, { phase: 'sending', percent });
  });
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => {
      if (!live) return;
      live = false;
      reject(new InspectionError(0, { code: 'TIMEOUT' }));
      void task.cancelAsync().catch(() => undefined);
    };
  });
  cancelActive.add(cancel);
  const limit = setTimeout(cancel, 600_000);
  idle = setTimeout(cancel, 60_000);
  try {
    setTransfer(id, { phase: 'sending', percent: 0 });
    const result = await Promise.race([task.uploadAsync(), cancelled]);
    if (!live || !current() || !result) throw new InspectionError(0, {});
    if (result.status !== 400 && result.status !== 409 && (result.status < 200 || result.status >= 300)) {
      throw new InspectionError(result.status, {});
    }
    return result.status;
  } finally {
    live = false;
    clearTimeout(idle);
    clearTimeout(limit);
    cancelActive.delete(cancel);
  }
}

function failureReason(error: unknown): Transfer['reason'] {
  if (!(error instanceof InspectionError)) return 'network';
  const code = error.data.code;
  if (code === 'LOCAL') return 'local';
  if (code === 'TIMEOUT') return 'timeout';
  if (code === 'REVISION') return 'revision';
  if (code === 'UPLOAD' || code === 'CONFLICT' || error.status === 409) return 'verify';
  if (error.status === 401) return 'session';
  if (error.status === 403) return 'permission';
  if (error.status === 429) return 'quota';
  return error.status ? 'server' : 'network';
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

// A native read can stall even after the connection returns. Race each read
// independently so one broken capture never holds the entire queue indefinitely.
async function localOperation<T>(run: () => Promise<T>): Promise<T> {
  const epoch = generation;
  try {
    const value = await bounded(run(), 10_000);
    if (epoch === generation) return value;
  } catch { /* Treat file access failures separately from server errors. */ }
  throw new InspectionError(0, { code: 'LOCAL' });
}

async function readRecording(owner: string, id: string) {
  const dir = folder(owner, id);
  const local: LocalRecording = JSON.parse(await localOperation(() => FS.readAsStringAsync(dir + 'capture.json')));
  const info = await localOperation(() => FS.getInfoAsync(dir + 'video'));
  if (!info.exists || !validRecording(local, owner, id, info.size) || local.queued) return null;
  if ((await localOperation(() => FS.getInfoAsync(dir + 'send'))).exists) {
    const consent = await localOperation(() => FS.readAsStringAsync(dir + 'send'));
    if (!['manual', 'ai'].includes(consent)) return null;
    local.start.allowAI = consent === 'ai';
    local.queued = true;
  }
  return local;
}

async function scanRecordings(owner: string, unreadable: Set<string>) {
  const epoch = generation;
  const dir = folder(owner);
  if (!(await localOperation(() => FS.getInfoAsync(dir))).exists) return [];
  const ids = await localOperation(() => FS.readDirectoryAsync(dir));
  const all = await Promise.all(ids.filter(validId).map(id => readRecording(owner, id).catch(() => {
    unreadable.add(id);
    return null;
  })));
  if (epoch !== generation) throw new InspectionError(0, { code: 'LOCAL' });
  return all.filter((row): row is LocalRecording => !!row).sort((a, b) => b.capturedAt - a.capturedAt);
}

export async function recordings(owner: string) {
  const unreadable = new Set<string>();
  const rows = await scanRecordings(owner, unreadable);
  if (!rows.length && unreadable.size) throw new InspectionError(0, { code: 'LOCAL' });
  return rows;
}

export async function removeLocalRecording(owner: string, id: string) {
  if (!owner || activeOwner !== owner || sending.has(id) || approving.has(id)) throw new Error('Recording unavailable');
  await FS.deleteAsync(folder(owner, id), { idempotent: true });
  priority.delete(id);
  retryAfter.delete(id);
  setTransfer(id);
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
const wake = new Set<string>();

export function flushRecordings(owner: string, retryId?: string): Promise<void> {
  if (!owner || activeOwner !== owner || !online) return Promise.resolve();
  const working = workers.get(owner);
  if (retryId && validId(retryId)) {
    if (sending.has(retryId) || priority.has(retryId)) return working ?? Promise.resolve();
    retryAfter.delete(retryId);
    priority.add(retryId);
    setTransfer(retryId, { phase: 'queued' });
  }
  if (working) {
    wake.add(owner);
    return working;
  }
  const epoch = generation;
  const current = () => epoch === generation && online && activeOwner === owner;
  async function run() {
    do {
      wake.delete(owner);
      const unreadable = new Set<string>();
      const pending = (await scanRecordings(owner, unreadable)).reverse().filter(row => row.queued);
      if (!current()) return;
      for (const id of priority) {
        if (!pending.some(r => r.start.id === id)) {
          priority.delete(id);
          setTransfer(id, unreadable.has(id) ? { phase: 'error', reason: 'local' } : undefined);
        }
      }
      while (pending.length) {
        if (!current()) return;
        // A manual retry goes next, without interrupting or duplicating a live PUT.
        const index = priority.size ? pending.findIndex(r => priority.has(r.start.id)) : -1;
        const [row] = pending.splice(Math.max(0, index), 1);
        const { id } = row.start;
        priority.delete(id);
        if ((retryAfter.get(id) ?? 0) > Date.now()) continue;
        sending.add(id);
        setTransfer(id, { phase: 'checking' });
        let received = false;
        try {
          const dir = folder(owner, id);
          // The user may have discarded it after this worker read the directory.
          if (!(await localOperation(() => FS.getInfoAsync(dir + 'send'))).exists || !current()) continue;
          let confirmed: StartTicket | undefined;
          await uploadRecording(row, {
            base: SUPABASE_URL, current,
            start: async start => {
              const ticket = await inspectionApi<StartTicket>(owner, { ...start, action: 'start', resumeIfReceived: true });
              if (ticket.confirmed === true && ticket.uploadUrl === undefined) confirmed = ticket;
              return ticket;
            },
            put: url => sendFile(url, dir + 'video', row, current),
            complete: recordingId => {
              setTransfer(id, { phase: 'confirming' });
              // Keep the exact same receipt ID, status and session checks on both routes.
              return confirmed ? Promise.resolve(confirmed)
                : inspectionApi<StartTicket>(owner, { action: 'complete', id: recordingId });
            },
          });
          if (!current()) return;
          received = true;
          retryAfter.delete(id);
          await localOperation(() => FS.deleteAsync(dir, { idempotent: true }));
        } catch (error) {
          if (!current()) return;
          const blocked = error instanceof InspectionError && [400, 403, 404, 409, 413, 422].includes(error.status);
          const delay = blocked ? 30 * 60_000 : error instanceof InspectionError && error.status === 429 ? 5 * 60_000 : 25_000;
          retryAfter.set(id, Date.now() + delay);
          setTransfer(id, { phase: 'error', reason: failureReason(error) });
        } finally {
          sending.delete(id);
          if (current()) {
            if (states.get(id)?.phase !== 'error') setTransfer(id);
            change(received);
          }
        }
      }
    } while (wake.has(owner) && current());
  }
  const task = run().catch(() => {
    if (!current()) return;
    // Keep originals and consent intact. The next tap must be able to retry.
    for (const id of priority) {
      priority.delete(id);
      setTransfer(id, { phase: 'error', reason: 'local' });
    }
  }).finally(() => {
    workers.delete(owner);
    if (wake.delete(owner)) void flushRecordings(owner);
  });
  workers.set(owner, task);
  return task;
}
