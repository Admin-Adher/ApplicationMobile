// Coordinate the two automatic sources per process, one transfer at a time.
// A job occupies the slot for one request only. An account switch cancels
// queued work on the next validity check. No signed links or results are kept.
export function createOfflinePlanTransfers() {
  let tail = Promise.resolve();
  return function schedule<T>(current: () => Promise<boolean>, transfer: () => Promise<T>) {
    const task = tail.then(async () => {
      if (!(await current())) throw new Error('Cancelled automatic plan transfer');
      return transfer();
    });
    tail = task.then(() => undefined, () => undefined);
    return task;
  };
}

export const offlinePlanTransfer = createOfflinePlanTransfers();
