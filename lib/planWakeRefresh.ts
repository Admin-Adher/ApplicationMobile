import { planBackgroundRefresh } from './planReadPriority';

// Only speculative native foreground reads use this queue. A reconnect
// may share a pending read, never one already sent before the socket joined.
export function planWakeRefresh() {
  let pending: { run: () => void } | undefined;
  let generation = 0;
  const refresh = planBackgroundRefresh(() => {
    const job = pending;
    pending = undefined;
    job?.run();
  });
  function request(run: () => void) {
    if (pending) return;
    const job = pending = { run };
    // A picker's active listener can run after the messaging listener.
    void Promise.resolve().then(() => { if (pending === job) refresh.request(); });
  }
  function cancel() {
    pending = undefined;
    refresh.cancel();
  }
  function current() {
    const stamp = generation;
    return () => generation === stamp;
  }
  function retire() { generation++; cancel(); }
  return { request, cancel, current, retire, pending: () => !!pending };
}
