import { canReadPlanBinary, decodePlanResponse, PlanBinaryUnavailable, planMediaType } from './plan-wire';
import { planSelection } from './planSelection';
import { startPlanRead } from '../planReadPriority';
import { recentPages, usableRaster } from './plan-page-cache';
import { Image, Platform } from 'react-native';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { canonicalApiBaseUrl } from '../apiBase';
import { privateMediaClientHeaders } from '../clientVersion';
import { getSupabaseAuthenticatedSession } from '../supabaseRest';
import { currentMediaCacheUserId, isManagedMediaRef, resolveMediaRefOrThrow } from '../media';
import { escapePdf } from './mobileModel';
import type { Catalog, Input } from './contracts';
import { initialReviews, type InitialReviews } from './plan-initial-reviews';
import type { MemoryRequest } from './plan-intelligence';
import type { PlanPinLayer } from './planPinView';

type Progress = {owner:string; viewingLocal?: true; comparison?: true; show?: (image:string,count:number,layer:PlanPinLayer)=>void;
  onCount?: (assetId:string, count:number, reviews?:unknown)=>void; networkTrial?: true; expectedAssetId?: string };
export type ReaderPage = {planId:string; page:number; assetId:string; initial?:InitialReviews};
export type Prepare<H = Record<string, string>> = (input: Input, headers: H, signal?: AbortSignal, onLayer?: (layer: PlanPinLayer) => void,
  onCatalog?: (catalog?: Catalog) => void, progress?: Progress) => Promise<Input>;

export type SessionHeaders = () => Promise<Record<string, string>>;
export type PlanReader = {
  prepare: Prepare;
  prepareWithSession?: Prepare<SessionHeaders>;
};

export { isPlanCatalog } from './catalog';

class InterruptedRead extends Error {}

// Gateways can return HTML or an empty body even for authentication failures.
// Classify these by status before decoding JSON. Only a transport failure
// should suggest a lost connection, and never expose the response body.
export async function fetchCopilotJson(url: string, init: RequestInit, jsonOnly = false) {
  const prepared = process.env.EXPO_PUBLIC_PLAN_READER_V2 === '1' && url.endsWith('/api/copilot/file') &&
    (init.headers as Record<string, string> | undefined)?.['X-BuildTrack-Prepared'] === '1';
  const binary = prepared && !jsonOnly && canReadPlanBinary();
  if (prepared) {
    init = { ...init, headers: { ...init.headers as Record<string, string>, Accept: binary ? planMediaType : 'application/json' } };
  }
  const response = await fetch(url, init).catch(() => { throw new InterruptedRead('NETWORK'); });
  switch (response.status) {
    case 401: throw new Error('SESSION');
    case 403: throw new Error('FORBIDDEN');
    case 408:
    case 504: throw new InterruptedRead('TIMEOUT');
    case 413: throw new Error('TOO_LARGE');
  }
  const data = await decodePlanResponse(response).catch((reason: unknown) => {
    if (binary && response.ok && reason instanceof PlanBinaryUnavailable) throw reason;
    if (response.ok && reason instanceof TypeError) throw new InterruptedRead('NETWORK');
    return null;
  });
  if (!response.ok) {
    if (response.status === 429) throw new Error(data?.code === 'LIMIT' ? 'LIMIT' : 'RATE');
    if (typeof data?.code === 'string' && /^(MISSING|CONFLICT|INVALID|UNAVAILABLE|INPUT|MODEL)$/.test(data.code)) {
      throw new Error(data.code);
    }
    if ((response.status === 502 || response.status === 503) && !response.headers?.get?.('retry-after')) {
      throw new InterruptedRead('UNAVAILABLE');
    }
    throw new Error('UNAVAILABLE');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('INVALID_RESPONSE');
  return data;
}

// Only for the idempotent first-page metadata request. Never replay a
// question, an edit, a rejected session, or an already long server read.
export async function fetchPreparedSheet(url: string, init: RequestInit, viewingLocal = false) {
  const parent = init.signal;
  if (parent?.aborted) throw Error('NETWORK');
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort();
  parent?.addEventListener('abort',cancel);
  const started = Date.now();
  try {
    // A user working in the local viewer can accept a delayed response
    // without restarting the same server read. Switching sheets aborts it.
    return await bounded(controller, viewingLocal ? 60_000 : 20_000, async () => {
      const read = () => fetchCopilotJson(url, { ...init, signal });
      try { return await read(); }
      catch (reason) {
        if (signal.aborted || Date.now()-started >= 6000) throw reason;
        // A bridge can advertise arrayBuffer but lack a usable native reader.
        // Consume our only retry here, retaining the exact scope and signal.
        if (reason instanceof PlanBinaryUnavailable) return fetchCopilotJson(url, { ...init, signal }, true);
        if (!(reason instanceof InterruptedRead)) throw reason;
        // A brief transport interruption gets one retry, never in parallel.
        await new Promise<void>(resolve => {
          const done = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort',done);
            resolve();
          };
          const timer = setTimeout(done,1200);
          signal.addEventListener('abort',done);
        });
        if (signal.aborted) throw Error('NETWORK');
        return read();
      }
    });
  } finally { parent?.removeEventListener('abort',cancel); }
}

