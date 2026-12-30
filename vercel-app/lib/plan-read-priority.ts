// Scheduling only. Never share credentials, results or work across requests.
// A burst of fast plan switches must not indefinitely starve other modules.
let inFlight = 0;
let idle: Promise<void> | undefined;
let release: (() => void) | undefined;

export function foregroundRead<T>(request: () => Promise<T>): Promise<T> {
  if (!inFlight) {
    idle = new Promise<void>(resolve => {
      const wake = () => {
        clearTimeout(timer);
        idle = undefined;
        release = undefined;
        resolve();
      };
      const timer = setTimeout(wake, 8_000);
      release = wake;
    });
  }
  inFlight++;
  return (async () => {
    try { return await request(); }
    finally { if (--inFlight === 0) release?.(); }
  })();
}

export function pendingForegroundRead() { return idle; }

// Scheduling only. Independent of instrumentation, token, site and revision.
// Standalone bundles and all other deployments retain the normal queue.
export function splitPreviewSync() {
  if (typeof window === 'undefined') return false;
  try {
    return process.env.NEXT_PUBLIC_VERCEL_ENV === 'preview' &&
      process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_REF === 'perf/mobile-drawing-refresh-pressure' &&
      new URLSearchParams(window.location.search).get('choose') === 'split';
  } catch { return false; }
}

// Keep the gap between a drawing and the next tap free of speculative
// requests. Joining the existing foreground burst keeps its 8 s ceiling.
// Only scheduling state is shared, never a document or its authorization.
let displayed = 0;
// A hidden empty video catalog has no consumer while the modal covers
// the workspace. Lifetime is independent of the bounded sync pause.
let readers = 0;
const onDismiss = new Set<() => void>();
export function beginReaderTurn() {
  readers++;
  let closed = false;
  let settled = false;
  let visible = false;
  let release!: () => void;
  void foregroundRead(() => new Promise<void>(resolve => { release = resolve; }));
  const expire = () => {
    settled = true;
    clearTimeout(timer);
    release();
  };
  let timer = setTimeout(expire, 8_000);
  return {
    ready() {
      if (visible || closed) return;
      visible = true;
      displayed++;
      if (settled) return;
      clearTimeout(timer);
      timer = setTimeout(expire, 2_500);
    },
    close() {
      if (closed) return;
      closed = true;
      if (visible) { displayed--; visible = false; }
      if (--readers === 0) for (const resume of [...onDismiss]) resume();
      expire();
    },
  };
}

function pause(signal: AbortSignal | undefined, ms: number, done?: Promise<void>) {
  return new Promise<void>(resolve => {
    const resume = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', resume);
      resolve();
    };
    const timer = setTimeout(resume, ms);
    signal?.addEventListener('abort', resume, { once:true });
    void done?.then(resume);
  });
}

// Budget is cumulative for one table. A second drawing should be able
// to use the time left after the first drawing returned quickly.
export async function yieldWorkspacePage(spent: number, signal?: AbortSignal) {
  const available = (displayed ? 8_000 : 4_000) - spent;
  const wait = pendingForegroundRead();
  if (!wait || available <= 0) return spent;
  signal?.throwIfAborted();
  const start = Date.now();
  await pause(signal, available, wait);
  signal?.throwIfAborted();
  return spent + Math.max(0, Date.now() - start);
}

// A plan can be replaced while its initial empty video catalog is waiting.
// Local captures and explicit video operations must never enter this queue.
export async function waitForInspectionCatalog(signal: AbortSignal, hasLocal: boolean) {
  if (signal.aborted || hasLocal) return;
  await pause(signal, 600);
  while (readers && !signal.aborted) {
    await new Promise<void>(resolve => {
      const wake = () => {
        signal.removeEventListener('abort',wake);
        onDismiss.delete(wake);
        resolve();
      };
      onDismiss.add(wake);
      signal.addEventListener('abort',wake,{once:true});
    });
  }
  const wait = pendingForegroundRead();
  if (!signal.aborted && wait) await pause(signal, 8_000, wait);
}
