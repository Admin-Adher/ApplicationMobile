import { pendingForegroundRead, splitPreviewSync } from './plan-read-priority';

// Share only scheduling state. Overlapping grants have one deadline,
// including any further clicks while an expired grant is still in flight.
let splitGrants = 0;
let splitWait: Promise<void> | undefined;
let resumeRefresh: (() => void) | undefined;

export async function duringSplitGrant<T>(read: () => Promise<T>): Promise<T> {
  if (!splitGrants) {
    splitWait = new Promise<void>(resolve => {
      const resume = () => {
        clearTimeout(timer);
        splitWait = undefined;
        resumeRefresh = undefined;
        resolve();
      };
      // On the split preview a slow sheet-list refresh may finish before
      // the live checks do. Keep the next bulk RPC out of that interval.
      // Never cancel a running transfer or extend the first click's bound.
      const timer = setTimeout(resume, splitPreviewSync() ? 4000 : 2500);
      resumeRefresh = resume;
    });
  }
  splitGrants++;
  try { return await read(); }
  finally { if (--splitGrants === 0) resumeRefresh?.(); }
}

export type ProgressiveLoadLease = {
  isCurrent: () => boolean;
};

/**
 * Publishes one dataset as soon as it is ready while keeping the original
 * promise available for the final, consistent workspace snapshot.
 */
export function publishWhenCurrent<T>(
  promise: Promise<T>,
  lease: ProgressiveLoadLease,
  publish: (value: T) => void,
): Promise<T> {
  void promise.then(value => {
    if (lease.isCurrent()) publish(value);
  }, () => {
    // The caller awaits the original promise and owns final error handling.
  });
  return promise;
}

/** Limit database pressure; newly opened modules take the next free slot. */
export function createWorkspaceReadQueue(priority: (table: string) => number, concurrency = 4, plansReady = false, liveSync = false) {
  const splitSync = liveSync && splitPreviewSync();
  let running = 0;
  let slowUntil = 0;
  let essential = 0;
  let reserveReadStarted = false;
  let handoff: ReturnType<typeof setTimeout> | undefined;
  const pending: { table: string; run: () => void }[] = [];
  let waiting: Promise<void> | undefined;
  const pump = () => {
    // When Plans is already populated, even its dependencies are refreshes.
    // Avoid a burst before a click and let queued reads yield to the drawing.
    // A tab change calls pump() again and immediately restores normal capacity.
    const plans = priority('site_plans') >= 10;
    const refreshingPlans = plansReady && plans;
    // On reopening, refresh the three lightweight context lists first.
    // Otherwise an expensive full visible-list RPC can contend with the
    // live session and sheet checks on the first click. No extra timer,
    // request or cached authority. Keep plans ahead of reserves and never
    // change the ordering between different tab priorities.
    const rank = (table: string) => table === 'chantiers' ? 4 :
      table === 'companies' ? 3 : table === 'lots' ? 2 : table === 'site_plans' ? 1 : 0;
    pending.sort((a, b) => priority(b.table) - priority(a.table) ||
      (splitSync && refreshingPlans ? rank(b.table) - rank(a.table) : 0));
    if (!plans && handoff !== undefined) {
      clearTimeout(handoff);
      handoff = undefined;
    }
    // V2 keeps one real list transfer moving alongside the foreground
    // drawing. Existing transfers finish normally before dispatching more.
    const reading = liveSync && Boolean(pendingForegroundRead());
    while (running < (refreshingPlans || reading ? 1 : concurrency) && pending.length) {
      // A vacant slot is not spare capacity while opening Plans. Preserve
      // all four slots for its dependencies, including the full reserve
      // pagination. Let the mounted viewer request its media before filling
      // them with gallery, history and other unrelated tables.
      if (plans && !plansReady && priority(pending[0].table) <= 0 &&
          (essential > 0 || handoff !== undefined)) return;
      // On a cold split start the initial five lists have now finished.
      // Start a real secondary read immediately and keep one in progress,
      // without releasing four competing requests as the picker opens.
      if (splitSync && plans && running && priority(pending[0].table) <= 0) return;
      if (refreshingPlans || priority(pending[0].table) <= 0) {
        // Slow database responses can cause several secondary reads to
        // time out and retry together. Leave capacity for the PDF and pins
        // while the Plans tab is active. Navigation re-evaluates priorities.
        if (running && priority('site_plans') >= 10 && Date.now() < slowUntil) return;
        // Never interrupt the running transfer. Only the next live Plans
        // refresh waits for the short, bounded verification window.
        const idle = !liveSync ? pendingForegroundRead() : refreshingPlans ? splitWait : undefined;
        if (idle) {
          if (waiting !== idle) {
            waiting = idle;
            void idle.then(() => { waiting = undefined; pump(); });
          }
          return;
        }
      }
      running++;
      pending.shift()!.run();
    }
  };
  return {
    pump,
    run<T>(table: string, read: () => Promise<T>): Promise<T> {
      return new Promise((resolve, reject) => {
        pending.push({ table, run: () => {
          const started = Date.now();
          const needed = !plansReady && priority('site_plans') >= 10 && priority(table) >= 10;
          if (needed) {
            essential++;
            if (table === 'reserves') reserveReadStarted = true;
          }
          void read().then(resolve, reject).finally(() => {
            if (Date.now() - started >= 750) slowUntil = Date.now() + 10_000;
            running--;
            if (needed && --essential === 0 && reserveReadStarted && pending.length &&
                priority('site_plans') >= 10 && priority(pending[0].table) <= 0) {
              reserveReadStarted = false;
              if (!splitSync) handoff = setTimeout(() => { handoff = undefined; pump(); }, 1_000);
            }
            pump();
          });
        } });
        queueMicrotask(pump);
      });
    },
  };
}

const TABLES_BY_TAB: Record<string, string[]> = {
  dashboard: ['chantiers', 'reserves', 'companies', 'tasks', 'incidents', 'visites'],
  plans: ['chantiers', 'site_plans', 'reserves', 'companies', 'lots'],
  reserves: ['chantiers', 'reserves', 'companies'],
  admin: ['chantiers', 'profiles', 'companies', 'organizations'],
  inventory: ['chantiers', 'companies', 'inventory_products', 'inventory_movements'],
  messages: ['channels', 'messages', 'profiles', 'companies'],
  media: ['photos', 'documents', 'reserves'], documents: ['documents'],
  visites: ['visites', 'reserves', 'profiles', 'companies'], opr: ['oprs', 'reserves', 'companies'],
  planning: ['tasks', 'reserves', 'companies'], journal: ['journal_entries', 'companies'],
  pointage: ['time_entries', 'companies', 'profiles'], incidents: ['incidents', 'profiles'],
  equipes: ['companies', 'lots'], chantiers: ['chantiers', 'companies'],
  analytics: ['reserves', 'companies', 'lots'], checklists: ['checklists'],
  reglementaire: ['regulatory_docs'], rapports: ['reserves', 'companies', 'visites', 'oprs'],
};
export const workspaceTablesForTab = (tab: string): string[] => TABLES_BY_TAB[tab] ?? [];

export function sameWorkspaceAuthority(a: any, b: any): boolean {
  const permissions = (p: any) => Object.entries(p?.permissions_override ?? p?.permissionsOverride ?? {}).sort(([x], [y]) => x.localeCompare(y));
  return Boolean(a && b && a.id === b.id && a.organization_id === b.organization_id && a.role === b.role &&
    a.company_id === b.company_id && a.membership_status === b.membership_status &&
    JSON.stringify(permissions(a)) === JSON.stringify(permissions(b)));
}
