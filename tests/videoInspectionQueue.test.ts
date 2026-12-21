import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { ownerKey, type LocalRecording } from '../lib/videoInspection';
import { flushRecordings, isSending, setInspectionSession, transferState } from '../lib/videoInspectionQueue';

const user = '71000000-0000-4000-8000-000000000001';
const org = '71000000-0000-4000-8000-000000000002';
const owner = ownerKey(user, org);
const other = ownerKey(user, '71000000-0000-4000-8000-000000000003');
const files = new Map<string, number | string>();
const starts: { id: string; allowAI: boolean }[] = [];
const puts: string[] = [];
const confirms: string[] = [];
const removed: string[] = [];
const cancelled: string[] = [];
let progress: (bytes: number) => void;
let beforeAuth: () => Promise<void>;
let beforeStart: (id: string) => Promise<void>;
let put: (id: string) => Promise<number>;
let receipt: (id: string) => Promise<{id: string; status: string}>;
const uploaded = new Set<string>();

// Exercise the real on-disk reader, including captures made by earlier versions.
function saved(n: number, decision: 'manual' | 'ai' | 'draft' = 'manual', account = owner) {
  const id = '72000000-0000-4000-8000-' + String(n).padStart(12, '0');
  const path = 'file:///docs/inspection-video/v1/' + account + '/' + id + '/';
  const capture: LocalRecording = {
    capturedAt: 1_798_000_000_000 + n, owner: account, queued: false,
    start: {
      id, planId: 'villa', revision: 'R01', duration: 31, mime: 'video/mp4',
      zones: [{ at: 0, x: 28, y: 58, label: '' }], language: 'fr', size: 11219763, allowAI: false,
    },
  };
  files.set(path + 'capture.json', JSON.stringify(capture));
  files.set(path + 'video', capture.start.size);
  if (decision !== 'draft') files.set(path + 'send', decision);
  return { id, path };
}

vi.mock('../lib/apiBase', () => ({ canonicalApiBaseUrl: () => 'https://app.example.test' }));
vi.mock('../lib/clientVersion', () => ({ privateMediaClientHeaders: () => ({}) }));
vi.mock('../lib/supabase', () => ({ SUPABASE_URL: 'https://storage.example.test' }));
vi.mock('../lib/supabaseRest', () => ({
  getSupabaseAuthenticatedSession: async () => {
    await beforeAuth();
    return { userId: user, accessToken: 'test-only' };
  },
}));
vi.mock('expo-file-system/legacy', () => {
  const transfer = async (_url: string, file: string) => {
    const id = file.split('/').slice(-2)[0];
    puts.push(id);
    return { status: await put(id) };
  };
  return {
    documentDirectory: 'file:///docs/',
    FileSystemUploadType: { BINARY_CONTENT: 0 },
    FileSystemSessionType: { FOREGROUND: 0, BACKGROUND: 1 },
    getInfoAsync: async (path: string) => ({
      exists: files.has(path) || [...files.keys()].some(k => k.startsWith(path + (path.endsWith('/') ? '' : '/'))),
      size: files.get(path),
    }),
    readDirectoryAsync: async (dir: string) =>
      [...new Set([...files.keys()].filter(k => k.startsWith(dir)).map(k => k.slice(dir.length).split('/')[0]))],
    readAsStringAsync: async (path: string) => files.get(path),
    deleteAsync: async (dir: string) => {
      removed.push(dir);
      for (const k of files.keys()) if (k.startsWith(dir)) files.delete(k);
    },
    uploadAsync: transfer,
    createUploadTask: (url: string, file: string, _options: unknown,
      notify?: (event: { totalBytesSent: number; totalBytesExpectedToSend: number }) => void) => ({
      uploadAsync: () => {
        progress = bytes => notify?.({ totalBytesSent: bytes, totalBytesExpectedToSend: 11219763 });
        return transfer(url, file);
      },
      // Some native platforms never resolve the original transfer on cancellation.
      cancelAsync: async () => { cancelled.push(file.split('/').slice(-2)[0]); },
    }),
  };
});