async function authenticatedHeaders(userId: string, forceRefresh: boolean, signal: AbortSignal) {
  const session = await getSupabaseAuthenticatedSession({ forceRefresh });
  if (signal.aborted) throw new Error('NETWORK');
  if (!session?.accessToken || session.userId !== userId) throw new Error('SESSION');
  return {
    ...privateMediaClientHeaders(), 'Content-Type': 'application/json',
    Authorization: 'Bearer ' + session.accessToken,
  };
}

// Selection only reserves the authenticated first-page request. The reader
// still verifies the session again, then validates the entire response.
export function selectedPlanReader(owner: string, projectId: string, lang: Input['lang']) {
  return planSelection(owner, projectId, lang, canonicalApiBaseUrl(), currentMediaCacheUserId,
    signal => authenticatedHeaders(owner, false, signal), fetchPreparedSheet);
}

// Fetch only the authorized file and render the selected page on this device.
// Never pass a question to the renderer or invoke the model during preview.
export async function previewPlanPage(userId: string, input: Pick<Input, 'projectId' | 'lang'> & {
  planId: string; page: number;
}, controller: AbortController, source?: Prepare | { readonly current: PlanReader | null }, onCatalog?: (catalog?:Catalog)=>void,
  onRaster?: Progress['show'], networkTrial?: { assetId: string; pageCount: number },
  onPage?: (page: ReaderPage)=>void, mode?: 'comparison' | 'viewingLocal') {
  if (!source) throw new Error('UNAVAILABLE');
  const { projectId, planId, page, lang } = input;
  const { signal } = controller;
  const release = startPlanRead();
  return bounded(controller, 210_000, async () => {
    // A sibling reader may attach its imperative handle later in this commit.
    if (typeof source !== 'function' && !source.current) await Promise.resolve();
    if (signal.aborted) throw new Error('NETWORK');
    const reader = typeof source === 'function' ? undefined : source.current;
    const prepare = typeof source === 'function' ? source : reader?.prepare;
    if (!prepare) throw new Error('UNAVAILABLE');
    // Only the native reader with explicit support may start its public shell
    // while resolving the session. Older readers receive verified headers.
    const begin: Prepare<SessionHeaders> = reader?.prepareWithSession ??
      (async (input, load, ...rest) => prepare(input, await load(), ...rest));
    for (const forceRefresh of [false, true]) {
      let verified = false;
      const load = async () => {
        const headers = await authenticatedHeaders(userId, forceRefresh, signal);
        verified = true;
        return headers;
      };
      try {
        let layer: PlanPinLayer = {};
        let reported: ReaderPage | undefined;
        const part = await begin({ task: 'plan', projectId, planId, page, lang }, load, signal, value => { layer = value; }, onCatalog, {
          owner:userId,
          ...(mode==='viewingLocal' && page===1 && !networkTrial ? {viewingLocal:true as const} : {}),
          ...(mode==='comparison' && !networkTrial && !onCatalog ? {comparison:true as const} : {}),
          // A valid count allows a parallel read of saved reviews. It is
          // never a preview, a signal to enable actions or a cache entry.
          onCount:onPage && !networkTrial ? (assetId,count,reviews)=>{
            if (!verified || reported || signal.aborted || typeof assetId !== 'string' || !assetId ||
                !Number.isSafeInteger(page) || page<1 || !Number.isSafeInteger(count) || count<page || count>9999) return;
            const initial=initialReviews(userId,{projectId,planId,page,assetId,lang},reviews);
            reported={planId,page,assetId,...(initial ? {initial} : {})};
            onPage(reported);
          } : undefined,
          ...(networkTrial ? { networkTrial: true as const, expectedAssetId: networkTrial.assetId } : {}),
          show:onRaster && !networkTrial ? (image,count,pins)=>{
            if (!signal.aborted && usableRaster(image,page,count)) onRaster(image,count,pins);
          } : undefined,
        });
        const { assetId, pageCount, images, pages, analysis } = part;
        if (signal.aborted) throw new Error('NETWORK');
        if (networkTrial && (assetId !== networkTrial.assetId || pageCount !== networkTrial.pageCount)) {
          throw new Error('CONFLICT');
        }
        if (part.projectId !== projectId || part.planId !== planId || part.page !== page || !assetId ||
            !pageCount || !Number.isSafeInteger(pageCount) || pageCount > 9999 || page > pageCount ||
            images?.length !== 1 || !images[0].startsWith('data:image/jpeg;base64,/9j/') ||
            images[0].length > 1_400_000 || pages?.some(item => item.page !== page)) throw new Error('INPUT');
        return { planId, page, assetId, pageCount, images, pages, analysis, layer,
          ...(reported?.assetId === assetId && reported.initial ? {initial:reported.initial} : {}) };
      } catch (reason) {
        if (reason instanceof Error && (reason.message==='SESSION'||reason.message==='FORBIDDEN')) recentPages.clear();
        if (verified && !forceRefresh && reason instanceof Error && reason.message === 'SESSION') continue;
        throw reason;
      }
    }
    throw new Error('SESSION');
  }).finally(release);
}

