// A mounted viewer can already have all the bytes of this PDF. Work on
// those bytes while the reader requests fresh authorization. No pixels,
// page counts or metadata leave this job before byte identity is confirmed.
export function beginLocalPlanRead<Result, Frame>(
  source: () => Promise<Blob | undefined>,
  digest: (file: Blob) => Promise<string | undefined>,
  read: (file: Blob, signal: AbortSignal, frame: (value:Frame) => void) => Promise<Result>,
  signal: AbortSignal,
) {
  const control = new AbortController();
  const close = () => {
    control.abort();
    signal.removeEventListener('abort',close);
  };
  if (signal.aborted) close();
  else signal.addEventListener('abort',close,{once:true});
  let identity: Promise<string | undefined> | undefined;
  let size = 0;
  let saved: Frame | undefined;
  let recipient: ((value:Frame) => void) | undefined;
  const result = (async () => {
    if (control.signal.aborted) return;
    const file = await source();
    if (control.signal.aborted || !file?.size || file.size > 12 * 1024 * 1024) return;
    size = file.size;
    identity = digest(file).catch(() => undefined);
    return read(file,control.signal,value => {
      if (control.signal.aborted) return;
      if (recipient) recipient(value);
      else saved = value;
    });
  })().catch(() => undefined);
  return {
    close,
    // Called only with the freshly authorized download. Never wait for
    // the viewer to become ready if a normal read can already proceed.
    async use(file:Blob, verifiedDigest:string | undefined, show:(value:Frame)=>void) {
      if (control.signal.aborted || !identity || size!==file.size) return;
      const [local,remote] = await Promise.all([identity,verifiedDigest ?? digest(file).catch(()=>undefined)]);
      if (!remote || local!==remote || control.signal.aborted) return;
      recipient = show;
      if (saved !== undefined) show(saved);
      return result;
    },
  };
}
