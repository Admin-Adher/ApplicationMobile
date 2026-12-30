// Only background work waits. Do not pause a transfer in flight,
// a manual download, an upload, or an active viewer's fallback download.
type ReadWindow = {
  readers:number;
  startTransfer:()=>void;
  done:Promise<void>;
  release:()=>void;
};
let current:ReadWindow | undefined;

export function pendingPlanRead():Promise<void> | undefined {
  return current?.done;
}

export function startPlanRead() {
  return reserve(true);
}

function reserve(transfer:boolean) {
  if (!current) {
    let finish!:()=>void;
    const done = new Promise<void>(resolve => { finish=resolve; });
    let timer: ReturnType<typeof setTimeout>;
    let started = false;
    // The first actual transfer has its own five seconds. A second read
    // in the same group cannot keep resetting the deadline.
    const window:ReadWindow = {readers:0,done,startTransfer:()=>{
      if (started) return;
      clearTimeout(timer);
      timer=setTimeout(window.release,5000);
      started=true;
    },release:()=>{
      if (current !== window) return;
      clearTimeout(timer);
      current=undefined;
      finish();
    }};
    // Hard limit when two pickers overlap and neither ever starts a read.
    timer=setTimeout(window.release,1800);
    current=window;
  }
  const group=current;
  if (transfer) group.startTransfer();
  group.readers++;
  let ended=false;
  return () => {
    if (ended) return;
    ended=true;
    if (--group.readers===0) group.release();
  };
}

// A reconnect burst needs one reconciliation after the current reader group.
// Never chain waits to a new group or delay a direct change notification.
export function planBackgroundRefresh(run: () => void) {
  let queued: Promise<void> | undefined;
  function cancel() { queued = undefined; }
  function request() {
    if (queued) return;
    const reader = pendingPlanRead();
    if (!reader) { run(); return; }
    queued = reader;
    void reader.then(() => {
      if (queued !== reader) return;
      queued = undefined;
      run();
    });
  }
  return { request, cancel };
}

// A short handoff from the picker to the second drawing. Selection time
// never consumes the actual transfer window or starts a download itself.
export function beginPlanChoice() {
  const end = reserve(false);
  const timer = setTimeout(end, 1800);
  return () => { clearTimeout(timer); end(); };
}

// One instance per project effect. Keep existing transfers running, but
// recheck both the live account and the effect before each new operation.
export function planWarmup(owner: string, currentOwner: () => string | null) {
  let cancelled = false;
  function cancel() { cancelled = true; }
  function active() { return !cancelled && currentOwner() === owner; }

  async function run(work: () => Promise<unknown>) {
    // Let the parent auth effect set the current media owner on first mount.
    await Promise.resolve();
    if (!active()) return;
    const reader = pendingPlanRead();
    if (reader) await reader;
    if (active()) await work();
  }
  return { cancel, active, run, get cancelled() { return cancelled; } };
}

// A picker can still be open when Android/iOS restores the app. Its original
// choice timer may have expired (or been frozen) in the background. Discard
// that lease and grant the same bounded handoff on a real foreground edge.
// Never initiate a transfer, cancel a transfer or extend a live read here.
export function observePlanChoice(
  listen: (onState: (state: string) => void) => { remove(): void },
  startNow = false,
) {
  let end = startNow ? beginPlanChoice() : undefined;
  let away = false;
  let closed = false;
  const sub = listen(state => {
    if (closed) return;
    if (state === 'inactive' || state === 'background') {
      away = true;
      end?.();
      end = undefined;
    } else if (away && state === 'active') {
      away = false;
      end = beginPlanChoice();
    }
  });
  return () => { closed = true; sub.remove(); end?.(); };
}