// Keep the signed-in user and cancellation checks identical to those used by
// the PDF preview. Never send a page image or a prompt when reviewing a label.
export function planMemoryRequest(userId: string): MemoryRequest {
  return async (scope, signal, change) => {
    const base = canonicalApiBaseUrl();
    if (!/^https:\/\/[a-z\d.-]+(?::\d+)?$/i.test(base)) throw Error('UNAVAILABLE');
    if (signal.aborted) throw Error('NETWORK');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort);
    try {
      return await bounded(controller, 125_000, async () => {
        for (const forceRefresh of [false, true]) {
          const headers = await authenticatedHeaders(userId, forceRefresh, controller.signal);
          try {
            const data = await fetchCopilotJson(base + '/api/copilot/plan-memory', {
              method: 'POST', headers, body: JSON.stringify({ ...scope, change }), signal: controller.signal,
            });
            if (!Array.isArray(data.revisions) || !Number.isSafeInteger(data.version)) throw Error('INVALID_RESPONSE');
            return data;
          } catch (reason) {
            if (!forceRefresh && reason instanceof Error && reason.message === 'SESSION') continue;
            throw reason;
          }
        }
        throw Error('SESSION');
      });
    } finally {
      signal.removeEventListener('abort', abort);
    }
  };
}

async function jpeg(ref: string, signal: AbortSignal) {
  if (!isManagedMediaRef(ref) && !/^(?:file:|content:|ph:|assets-library:|blob:|data:image\/)/i.test(ref)) {
    throw new Error('INPUT');
  }
  const uri = await resolveMediaRefOrThrow(ref);
  const { width, height } = await Image.getSize(uri);
  for (const size of [1600, 1152, 864]) {
    if (signal.aborted) throw new Error('NETWORK');
    const actions = Math.max(width, height) > size
      ? [{ resize: width > height ? { width: size } : { height: size } }] : [];
    const output = await manipulateAsync(uri, actions, {
      compress: size > 1200 ? 0.81 : 0.72, format: SaveFormat.JPEG, base64: true,
    });
    if (output.uri !== uri && output.uri.startsWith('file:')) {
      const fs = await import('expo-file-system/legacy');
      await fs.deleteAsync(output.uri, { idempotent: true }).catch(() => undefined);
    }
    if (output.base64 && output.base64.length + 23 <= 1_400_000) {
      return 'data:image/jpeg;base64,' + output.base64;
    }
  }
  throw new Error('TOO_LARGE');
}

