// A worker is reserved for just one read. Preparing it requires no file,
// URL, credentials or application state. Ownership passes to the loading
// task on take(). Unused workers (image, cancellation, error) are closed.
export function prepareReaderWorker<T extends { promise: Promise<unknown>; destroy(): void }>(
  create: () => Promise<T>,
) {
  let closed = false;
  let worker: T | undefined;
  const ready = create().then(value => {
    void value.promise.catch(() => {
      if (worker === value) { worker = undefined; value.destroy(); }
    });
    if (closed) value.destroy();
    else worker = value;
  }).catch(() => undefined);
  return {
    async take() {
      await ready;
      const value = worker;
      worker = undefined;
      closed = true;
      return value;
    },
    close() {
      closed = true;
      const value = worker;
      worker = undefined;
      value?.destroy();
    },
  };
}
