// The same two read-only PDF.js resources are used by every native viewer.
// Cache only a complete pair. The document, credentials, permissions, pins
// and annotations stay in the individual WebView and never enter this helper.
export function reusePdfRuntime<T>(encode: (source: string | null, worker: string | null) => T) {
  let last: { source: string; worker: string; value: T } | undefined;
  return (source: string | null, worker: string | null) => {
    if (!source || !worker) return encode(source, worker);
    if (last && last.source === source && last.worker === worker) return last.value;
    const value = encode(source, worker);
    last = { source, worker, value };
    return value;
  };
}