beforeEach(() => {
  vi.useFakeTimers();
  files.clear();
  uploaded.clear();
  starts.length = puts.length = confirms.length = removed.length = cancelled.length = 0;
  beforeAuth = async () => {};
  beforeStart = async () => {};
  progress = () => { throw Error('No active upload'); };
  put = async () => 200;
  receipt = async id => ({ id, status: 'ready' });
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const { action, id, allowAI } = JSON.parse(init.body);
    if (action === 'start') {
      starts.push({ id, allowAI });
      await beforeStart(id);
      const uploadUrl = 'https://storage.example.test/storage/v1/object/upload/sign/inspection-videos/'
        + org + '/' + user + '/' + id + '/video?token=sample';
      return Response.json(uploaded.has(id) ? { id, status: 'ready' } : { id, status: 'uploading', uploadUrl });
    }
    if (action !== 'complete') throw Error('Unexpected request');
    confirms.push(id);
    return Response.json(await receipt(id));
  });
  setInspectionSession(owner, true);
});

afterEach(() => {
  setInspectionSession('', false);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Offline inspection transfer queue', () => {
  it('resumes previously approved recordings on reconnection, leaving drafts and other tenants alone', async () => {
    const a = saved(1), b = saved(2, 'ai'), draft = saved(3, 'draft'), foreign = saved(4, 'manual', other);
    setInspectionSession(owner, false);
    await flushRecordings(owner);
    assert.equal(starts.length, 0);
    setInspectionSession(owner, true);
    await Promise.all([flushRecordings(owner), flushRecordings(owner)]);
    assert.deepEqual(starts, [{ id: a.id, allowAI: false }, { id: b.id, allowAI: true }]);
    assert.deepEqual(puts, [a.id, b.id]);
    assert.deepEqual(confirms, puts);
    assert.deepEqual(removed, [a.path, b.path]);
    assert.ok(files.has(draft.path + 'video') && files.has(foreign.path + 'video'));
  });

  it('releases a stalled transfer, continues the queue and ignores its late success', async () => {
    const a = saved(10), b = saved(11), c = saved(12);
    let resolve!: (status: number) => void;
    const stalled = new Promise<number>(done => { resolve = done; });
    put = async id => id === b.id ? stalled : 200;
    const work = flushRecordings(owner);
    await vi.advanceTimersByTimeAsync(0);
    assert.ok(isSending(b.id));
    try {
      await vi.advanceTimersByTimeAsync(61_000);
      assert.ok(!isSending(b.id));
      assert.deepEqual(transferState(b.id), { phase: 'error', reason: 'timeout' });
      assert.deepEqual(cancelled, [b.id]);
      assert.deepEqual(removed, [a.path, c.path]);
    } finally {
      resolve(200);
      await work;
    }
    assert.deepEqual(confirms, [a.id, c.id]);
    assert.ok(files.has(b.path + 'video') && files.has(b.path + 'send'));
    put = async () => 200;
    await Promise.all([flushRecordings(owner, b.id), flushRecordings(owner, b.id)]);
    assert.deepEqual(confirms, [a.id, c.id, b.id]);
    assert.equal(puts.filter(id => id === b.id).length, 2);
    assert.equal(files.has(b.path + 'video'), false);
    assert.equal(transferState(b.id), undefined);
  });

  it('moves a tapped recording up next without interrupting the active PUT or duplicating a double tap', async () => {
    const a = saved(13), b = saved(14), c = saved(15);
    let finish!: (status: number) => void;
    const first = new Promise<number>(done => { finish = done; });
    put = async id => id === a.id ? first : 200;
    const work = flushRecordings(owner);
    await vi.advanceTimersByTimeAsync(0);
    const retries = [flushRecordings(owner, c.id), flushRecordings(owner, c.id)];
    await vi.advanceTimersByTimeAsync(0);
    const inFlight = puts.slice();
    const queued = transferState(c.id)?.phase;
    finish(200);
    await Promise.all([work, ...retries]);
    assert.deepEqual(inFlight, [a.id]);
    assert.equal(queued, 'queued');
    assert.deepEqual(cancelled, []);
    assert.deepEqual(puts, [a.id, c.id, b.id]);
    assert.deepEqual(confirms, puts);
  });

  it('lets a slow upload make progress but limits even a trickle to ten minutes', async () => {
    const a = saved(16);
    let resolve!: (status: number) => void;
    put = () => new Promise<number>(done => { resolve = done; });
    const work = flushRecordings(owner);
    try {
      for (let i = 1; i <= 13; i++) {
        await vi.advanceTimersByTimeAsync(45_000);
        assert.ok(isSending(a.id));
        const bytes = i * 150_000;
        progress(bytes);
        assert.deepEqual(transferState(a.id), { phase: 'sending', percent: Math.floor(100 * bytes / 11219763) });
      }
      await vi.advanceTimersByTimeAsync(16_000);
      assert.equal(isSending(a.id), false);
      assert.deepEqual(cancelled, [a.id]);
    } finally {
      resolve?.(200);
      await work;
    }
    assert.deepEqual(confirms, []);
    assert.ok(files.has(a.path + 'video'));
  });

  it('unblocks the queue when authentication or start does not settle and fences late responses', async () => {
    const a = saved(17), b = saved(18), c = saved(19);
    let release!: () => void;
    const delayed = new Promise<void>(done => { release = done; });
    beforeAuth = () => {
      beforeAuth = async () => {};
      return delayed;
    };
    beforeStart = async id => { if (id === b.id) await delayed; };
    const work = flushRecordings(owner);
    try {
      await vi.advanceTimersByTimeAsync(56_000);
      assert.deepEqual(removed, [c.path]);
    } finally {
      release();
      await work;
    }
    assert.deepEqual(starts.map(s => s.id), [b.id, c.id]);
    assert.deepEqual(puts, [c.id]);
    assert.ok(files.has(a.path + 'video') && files.has(b.path + 'video'));
  });

  it('retains the original until confirmation, then retries just that item without a duplicate PUT', async () => {
    const a = saved(20), b = saved(21);
    receipt = async id => { uploaded.add(id); throw Error('Lost response'); };
    await flushRecordings(owner);
    assert.deepEqual(removed, []);
    assert.deepEqual(puts, [a.id, b.id]);
    receipt = async () => ({ id: b.id, status: 'review' });
    await flushRecordings(owner, a.id);
    assert.deepEqual(removed, []);
    receipt = async id => ({ id, status: 'review' });
    await flushRecordings(owner, a.id);
    assert.deepEqual(removed, [a.path]);
    assert.deepEqual(puts, [a.id, b.id]);
    assert.deepEqual(confirms, [a.id, b.id, a.id, a.id]);
    assert.ok(files.has(b.path + 'video'));
  });

  it('keeps the approved local file when storage refuses the PUT and releases the next video', async () => {
    const a = saved(25, 'ai'), b = saved(26);
    const metadata = files.get(a.path + 'capture.json');
    put = async id => id === a.id ? 503 : 200;
    await flushRecordings(owner);
    assert.deepEqual(confirms, [b.id]);
    assert.deepEqual(removed, [b.path]);
    assert.equal(files.get(a.path + 'capture.json'), metadata);
    assert.equal(files.get(a.path + 'send'), 'ai');
    assert.ok(files.has(a.path + 'video'));
    assert.equal(isSending(a.id), false);
    assert.equal(transferState(a.id)?.reason, 'server');
  });

  it('does not confirm or delete a file after switching organization during upload', async () => {
    const a = saved(30);
    put = async () => { setInspectionSession(other, true); return 200; };
    await flushRecordings(owner);
    assert.deepEqual(puts, [a.id]);
    assert.deepEqual(confirms, []);
    assert.deepEqual(removed, []);
    assert.ok(files.has(a.path + 'video') && files.has(a.path + 'send'));
    assert.equal(isSending(a.id), false);
    assert.equal(transferState(a.id), undefined);
  });
});
