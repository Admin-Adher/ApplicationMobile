import { pendingForegroundRead } from './plan-read-priority';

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
export function createWorkspaceReadQueue(
  priority: (table: string) => number, concurrency = 4, plansReady = false, restoreDrawing = false,
) {
  let running = 0;
  let slowUntil = 0;
  let essential = 0;
  let nextOptional = 0;
  let pacing: ReturnType<typeof setTimeout> | undefined;
  let pacingBudget = 4_000;
  let reserveReadStarted = false;
  let handoff: ReturnType<typeof setTimeout> | undefined;
  const pending: { table: string; run: () => void }[] = [];
  let waiting: Promise<void> | undefined;
  // Give an explicit return to a drawing its two live identity reads first.
  // The actual PDF/3D grant starts in a React effect after both resolve.
  // Reserve pagination and unrelated data must not flood the same database.
  const liveTables = new Set(['chantiers', 'site_plans']);
  let starting = restoreDrawing && !plansReady;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let escape: ReturnType<typeof setTimeout> | undefined;
  const startedAt=Date.now();
  let expiredTurn: Promise<void> | undefined;
  function endStartup() {
    starting = false;
    clearTimeout(settle);
    clearTimeout(escape);
  }
  function mounted() {
    if (!starting) return;
    const active = pendingForegroundRead();
    if (active) {
      void active.then(mounted);
      return;
    }
    endStartup();
    pump();
  }
  function resumePending(){
    expiredTurn=pendingForegroundRead();
    // A stalled identity lookup or viewer must not release a burst of
    // optional reads at the deadline. Keep making progress one at a time.
    slowUntil=Date.now()+10_000;
    endStartup();
    pump();
  }
  const pump = () => {
    // When Plans is already populated, even its dependencies are refreshes.
    // Avoid a burst before a click and let queued reads yield to the drawing.
    // A tab change calls pump() again and immediately restores normal capacity.
    const plans = priority('site_plans') >= 10;
    if (starting && !plans) endStartup();
    if (!plans) {
      clearTimeout(pacing);
      pacing = undefined;
      nextOptional = 0;
    }
    pending.sort((a, b) => {
      if (starting && liveTables.has(a.table) !== liveTables.has(b.table)) return liveTables.has(a.table) ? -1 : 1;
      return priority(b.table) - priority(a.table);
    });
    const refreshingPlans = plansReady && plans;
    if (!plans && handoff !== undefined) {
      clearTimeout(handoff);
      handoff = undefined;
    }
    // On a cold restore, a fast first grant used to release four reads
    // at once, even if the user was already switching drawings. Keep the
    // two live identity reads parallel, then pace the rest while in Plans.
    const restoringPlans = plans && restoreDrawing && !starting;
    const capacity = refreshingPlans ? 1 : restoringPlans ? Math.min(2, concurrency) : concurrency;
    while (running < capacity && pending.length) {
      if (starting) {
        // A slow project list must not release every background request
        // just as the viewer finally starts checking the document.
        escape ??= setTimeout(resumePending,9000);
        if (!liveTables.has(pending[0].table)) {
          if (!liveTables.size) settle ??= setTimeout(mounted, 160);
          return;
        }
      }
      // A vacant slot is not spare capacity while opening Plans. Preserve
      // all four slots for its dependencies, including the full reserve
      // pagination. Let the mounted viewer request its media before filling
      // them with gallery, history and other unrelated tables.
      if (plans && !plansReady && priority(pending[0].table) <= 0 &&
          (essential > 0 || handoff !== undefined)) return;
      // A late mount or a new selection gets the same bounded pause for
      // remaining dependencies, even after a fast first response.
      if (refreshingPlans || restoringPlans || priority(pending[0].table) <= 0) {
        // Slow database responses can cause several secondary reads to
        // time out and retry together. Leave capacity for the PDF and pins
        // while the Plans tab is active. Navigation re-evaluates priorities.
        if (running && plans && Date.now() < slowUntil) return;
        const idle = pendingForegroundRead();
        if (idle && idle !== expiredTurn) {
          if (waiting !== idle) {
            waiting = idle;
            void idle.then(() => { waiting = undefined; pump(); });
          }
          return;
        }
      }
      // Once the drawing and its dependencies are available, a burst of
      // unrelated tables can still compete with the *next* plan opening.
      // Keep at most one optional table in flight in Plans. Space out fast
      // responses, but never slow down the active tab or a slow request.
      if (!starting && plans && priority(pending[0].table) <= 0) {
        if (running || pacing !== undefined) return;
        const delay = Math.min(nextOptional - Date.now(), pacingBudget);
        if (delay > 0) {
          pacingBudget -= delay;
          pacing = setTimeout(() => {
            pacing = undefined;
            pump(); // Check for a new selection, role or tab first.
          }, delay);
          return;
        }
        // A single pair left over from navigation is already serialized.
        // Only add a delay for a longer backlog, then pace it to the end.
        nextOptional = pending.length > 2 || (pending.length === 2 && nextOptional > 0)
          ? Date.now() + 300 : 0;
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
            if (starting) {
              if(liveTables.delete(table)&&!liveTables.size){
                clearTimeout(escape);
                escape=setTimeout(resumePending,Math.max(0,Math.min(4500,9000-(Date.now()-startedAt))));
              }
              if (!liveTables.size && !pending.length) endStartup();
            }
            if (Date.now() - started >= 750) slowUntil = Date.now() + 10_000;
            running--;
            // A restored reader already had its handoff before the reserves.
            if (needed && --essential === 0 && !restoreDrawing && reserveReadStarted && pending.length &&
                priority('site_plans') >= 10 && priority(pending[0].table) <= 0) {
              reserveReadStarted = false;
              handoff = setTimeout(() => { handoff = undefined; pump(); }, 1_000);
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
