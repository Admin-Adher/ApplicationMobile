// The channel hooks and NetworkContext may receive one native foreground
// event in either order. Only share its handshake within that dispatch.
// Data reconciliation, permissions and queue processing never wait on it.
type Socket = { getChannels(): { readonly state: string; readonly topic: string }[] };
const expected = ['rq-reserves-v2-', 'rq-site-tables-v1-', 'rq-profiles-v2-',
  'messages-realtime-v2-', 'channels-realtime-v2-'];
const offered = new WeakMap<object, Promise<boolean>>();

export function offerWakeSubscriptions(owner: {id: string}, socket: Socket, timeoutMs = 2200) {
  let settle!: (ok: boolean) => void;
  const shared = new Promise<boolean>(resolve => { settle = resolve; });
  offered.set(owner, shared);
  void Promise.resolve().then(() => {
    if (offered.get(owner) === shared) offered.delete(owner);
  });
  const timer = setTimeout(() => settle(false), timeoutMs);
  function joined() {
    try {
      const channels = socket.getChannels().slice();
      if (channels.every(c => c.state === 'joined') &&
          expected.every(prefix => channels.some(c => c.topic === 'realtime:' + prefix + owner.id))) {
        return channels;
      }
    } catch { /* Recreate subscriptions when their status cannot be established. */ }
  }
  const before = joined();
  return (confirmed: boolean) => {
    clearTimeout(timer);
    const after = confirmed && before ? joined() : undefined;
    settle(!!before && !!after && before.length === after.length &&
      before.every(channel => after.includes(channel)));
  };
}

// A background transition, a change of identity or unmount retires a
// pending callback. A missing offer or a failed check always re-subscribes.
export function wakeSubscriptionRecovery(rejoin: () => void) {
  let generation = 0;
  function cancel() { generation++; }
  function resume(owner?: object | null) {
    const current = ++generation;
    if (!owner) { rejoin(); return; }
    const result = offered.get(owner) ?? Promise.resolve().then(() => offered.get(owner) ?? false);
    void result.then(kept => {
      if (generation === current && !kept) rejoin();
    });
  }
  return { resume, cancel };
}
