type Socket = {
  disconnect(): Promise<unknown>;
  connectionState(): string;
  connect(): void;
};

// realtime-js 2.105.4 ignores connect() while closing. A voluntary close
// also disables Phoenix's reconnect timer. Finish that close first, outside
// the auth, HTTP and offline write paths. This never acknowledges a channel.
export function createAndroidRealtimeRestart() {
  let generation = 0;
  let disposed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let closing: { socket: Socket; done: Promise<void> } | undefined;

  function cancel() {
    generation++;
    if (retry !== undefined) clearTimeout(retry);
    retry = undefined;
  }

  // Capture before the asynchronous session check, not after it.
  function prepare() {
    cancel();
    const wake = generation;
    return (socket: Socket, current: () => boolean) => {
      const live = () => !disposed && wake === generation && current();
      if (!live()) return;

      // Another Android resume may supersede a wake during teardown. The
      // SDK would return 'ok' immediately for a second disconnect in flight.
      if (!closing || closing.socket !== socket) {
        let done: Promise<void>;
        try {
          done = socket.disconnect().then(() => undefined, () => undefined);
        } catch { done = Promise.resolve(); }
        const job = { socket, done };
        closing = job;
        void done.then(() => { if (closing === job) closing = undefined; });
      }

      function reconnect(attempt: number) {
        if (!live()) return;
        try {
          const state = socket.connectionState();
          // A channel may already have reopened the connection independently.
          if (state === 'closed') socket.connect();
          else if (state === 'closing' && attempt < 6) {
            // Handle a concurrent close initiated outside this wake handler.
            retry = setTimeout(() => reconnect(attempt + 1), 150 * (attempt + 1));
          }
        } catch { /* Leave normal subscription and reconnect recovery intact. */ }
      }
      void closing.done.then(() => reconnect(0));
    };
  }
  function dispose() { disposed = true; cancel(); }
  return { prepare, cancel, dispose };
}
