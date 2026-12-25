import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { ownerKey, type LocalRecording } from '../lib/videoInspection';
import { flushRecordings, inspectionApi, isSending, recordings, setInspectionSession, transferState } from '../lib/videoInspectionQueue';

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
let readSession: () => string | null;
let beforeDirectory: () => Promise<void>;
let beforeRead: (path: string) => Promise<void>;
let beforeList: () => Promise<void>;
let startReply: (id: string) => Record<string, unknown> | undefined;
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
    const userId = readSession();
    return userId && { userId, accessToken: 'test-only' };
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
    readDirectoryAsync: async (dir: string) => {
      await beforeDirectory();
      return [...new Set([...files.keys()].filter(k => k.startsWith(dir)).map(k => k.slice(dir.length).split('/')[0]))];
    },
    readAsStringAsync: async (path: string) => {
      await beforeRead(path);
      return files.get(path);
    },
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
  readSession = () => user;
  beforeDirectory = async () => {};
  beforeRead = async () => {};
  beforeList = async () => {};
  startReply = () => undefined;
  beforeStart = async () => {};
  progress = () => { throw Error('No active upload'); };
  put = async () => 200;
  receipt = async id => ({ id, status: 'ready' });
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const { action, id, allowAI, resumeIfReceived } = JSON.parse(init.body);
    if (action === 'list') {
      await beforeList();
      return Response.json({ enabled: true, inspections: [] });
    }
    if (action === 'start') {
      assert.equal(resumeIfReceived, true);
      starts.push({ id, allowAI });
      await beforeStart(id);
      const uploadUrl = 'https://storage.example.test/storage/v1/object/upload/sign/inspection-videos/'
        + org + '/' + user + '/' + id + '/video?token=sample';
      return Response.json(startReply(id) ?? (uploaded.has(id) ? { id, status: 'ready' } : { id, status: 'uploading', uploadUrl }));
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
  it('releases manual retries after a refused or stalled directory read without losing consent', async () => {
    const a = saved(31, 'ai');
    beforeDirectory = async () => { throw Error('Read failed'); };
    await flushRecordings(owner, a.id);
    assert.deepEqual(transferState(a.id), { phase: 'error', reason: 'local' });
    await assert.rejects(recordings(owner), { status: 0 });
    beforeDirectory = () => new Promise<void>(() => {});
    const pending = flushRecordings(owner, a.id);
    await vi.advanceTimersByTimeAsync(10_001);
    await pending;
    assert.deepEqual(transferState(a.id), { phase: 'error', reason: 'local' });
    assert.equal(files.get(a.path + 'send'), 'ai');
    assert.deepEqual(starts, []);
    assert.deepEqual(removed, []);
    beforeDirectory = async () => {};
    await flushRecordings(owner, a.id);
    assert.deepEqual(starts, [{ id: a.id, allowAI: true }]);
    assert.deepEqual(removed, [a.path]);
  });

  it('continues past one stalled consent file and does not send its late result', async () => {
    const a = saved(32), b = saved(33);
    let release!: () => void;
    const delayed = new Promise<void>(done => { release = done; });
    beforeRead = async path => { if (path === a.path + 'send') await delayed; };
    const pending = flushRecordings(owner, a.id);
    await vi.advanceTimersByTimeAsync(10_001);
    await pending;
    release();
    await vi.advanceTimersByTimeAsync(0);
    assert.deepEqual(transferState(a.id), { phase: 'error', reason: 'local' });
    assert.deepEqual(puts, [b.id]);
    assert.deepEqual(removed, [b.path]);
    assert.ok(files.has(a.path + 'video'));
    await flushRecordings(owner, a.id);
    assert.deepEqual(puts, [b.id, a.id]);
  });

  it('drops old reads immediately when switching accounts and never replays their priority', async () => {
    const a = saved(34);
    let release!: () => void;
    const delayed = new Promise<void>(done => { release = done; });
    beforeRead = () => delayed;
    const pending = flushRecordings(owner, a.id);
    await vi.advanceTimersByTimeAsync(0);
    setInspectionSession(other, true);
    await pending;
    release();
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(transferState(a.id), undefined);
    assert.deepEqual(starts, []);
    assert.ok(files.has(a.path + 'video'));
  });

  it('stops the old plan list before sending or while downloading, without reauthorizing it', async () => {
    const before = new AbortController();
    const during = new AbortController();
    let sent = 0;
    vi.stubGlobal('fetch', async (_url:string, init:{signal:AbortSignal}) => {
      sent++;
      return new Promise<Response>((_, reject) => {
        init.signal.addEventListener('abort',()=>reject(Error('abandoned plan')));
      });
    });
    const body = {action:'list',planId:'villa'};
    const skipped = assert.rejects(inspectionApi(owner,body,true,before.signal));
    before.abort();
    await skipped;
    assert.equal(sent,0);
    const interrupted = assert.rejects(inspectionApi(owner,body,true,during.signal),/abandoned plan/);
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(sent,1);
    during.abort();
    await interrupted;
    assert.equal(sent,1);
  });

  it('accepts a slow list response and releases an unresponsive list at 35 seconds', async () => {
    beforeList = () => new Promise<void>(done => setTimeout(done, 21_000));
    const first = inspectionApi(owner, { action: 'list', planId: 'villa' });
    await vi.advanceTimersByTimeAsync(21_001);
    assert.deepEqual(await first, { enabled: true, inspections: [] });
    beforeList = () => new Promise<void>(() => {});
    const second = assert.rejects(inspectionApi(owner, { action: 'list', planId: 'villa' }), { message: 'TIMEOUT' });
    await vi.advanceTimersByTimeAsync(35_001);
    await second;
  });

  it('bounds the full review read including token refresh and releases the next retry', async () => {
    let attempts = 0;
    let cancelled = false;
    vi.stubGlobal('fetch', async (_url:string, init:{signal:AbortSignal}) => {
      if (++attempts === 1) {
        await new Promise(resolve => setTimeout(resolve, 19_000));
        return Response.json({ code: 'SESSION' }, { status: 401 });
      }
      if (attempts === 2) {
        init.signal.addEventListener('abort', () => { cancelled = true; });
        return new Promise(() => {});
      }
      return Response.json({ status: 'ready' });
    });
    const body = { action: 'get', id: '72000000-0000-4000-8000-000000000041' };
    const pending = assert.rejects(inspectionApi(owner, body), { message: 'TIMEOUT' });
    await vi.advanceTimersByTimeAsync(30_001);
    await pending;
    assert.equal(cancelled, true);
    assert.deepEqual(await inspectionApi(owner, body), { status: 'ready' });
    assert.equal(attempts, 3);
    assert.deepEqual(removed, []);
  });

  it('rechecks a missing session once, never sends anonymously or retries a different identity', async () => {
    const a = saved(35, 'ai');
    let calls = 0;
    readSession = () => { calls++; return null; };
    await flushRecordings(owner, a.id);
    assert.equal(calls, 2);
    assert.equal(transferState(a.id)?.reason, 'network');
    readSession = () => { calls++; return org; };
    await flushRecordings(owner, a.id);
    assert.equal(calls, 3);
    assert.equal(transferState(a.id)?.reason, 'session');
    assert.deepEqual(starts, []);
    assert.deepEqual(removed, []);
    readSession = () => ++calls === 4 ? null : user;
    await flushRecordings(owner, a.id);
    assert.deepEqual(starts, [{ id: a.id, allowAI: true }]);
    assert.deepEqual(removed, [a.path]);
  });

  it('uses only explicit, valid resume receipts and confirms old server replies normally', async () => {
    const good = saved(36, 'ai'), wrong = saved(37), pending = saved(38), legacy = saved(39);
    startReply = id => id === legacy.id ? { id, status: 'ready' } : {
      id: id === wrong.id ? good.id : id, confirmed: true, status: id === pending.id ? 'uploading' : 'review',
    };
    await flushRecordings(owner);
    assert.deepEqual(puts, []);
    assert.deepEqual(confirms, [legacy.id]);
    assert.deepEqual(removed, [good.path, legacy.path]);
    assert.ok(files.has(wrong.path + 'video') && files.has(pending.path + 'send'));
  });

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
