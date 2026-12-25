import type { InspectionSummary, LocalRecording } from './videoInspection';

// Polls, foreground events and manual refreshes may overlap a slow request.
// Only a notification that the data changed needs a trailing read.
export function createInspectionReload(read: (current: () => boolean) => Promise<void>) {
  let active: Promise<void> | null = null;
  let again = false;
  function run(changed = false): Promise<void> {
    if (active) {
      if (changed) again = true;
      return active;
    }
    const current = (): boolean => active === work;
    const work: Promise<void> = Promise.resolve().then(async () => {
      try {
        while (current()) {
          again = false;
          await read(current);
          if (!again) return;
        }
      } finally {
        if (current()) active = null;
      }
    });
    active = work;
    return work;
  }
  return { run, cancel() { active = null; again = false; } };
}

// Rendering a received recording never acknowledges or removes its local file.
// Only the queue may do that after the server confirms the exact recording.
export function inspectionRows(owner: string, planId: string, local: LocalRecording[], remote: InspectionSummary[]) {
  const saved = local.filter(row => row.owner === owner && row.start.planId === planId);
  const localIds = new Set(saved.map(row => row.start.id));
  const visible = remote.filter(row => row.planId === planId && (row.status !== 'uploading' || !localIds.has(row.id)));
  const received = new Set(visible.filter(row => row.status !== 'uploading').map(row => row.id));
  const copies = new Set(saved.filter(row => row.queued && received.has(row.start.id)).map(row => row.start.id));
  return { local: saved.filter(row => !copies.has(row.start.id)), remote: visible, copies };
}

// Only the first hidden probe may wait. A live or restored permission must
// be rechecked immediately. A later plan cannot inherit this timer.
export function deferInspectionProbe(run: () => void, pending: () => Promise<void> | undefined) {
  let active = true;
  function cancel() {
    active = false;
    clearTimeout(timer);
  }
  function flush() {
    if (!active) return;
    cancel();
    run();
  }
  const timer = setTimeout(() => {
    const reader = pending();
    if (reader) void reader.then(flush);
    else flush();
  }, 250);
  return { flush, cancel };
}