export async function callCopilot<T>(
  userId: string, input: Input, controller: AbortController, photos: string[] = [], prepare?: Prepare, preview?: (uri: string) => void,
): Promise<T> {
  const base = canonicalApiBaseUrl();
  if (!/^https:\/\/[a-z\d.-]+(?::\d+)?$/i.test(base)) throw new Error('UNAVAILABLE');
  const signal = controller.signal;
  const check = () => { if (signal.aborted) throw new Error('NETWORK'); };
  async function send() {
    check();
    let payload: Input = input;
    for (const forceRefresh of [false, true]) {
      const headers = await authenticatedHeaders(userId, forceRefresh, signal);
      if (!forceRefresh && photos.length) {
        const images: string[] = [];
        for (const uri of photos) images.push(await jpeg(uri, signal));
        if (images.length > 1 && images[0] === images[1]) throw new Error('INPUT');
        payload = { ...input, images };
      }
      if (!payload.assetId && !input.ductScanRef && (input.documentId || input.planId)) {
        if (!prepare) throw new Error('INPUT');
        try {
          payload = await prepare(input, headers, signal);
        } catch (reason) {
          if (!forceRefresh && reason instanceof Error && reason.message === 'SESSION') continue;
          throw reason;
        }
      }
      check();
      if (payload.images?.length === 1) preview?.(payload.images[0]);
      try {
        const data = await fetchCopilotJson(base + '/api/copilot', {
          method: 'POST', headers, body: JSON.stringify(payload), signal,
        });
        check();
        if (input.task === 'catalog' && !['plans', 'visits', 'reserves', 'companies', 'documents'].every(
          key => Array.isArray(data[key]),
        )) throw new Error('INVALID_RESPONSE');
        return data as T;
      } catch (reason) {
        if (!forceRefresh && reason instanceof Error && reason.message === 'SESSION') continue;
        throw reason;
      }
    }
    throw new Error('SESSION');
  }
  return bounded(controller, input.task === 'catalog' ? (input.catalogFor === 'plan' ? 125_000 : 30_000) : 115_000, send);
}

// Some native image and network bridges do not settle after cancellation.
async function bounded<T>(controller: AbortController, ms: number, send: () => Promise<T>): Promise<T> {
  const signal = controller.signal;
  if (signal.aborted) throw new Error('NETWORK');
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);
  let onAbort: () => void = () => {};
  try {
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(new Error(timedOut ? 'TIMEOUT' : 'NETWORK'));
      signal.addEventListener('abort', onAbort);
    });
    return await Promise.race([send(), cancelled]);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', onAbort);
  }
}

export async function exportCopilotPdf(project: string, title: string, body: string, footnote: string) {
  const print = await import('expo-print');
  const html = '<!doctype html><meta charset="utf-8"><style>@page{margin:18mm}body{font:15px/1.6 sans-serif;color:#142747}header{font-weight:bold;font-size:16px;border-bottom:3px solid #ff861f;padding-bottom:10px;color:#003082}article{white-space:pre-wrap;overflow-wrap:anywhere}footer{margin-top:24px;color:#495c75}</style>'
    + '<header>BuildTrack · ' + escapePdf(project) + '</header><h1>' + escapePdf(title)
    + '</h1><article>' + escapePdf(body) + '</article><footer>' + escapePdf(footnote) + '</footer>';
  if (Platform.OS === 'web') return print.printAsync({ html });
  const sharing = await import('expo-sharing');
  if (!(await sharing.isAvailableAsync())) return print.printAsync({ html });
  const { uri } = await print.printToFileAsync({ html });
  try {
    await sharing.shareAsync(uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf', dialogTitle: title });
  } finally {
    const fs = await import('expo-file-system/legacy');
    await fs.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
  }
}
