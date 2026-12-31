import { foregroundRead, pendingForegroundRead } from '../../../lib/plan-read-priority';
import { currentSheet } from '../workspace-location';
import { splitPdf, type SplitPdfOptions } from './split-pdf';

// Only the issue data may lag behind the reader. A saved location or an
// offline snapshot is never evidence that this user can open this drawing.
export function canReadPlanDuringSync({
  liveKey, ownerKey, required, loaded, failed, plan, projects,
}: {
  liveKey: string | null;
  ownerKey: string | null;
  required: readonly string[];
  loaded: readonly string[];
  failed: readonly string[];
  plan: (NonNullable<Parameters<typeof currentSheet>[0]> & {
    file_type?: string; uri?: string | null; url?: string | null;
  }) | null;
  projects: readonly {id: string; deleted_at?: unknown}[];
}) {
  if (!ownerKey || liveKey !== ownerKey || !plan?.id || !currentSheet(plan) ||
      plan.file_type !== 'pdf' || !String(plan.uri ?? plan.url ?? '').trim()) return false;
  const projectId = plan.chantier_id ?? plan.chantierId;
  return !!projectId && projects.some(row => row.id === projectId && !row.deleted_at)
    && loaded.includes('chantiers') && loaded.includes('site_plans')
    && !failed.includes('profiles') && required.every(table => !failed.includes(table) &&
      (loaded.includes(table) || ['reserves', 'companies', 'lots'].includes(table)));
}

// One public worker per reader. No URL, document bytes or grant enter this
// path. The existing split reader already owns a worker and does not use it.
export function preparePlanWorker(load: () => SplitPdfOptions['module']) {
  let pending: ReturnType<typeof splitPdf> | undefined;
  let release: (() => void) | undefined;
  return {
    start() {
      if (pending) return;
      pending = splitPdf({ module: load() });
      // Bridge the interval between a resolved grant and the render effect.
      // Otherwise pending photo batches can all start ahead of the PDF.
      release = reserveTurn(5_000);
    },
    takeWorker() {
      const current = pending;
      pending = undefined;
      release?.();
      return current?.takeWorker();
    },
    close() {
      pending?.close();
      pending = undefined;
      release?.();
    },
  };
}

// Keep background sync pages and thumbnail grants away from a quick
// selection. No document is read by this timer. A long search must not
// starve the rest of the workspace.
const windowMs = 1500;

function reserveTurn(duration: number) {
  let release!: () => void;
  void foregroundRead(() => new Promise<void>(resolve => { release = resolve; }));
  const timer = setTimeout(release, duration);
  return () => { clearTimeout(timer); release(); };
}

export function beginPlanChoice() {
  let release: (() => void) | undefined;
  let started = 0, last = 0, closed = false;
  function refresh() {
    if (closed) return;
    const now = Date.now();
    // A long pause starts a new search. Continuous typing, on the other
    // hand, must yield after 4.5 s even if the dialog remains open.
    if (!release || now - last >= windowMs) started = now;
    last = now;
    const remaining = 3 * windowMs - (now - started);
    if (remaining <= 0) return;
    // Join the current turn *before* releasing the previous hold. Already
    // waiting rows keep the same promise across a burst of input changes.
    const previous = release;
    release = reserveTurn(Math.min(windowMs, remaining));
    previous?.();
  }
  refresh();
  return Object.assign(() => { closed = true; release?.(); }, { refresh });
}

// Rows can enter and leave the viewport many times during filtering. A
// thumbnail in a running background batch cannot be promoted on click.
export function stableThumbnail(show: (visible: boolean) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = true;
  let revision = 0;
  return {
    update(visible: boolean) {
      if (!active) return;
      clearTimeout(timer);
      const current = ++revision;
      if (!visible) show(false);
      else timer = setTimeout(() => {
        // Even a cached grant can launch a new worker and a full PDF
        // transfer. Wait for the bounded foreground turn before mounting it.
        const reveal = () => { if (active && current === revision) show(true); };
        const waiting = pendingForegroundRead();
        if (waiting) void waiting.then(reveal);
        else reveal();
      }, windowMs);
    },
    close() { active = false; clearTimeout(timer); },
  };
}
