import { isVisibleReadDenied } from '../../lib/visibleSync';
import type { AuthScopedLoadLease } from './auth-load-guard';
import { pendingForegroundRead } from './plan-read-priority';
import type { createWorkspaceVisibleSync } from './workspace-visible-sync';

type Lists = ReturnType<typeof createWorkspaceVisibleSync>;
type Profile = Parameters<Lists['read']>[1];
type Rows = Awaited<ReturnType<Lists['read']>>;

// Keep the same scoped reader and revision tokens as the completed workspace
// load. A newer load, including an account change, aborts this watcher too.
export function watchPlanLists(
  lists: Lists, profile: Profile, userId: string, parent: AuthScopedLoadLease,
  callbacks: {
    current: () => boolean;
    publish: (reserves: Rows, plans: Rows) => void;
    denied: () => void;
  },
) {
  if (!lists.delegates(profile) || profile.id !== userId || profile.role === 'magasinier' ||
      parent.signal.aborted || !parent.isCurrent()) return null;
  const controller = new AbortController();
  const current = () => !controller.signal.aborted && parent.isCurrent() && callbacks.current();
  const lease = { signal: controller.signal, isCurrent: current, cancel: () => controller.abort() };
  const available = () => current() && !document.hidden && navigator.onLine;
  let running: Promise<void> | undefined;
  let lastRead = Date.now();
  let dirty = false;

  async function read(table: 'site_plans' | 'reserves') {
    try {
      return await lists.read(table, profile, userId, lease, {order:'created_at'},
        async () => { throw Error('Lecture hors périmètre.'); }, () => {});
    } catch (error) {
      // A transport failure on the other list must never mask a refusal.
      if (current() && isVisibleReadDenied(error)) {
        stop();
        lists.reset();
        callbacks.denied();
      }
      return null;
    }
  }
  async function run() {
    while (available()) {
      await pendingForegroundRead();
      if (!available()) return;
      lastRead = Date.now();
      dirty = false;
      const [reserves,plans] = await Promise.all([read('reserves'),read('site_plans')]);
      if (!current()) return;
      // A command published during this read needs a newer pair of responses.
      if (dirty) continue;
      if (reserves && plans) callbacks.publish(reserves,plans);
      return;
    }
  }
  function refresh() {
    dirty = true;
    return running ??= run().finally(() => { running = undefined; });
  }
  function wake() {
    if (!running && available() && (dirty || Date.now() - lastRead >= 5000)) void refresh();
  }
  const timer = window.setInterval(wake,60_000);
  window.addEventListener('focus',wake);
  window.addEventListener('online',wake);
  document.addEventListener('visibilitychange',wake);
  parent.signal.addEventListener('abort',stop,{once:true});
  function stop() {
    lease.cancel();
    window.clearInterval(timer);
    window.removeEventListener('focus',wake);
    window.removeEventListener('online',wake);
    document.removeEventListener('visibilitychange',wake);
    parent.signal.removeEventListener('abort',stop);
  }
  return {refresh,stop};
}

// Unchanged rows must not remount the PDF reader or discard local UI state.
export function samePlanRows(previous: Rows, next: Rows) {
  return previous.length === next.length && previous.every((row,i) =>
    row === next[i] || (row.id === next[i].id && JSON.stringify(row) === JSON.stringify(next[i])));
}
