import { pendingPlanRead } from './planReadPriority';

// Limit simultaneous mobile list reads, including those triggered directly
// by query observers. Writes, auth, single-record checks, interactive RPCs
// and the file API stay independent. No stored responses or shared credentials.
const core = new Set(['chantiers','site_plans','reserves']);
const secondary = new Set(['messages','channels','photos','companies','tasks','plans',
  'incidents','regulatory_docs','time_entries','documents','visites','lots','profiles']);
const additional = new Set(['channel_members','oprs','inventory_products','inventory_movements']);

export function listKind(url:string,method:string,base?:string, nativeV2 = false) {
  if (!base || !url.startsWith(base + '/rest/v1/')) return;
  const path = url.slice((base + '/rest/v1/').length).split('?')[0];
  // Only this read-only RPC joins the sync queue. Reader, writes and auth
  // never wait for the queue, including other RPCs that happen to use POST.
  if (nativeV2 && method === 'POST' && path === 'rpc/mobile_sync_visible_v2') return 'core';
  if (method !== 'GET') return;
  if (/[?&]id=eq\./.test(url)) return;
  if (core.has(path)) return 'core';
  if (secondary.has(path) || (nativeV2 && additional.has(path))) return 'other';
}

// A relay can bind requests to an opaque, non-JWT credential. This is a
// scheduling decision only. It never authenticates, refreshes or replaces
// a token. Keep list concurrency bounded even when claims cannot be decoded.
export function queueOpaqueList(header:string | null, publicKey?:string) {
  return !!publicKey && !!header && /^Bearer [A-Za-z0-9_~-]{32,512}$/.test(header) &&
    header !== 'Bearer ' + publicKey;
}

export function createListPool(reader = pendingPlanRead, single = false) {
  type Job = { start:()=>void; cancel:()=>void };
  let busy = 0;
  let consecutive = 0;
  const core:Job[] = [], other:Job[] = [];
  let waiting:Promise<void> | undefined;
  function pump() {
    // Preserve active transfers. While a drawing is loading, keep one
    // synchronization request running, leaving the other slot for the reader.
    const active = single ? undefined : reader();
    if (active && active !== waiting && (core.length || other.length)) {
      waiting=active;
      void active.then(() => {
        if (waiting !== active) return;
        waiting=undefined;
        pump();
      });
    }
    const limit = single || active ? 1 : 2;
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
        Promise.resolve().then(() => {
          if (single && signal?.aborted) {
            const error = new Error('Cancelled list read');
            error.name = 'AbortError';
            throw error;
          }
          return run();
        }).then(resolve,reject).finally(()=>{ busy--; pump(); });
      }};
      jobs.push(job);
      if (signal?.aborted) return cancel();
      signal?.addEventListener('abort',cancel,{once:true});
      pump();
    });
  };
}

// Several providers can ask for the same list while another transfer owns the
// single dispatch slot. Join only requests still waiting to START. A later
// mutation or Realtime invalidation can never join a request already sent.
// Only non-abortable GETs qualify. Keep headers private and compare them all,
// including authorization, range, schema, accept and any custom preferences.
export function queuedListGets() {
  type Waiter = {
    resolve: (response: Response | Promise<Response>) => void;
    reject: (error: unknown) => void;
    retry: () => Promise<Response>;
  };
  type Group = { headers: Headers; waiters: Waiter[] };
  const pending = new Map<string, Group>();
  const same = (left: Headers, right: Headers) => {
    let equal = true;
    left.forEach((v, k) => { if (right.get(k) !== v) equal = false; });
    right.forEach((v, k) => { if (left.get(k) !== v) equal = false; });
    return equal;
  };
  return function schedule(
    url: string, headers: Headers,
    enqueue: (task: () => Promise<Response>) => Promise<Response>,
    fetchList: () => Promise<Response>,
  ): Promise<Response> {
    const previous = pending.get(url);
    if (previous && same(previous.headers, headers)) {
      return new Promise<Response>((resolve, reject) => {
        previous.waiters.push({ resolve, reject, retry: () => enqueue(fetchList) });
      });
    }
    const group: Group = { headers, waiters: [] };
    pending.set(url, group);
    function remove() { if (pending.get(url) === group) pending.delete(url); }
    return enqueue(async () => {
      remove();
      const response = await fetchList();
      for (const waiter of group.waiters) {
        try { waiter.resolve(response.clone()); } catch { waiter.resolve(waiter.retry()); }
      }
      return response;
    }).catch(error => {
      remove();
      for (const waiter of group.waiters) waiter.reject(error);
      throw error;
    });
  };
}
