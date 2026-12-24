// Scheduling only. Never share credentials, results or work across requests.
// A burst of fast plan switches must not indefinitely starve other modules.
let inFlight = 0;
let idle: Promise<void> | undefined;
let release: (() => void) | undefined;

export function foregroundRead<T>(request: () => Promise<T>): Promise<T> {
  if (!inFlight) {
    idle = new Promise<void>(resolve => {
      const wake = () => {
        clearTimeout(timer);
        idle = undefined;
        release = undefined;
        resolve();
      };
      const timer = setTimeout(wake, 8_000);
      release = wake;
    });
  }
  inFlight++;
  return (async () => {
    try { return await request(); }
    finally { if (--inFlight === 0) release?.(); }
  })();
}

export function pendingForegroundRead() { return idle; }
