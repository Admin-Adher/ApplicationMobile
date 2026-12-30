// AppContext and NetworkContext listen to the same native "active" event.
// Only pair callbacks from that single dispatch and the same user object.
// Nothing is retained for a later event, even if a read is still running.
const dispatched = new WeakMap<object, Promise<boolean>>();

export function offerAndroidWake(owner: object, maxProbeMs = 1200) {
  let settle!: (ok: boolean | Promise<boolean>) => void;
  const shared = new Promise<boolean>(resolve => { settle = resolve; });
  dispatched.set(owner, shared);
  void Promise.resolve().then(() => {
    if (dispatched.get(owner) === shared) dispatched.delete(owner);
  });

  // A slow auth probe must never prevent the independent app refresh.
  const timer = setTimeout(() => settle(false), maxProbeMs);
  return (read?: Promise<boolean>) => {
    clearTimeout(timer);
    settle(read ? read.catch(() => false) : false);
  };
}

export function joinAndroidWake(owner: object): Promise<boolean> {
  // React Native may call either listener first.
  return dispatched.get(owner) ?? Promise.resolve().then(() => dispatched.get(owner) ?? false);
}
