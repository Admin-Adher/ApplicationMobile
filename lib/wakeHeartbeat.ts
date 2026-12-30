// One listener for the app's Supabase client. A previous heartbeat, a
// connected flag or an HTTP response cannot prove the socket survived sleep.
type Socket = {
  isConnected(): boolean;
  readonly pendingHeartbeatRef?: string | null;
  sendHeartbeat?(): Promise<unknown>;
};

export function createWakeHeartbeat(timeoutMs = 1200) {
  type Check = {
    sent: boolean;
    finish: (ok: boolean) => void;
    cancel: () => void;
  };
  let pending: Check | undefined;
  function heartbeat(status: string) {
    const test = pending;
    if (!test) return;
    if (status === 'sent' && !test.sent) { test.sent = true; return; }
    test.finish(test.sent && status === 'ok');
  }

  // This method never waits. All authorized HTTP reads still proceed, and
  // a missed acknowledgement falls back to the existing reconnect path.
  function check(socket: Socket, current: () => boolean, restart: () => void,
    resolve?: (confirmed: boolean) => void) {
    pending?.cancel();
    let confirmed = false;
    const healthy = () => confirmed && current();
    if (!current()) { resolve?.(false); return healthy; }
    try {
      if (!socket.isConnected() || typeof socket.sendHeartbeat !== 'function' ||
        socket.pendingHeartbeatRef !== null) {
        resolve?.(false);
        restart();
        return healthy;
      }
    } catch { resolve?.(false); restart(); return healthy; }
    const timer = setTimeout(() => finish(false), timeoutMs);
    function clear() {
      if (pending !== job) return;
      clearTimeout(timer);
      pending = undefined;
    }
    function finish(ok: boolean) {
      if (pending !== job) return;
      clear();
      if (!current()) { resolve?.(false); return; }
      try { confirmed = ok && socket.isConnected(); } catch { confirmed = false; }
      resolve?.(confirmed);
      if (!confirmed) restart();
    }
    const job = { sent:false, finish, cancel: () => { clear(); resolve?.(false); } };
    pending = job;
    try { void Promise.resolve(socket.sendHeartbeat()).catch(() => finish(false)); }
    catch { finish(false); }
    return healthy;
  }
  return { heartbeat, check, cancel: () => pending?.cancel() };
}

export const wakeHeartbeat = createWakeHeartbeat();
