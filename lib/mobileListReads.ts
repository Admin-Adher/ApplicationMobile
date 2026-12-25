import { pendingPlanRead } from './planReadPriority';

// Limit simultaneous mobile list reads, including those triggered directly
// by query observers. Never pool credentials or responses. Writes, auth,
// single-record checks, RPCs and the interactive file API stay independent.
const core = new Set(['chantiers','site_plans','reserves']);
const secondary = new Set(['messages','channels','photos','companies','tasks','plans',
  'incidents','regulatory_docs','time_entries','documents','visites','lots','profiles']);

export function listKind(url:string,method:string,base?:string) {
  if (method !== 'GET' || !base || !url.startsWith(base + '/rest/v1/')) return;
  const path = url.slice((base + '/rest/v1/').length).split('?')[0];
  if (/[?&]id=eq\./.test(url)) return;
  if (core.has(path)) return 'core';
  if (secondary.has(path)) return 'other';
}

export function createListPool(reader = pendingPlanRead) {
  type Job = { start:()=>void; cancel:()=>void };
  let busy = 0;
  let consecutive = 0;
  const core:Job[] = [], other:Job[] = [];
  let waiting:Promise<void> | undefined;
  function pump() {
    // Preserve active transfers. While a drawing is loading, keep one
    // synchronization request running, leaving the other slot for the reader.
    const active = reader();
    if (active && active !== waiting && (core.length || other.length)) {
      waiting=active;
      void active.then(() => {
        if (waiting !== active) return;
        waiting=undefined;
        pump();
      });
    }
    const limit = active ? 1 : 2;
    while (busy < limit && (core.length || other.length)) {
      const first = core.length && (!other.length || consecutive < 3);
      consecutive = first ? consecutive+1 : 0;
      const job = (first ? core : other).shift()!;
      busy++;
      job.start();
    }
  }
  return function schedule<T>(kind:'core'|'other', signal:AbortSignal|undefined, run:()=>Promise<T>) {
    return new Promise<T>((resolve,reject) => {
      const jobs = kind === 'core' ? core : other;
      const cancel = () => {
        const i = jobs.indexOf(job);
        if (i<0) return;
        jobs.splice(i,1);
        signal?.removeEventListener('abort',cancel);
        const error = new Error('Cancelled list read');
        error.name = 'AbortError';
        reject(error);
      };
      const job:Job = { cancel, start:()=>{
        signal?.removeEventListener('abort',cancel);
        Promise.resolve().then(run).then(resolve,reject).finally(()=>{ busy--; pump(); });
      }};
      jobs.push(job);
      if (signal?.aborted) return cancel();
      signal?.addEventListener('abort',cancel,{once:true});
      pump();
    });
  };
}
