// The channel hooks and NetworkContext may receive one native foreground
// event in either order. Only share its handshake within that dispatch.
// Data reconciliation, permissions and queue processing never wait on it.
type Socket = { getChannels(): { readonly state: string; readonly topic: string }[] };
type Proof = (prefixes?: readonly string[]) => boolean;
const expected = ['rq-reserves-v2-', 'rq-site-tables-v1-', 'rq-profiles-v2-',
  'messages-realtime-v2-', 'channels-realtime-v2-'];
const offered = new WeakMap<object, Promise<Proof>>();
const missed: Proof = () => false;

// SDK channels are mutable. Freeze their observed state and topic while
// retaining object identity for the comparison across the heartbeat.
function snapshot(socket: Socket) {
  try {
    return socket.getChannels().map(channel => ({
      channel, topic:channel.topic, joined:channel.state === 'joined',
    }));
  } catch { return undefined; }
}

export function offerWakeSubscriptions(owner: {id: string}, socket: Socket, timeoutMs = 2200) {
  const id = owner.id;
  let settle!: (proof: Proof) => void;
  const shared = new Promise<Proof>(resolve => { settle = resolve; });
  offered.set(owner, shared);
  void Promise.resolve().then(() => {
    if (offered.get(owner) === shared) offered.delete(owner);
  });
  const timer = setTimeout(() => settle(missed), timeoutMs);
  const before = snapshot(socket);
  return (confirmed: boolean) => {
    clearTimeout(timer);
    const after = confirmed && before ? snapshot(socket) : undefined;
    if (!before || !after || owner.id !== id) { settle(missed); return; }
    settle(prefixes => {
      if (!prefixes) {
        // Preserve the original whole-socket check for unscoped callers.
        return before.length === after.length &&
          [before,after].every(list => list.every(c => c.joined) &&
            expected.every(prefix => list.some(c => c.topic === 'realtime:' + prefix + id))) &&
          before.every(c => after.some(other => other.channel === c.channel));
      }
      // Only the owner of the affected hook should recreate its channels.
      // An absent or ambiguous topic cannot certify a working subscription.
      return !!id && prefixes.length > 0 && prefixes.every(prefix => {
        const name = 'realtime:' + prefix + id;
        const a = before.filter(c => c.topic === name);
        const b = after.filter(c => c.topic === name);
        return !!prefix && a.length === 1 && b.length === 1 &&
          a[0].joined && b[0].joined && a[0].channel === b[0].channel;
      });
    });
  };
}

// A background transition, a change of identity or unmount retires a
// pending callback. A missing offer or a failed check always re-subscribes.
export function wakeSubscriptionRecovery(rejoin: () => void, prefixes?: readonly string[]) {
  const group = prefixes?.slice();
  let generation = 0;
  function cancel() { generation++; }
  function resume(owner?: object | null) {
    const current = ++generation;
    if (!owner) { rejoin(); return; }
    const result = offered.get(owner) ?? Promise.resolve().then(() => offered.get(owner) ?? missed);
    void result.then(check => {
      const kept = check(group);
      if (generation === current && !kept) rejoin();
    });
  }
  return { resume, cancel };
}
