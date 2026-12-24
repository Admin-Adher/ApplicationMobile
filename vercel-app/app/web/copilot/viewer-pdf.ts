type Source = () => Promise<Blob | undefined>;

// The viewer can finish painting while the reader is still authorizing its
// own download. Accept only the mounted viewer's existing, guarded callback.
// Never fetch or retain a PDF here. A fresh, byte-identical download is
// still required before the reader may adopt the work.
export function viewerPdf() {
  let read: Source | undefined;
  let wake: (() => void) | undefined;
  function update(source?: Source) {
    read = source;
    if (source) wake?.();
  }
  function clear() {
    read = undefined;
    wake?.();
  }
  async function currentPdf() {
    if (!read) {
      wake?.();
      await new Promise<void>(resolve => {
        wake = () => {
          clearTimeout(timer);
          wake = undefined;
          resolve();
        };
        const timer = setTimeout(wake, 6_000);
      });
    }
    return read?.();
  }
  return {update, clear, currentPdf};
}
