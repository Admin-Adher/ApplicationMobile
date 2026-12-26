import type { SitePlan } from '../../constants/types';
import type { Lang } from './contracts';
import { startPlanRead } from '../planReadPriority';

type Headers = Record<string, string>;
type Sheet = { url?: unknown; assetId?: unknown };
type Transport = (url: string, init: RequestInit) => Promise<Sheet>;

type Flight = {
  identity: string;
  ref?: string;
  body: string;
  controller: AbortController;
  headers?: Headers;
  promise: Promise<Sheet>;
  claimed: boolean;
};

export function pickerReaderKey(plan: SitePlan) {
  return JSON.stringify([plan.chantierId, plan.id, plan.uri, plan.uploadedAt, plan.revisionCode, plan.revisionNumber]);
}

export function mayReadFromPicker(p: SitePlan | null | undefined, projectId: string): p is SitePlan {
  return !!p?.id && p.chantierId === projectId && p.fileType === 'pdf'
    && !!p.uri && /^(btmedia:\/\/|https:\/\/)/i.test(p.uri)
    && !p.deletedAt && !p.fileDeletedAt && !p.replacedByPlanId && p.isLatestRevision !== false;
}

function sameHeaders(sent: Headers, actual?: HeadersInit) {
  if (!actual || typeof actual !== 'object' || Array.isArray(actual) ||
    !sent.Authorization || Object.keys(actual).length !== Object.keys(sent).length) return false;
  return Object.keys(sent).every(k => Object.prototype.hasOwnProperty.call(actual, k)
    && sent[k] === (actual as Headers)[k]);
}

// One picker, one authenticated scope and at most one live file transfer.
// No module-level state, completed page, persisted URL or recorded permission.
export function planSelection(
  owner: string, projectId: string, lang: Lang, origin: string,
  currentOwner: () => string | null,
  authorize: (signal: AbortSignal) => Promise<Headers>,
  post: Transport,
) {
  const url = origin + '/api/copilot/file';
  let active: Flight | undefined;
  function cancel() {
    const f = active;
    active = undefined;
    f?.controller.abort();
  }
  function allowed(p: SitePlan | null | undefined): p is SitePlan {
    return mayReadFromPicker(p, projectId)
      && currentOwner() === owner && /^https:\/\/[a-z\d.-]+(?::\d+)?$/i.test(origin);
  }
  function retain(plan?: SitePlan | null) {
    if (active && (!allowed(plan) || active.identity !== pickerReaderKey(plan))) cancel();
  }
  function select(plan?: SitePlan) {
    retain(plan);
    if (!allowed(plan) || active) return;
    const controller = new AbortController();
    const { signal } = controller;
    const release = startPlanRead();
    const body = JSON.stringify({ projectId, task: 'plan', planId: plan.id, lang });
    const f: Flight = {
      identity: pickerReaderKey(plan), ref: plan.uri, body, controller, claimed: false,
      promise: authorize(signal).then(async headers => {
        if (signal.aborted || currentOwner() !== owner) throw Error('NETWORK');
        f.headers = { ...headers, 'Content-Type': 'application/json',
          'X-BuildTrack-Plan-Reviews': '1', 'X-BuildTrack-Prepared': '1', 'X-BuildTrack-Plan-Catalog': '1' };
        const data = await post(url, { method: 'POST', headers: f.headers, signal, body });
        if (signal.aborted || currentOwner() !== owner) throw Error('NETWORK');
        return data;
      }),
    };
    active = f;
    const done = () => {
      if (active === f) active = undefined;
      signal.removeEventListener('abort', done);
      f.headers = undefined;
      clearTimeout(timer);
      release();
    };
    // A user may simply browse the PDF. Abandon an unclaimed read promptly.
    const timer = setTimeout(() => { if (active === f && !f.claimed) cancel(); }, 5000);
    signal.addEventListener('abort', done, { once: true });
    void f.promise.then(done, done);
  }
  function take(ownerId: string, endpoint: string, init: RequestInit) {
    const f = active;
    if (!f || f.claimed) return;
    const signal = init.signal;
    if (!signal || signal.aborted || ownerId !== owner || currentOwner() !== owner ||
        url !== endpoint || init.method !== 'POST' || init.body !== f.body ||
        !f.headers || !sameHeaders(f.headers, init.headers)) {
      cancel();
      return;
    }
    f.claimed = true;
    const stop = () => f.controller.abort();
    signal.addEventListener('abort', stop, { once: true });
    return f.promise.finally(() => signal.removeEventListener('abort', stop));
  }
  // The main PDF viewer prefers its own local copy. On a miss use only a
  // signed URL for this exact private asset from the still-running request.
  // Never send the response, reviews or authorization headers to its WebView.
  async function display(scope: string, ref: string) {
    const f = active;
    if (!f || ref !== f.ref || owner !== scope || currentOwner() !== owner || !ref.startsWith('btmedia://')) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      let data = await Promise.race([
        f.promise,
        new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 1500); }),
      ]);
      // If the user already opened the reader, the original canvas is
      // covered. Closing the reader aborts the claimed request as usual.
      if (!data && active === f && f.claimed) data = await f.promise;
      if (!data || f.controller.signal.aborted || currentOwner() !== owner ||
          typeof data.assetId !== 'string' || ref !== 'btmedia://' + data.assetId ||
          typeof data.url !== 'string' || !data.url.startsWith('https://')) return;
      return data.url;
    } catch { return; }
    finally { clearTimeout(timer); }
  }
  return { select, retain, cancel, take, display };
}
export type PlanSelection = ReturnType<typeof planSelection>;
