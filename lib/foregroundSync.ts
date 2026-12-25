// A pass-specific receipt, never a cache. Failed or superseded passes and
// concurrent writes must retain the wake handler's full recovery read.
export function completedQueueRefresh(input: {
  refreshed: boolean;
  current: boolean;
  sameUser: boolean;
  drained: boolean;
  conflicts: number;
  failures: number;
}) {
  return input.refreshed && input.current && input.sameUser && input.drained &&
    input.conflicts === 0 && input.failures === 0;
}

// A foreground wake may itself cause the offline → online transition.
// Share only that exact in-flight notification. No time-based suppression,
// no sharing between accounts, and no effect on a second real reconnect.
export function wakeRefreshOwner() {
  let pending: { owner: object; read: Promise<boolean> } | undefined;
  function reset() { pending = undefined; }
  function track(owner: object | null | undefined, read: Promise<boolean>) {
    if (!owner) { reset(); return; }
    const current = { owner, read };
    pending = current;
    const release = () => { if (pending === current) reset(); };
    void read.then(release, release);
  }
  function consume(owner: object | null | undefined, recover: () => void) {
    const shared = owner && pending?.owner === owner ? pending.read : undefined;
    reset();
    if (!shared) { recover(); return; }
    void shared.then(ok => { if (!ok) recover(); }, recover);
  }
  return { track, consume, reset };
}
