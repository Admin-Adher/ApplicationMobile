// Group the Android subscriptions, never their data or their row filters.
// Each table keeps its own callback. A server rejecting one binding must
// not take the other tables out of service.
type Binding<Channel> = {
  topic: string;
  attach(channel: Channel, isCurrent: () => boolean): void;
  status?(status: string): void;
  recover(): void;
};
type Socket<Channel> = {
  open(topic: string): Channel;
  join(channel: Channel, notify: (status: string) => void): void;
  close(channel: Channel): void;
};

export function subscribeTableGroup<Channel>(
  socket: Socket<Channel>, topic: string | undefined, bindings: Binding<Channel>[],
) {
  let active = true;
  let generation = 0;
  const live = new Set<Channel>();
  const retire = () => {
    generation++;
    const old = Array.from(live);
    live.clear();
    old.forEach(channel => socket.close(channel));
  };
  function individual(recover: boolean) {
    for (const binding of bindings) {
      if (!active) break;
      const channel = socket.open(binding.topic);
      live.add(channel);
      const current = () => active && live.has(channel);
      binding.attach(channel, current);
      let missed = recover;
      socket.join(channel, status => {
        if (!current()) return;
        binding.status?.(status);
        if (missed && status === 'SUBSCRIBED') {
          missed = false;
          binding.recover();
        }
      });
    }
  }

  if (!topic) {
    individual(false);
  } else {
    const group = socket.open(topic);
    live.add(group);
    const token = generation;
    const current = () => active && token === generation;
    for (const b of bindings) b.attach(group, current);
    socket.join(group, status => {
      if (!current()) return;
      for (const b of bindings) b.status?.(status);
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        // Do not re-enter Phoenix while it is dispatching the error.
        // On a recovered join, reconcile the gap once per table.
        void Promise.resolve().then(() => {
          if (!current()) return;
          retire();
          individual(true);
        });
      }
    });
  }
  return () => {
    if (!active) return;
    active = false;
    retire();
  };
}
