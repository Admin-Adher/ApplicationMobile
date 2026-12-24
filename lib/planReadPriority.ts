// Only the automatic offline queue waits. Do not pause a transfer in flight,
// a manual download, an upload, or an active viewer's fallback download.
type ReadWindow = {
  readers:number;
  done:Promise<void>;
  release:()=>void;
};
let current:ReadWindow | undefined;

export function pendingPlanRead():Promise<void> | undefined {
  return current?.done;
}

export function startPlanRead() {
  if (!current) {
    let finish!:()=>void;
    const done = new Promise<void>(resolve => { finish=resolve; });
    const window:ReadWindow = {readers:0,done,release:()=>{
      if (current !== window) return;
      clearTimeout(timer);
      current=undefined;
      finish();
    }};
    const timer=setTimeout(window.release,5000);
    current=window;
  }
  const group=current;
  group.readers++;
  let ended=false;
  return () => {
    if (ended) return;
    ended=true;
    if (--group.readers===0) group.release();
  };
}
