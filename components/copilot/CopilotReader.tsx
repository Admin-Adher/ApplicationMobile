import type { PlanSelection } from '../../lib/copilot/planSelection';
import { preparedPart } from '../../lib/copilot/prepared-plan';
import { pageKey, recentPages, usableRaster } from '../../lib/copilot/plan-page-cache';
import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { View } from 'react-native';
import WebView from 'react-native-webview';
import { randomUUID } from 'expo-crypto';
import { canonicalApiBaseUrl } from '../../lib/apiBase';
import type { Input } from '../../lib/copilot/contracts';
import { fetchCopilotJson, fetchPreparedSheet, isPlanCatalog, type Prepare, type SessionHeaders, type PlanReader } from '../../lib/copilot/mobileService';

export type ReaderHandle = PlanReader;
type Job = {
  id: string; target: string; script: string;
  ready?: boolean; sent?: boolean;
  frame?: {sequence:number; image:string; count:number};
  revision?: (value:unknown)=>void;
  count?: (value:number)=>void;
  show?: (image:string,count:number)=>void;
  finish: (error?:string, part?:Pick<Input,'pages'|'images'|'pageCount'|'analysis'>) => void;
};

export default forwardRef<ReaderHandle, { selection?: PlanSelection }>(function CopilotReader({ selection }, ref) {
  const view = useRef<WebView>(null);
  const pending = useRef<Job | null>(null);
  const [job,setJob] = useState<Job | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; pending.current?.finish('NETWORK'); };
  }, []);

  // The public reader shell may load while authorization is in progress.
  // Never send a URL until BOTH the native checks and the WebView are ready.
  function deliver(entry: Job) {
    if (!mounted.current || pending.current !== entry || !entry.ready || !entry.script || entry.sent || !view.current) return;
    entry.sent = true;
    view.current.injectJavaScript(entry.script);
  }

  useImperativeHandle(ref, () => {
    const prepare: Prepare<Record<string, string> | SessionHeaders> = async (
      input, session, signal, onLayer, onCatalog, progress,
    ) => {
      const origin = canonicalApiBaseUrl();
      if (!/^https:\/\/[a-z\d.-]+(?::\d+)?$/i.test(origin)) throw Error('UNAVAILABLE');
      const {projectId, task, documentId, planId, lang} = input;
      const trial = task === 'plan' && progress?.networkTrial === true;
      if (!mounted.current || signal?.aborted) throw Error('NETWORK');
      if (pending.current) throw Error('READER');
      const target = origin + '/copilot-reader';
      const page = input.page ?? 1;
      const withReviews = !trial && task==='plan' && progress?.onCount &&
        Number.isSafeInteger(page) && page >= 1 && page <= 9999;
      const withPrepared = !!withReviews && page === 1 && !!planId && !!progress?.owner;
      // Each request owns an isolated, single-use shell. No token, file,
      // question or identifier is supplied during this speculative phase.
      let shell: Job | undefined;
      const discard = () => {
        if (!shell || pending.current !== shell) return;
        pending.current = null;
        if (mounted.current) setJob(null);
      };
      if (task === 'plan' && progress?.owner) {
        shell = {id:randomUUID(), target, script:'', finish:discard};
        pending.current = shell;
        signal?.addEventListener('abort',discard);
        // Reserve this reader, but do not mount or download the WebView
        // until we know the authorized file lacks a prepared first page.
        if (!withPrepared) setJob(shell);
      }
      try {
        const headers = typeof session === 'function' ? await session() : session;
        if (!mounted.current || signal?.aborted) throw Error('NETWORK');
        const read = withPrepared
          ? (url:string, init:RequestInit) => {
              if (onCatalog && !progress?.comparison && progress?.owner) {
                const live = selection?.take(progress.owner, url, init);
                if (live) return live;
              }
              return fetchPreparedSheet(url,init,progress?.viewingLocal===true && !progress.comparison);
            }
          : fetchCopilotJson;
        const data = await read(origin + '/api/copilot/file', {
          method:'POST', headers:{...headers,'Content-Type':'application/json',
            ...(withReviews ? {'X-BuildTrack-Plan-Reviews':String(page)} : {}),
            ...(withPrepared ? {'X-BuildTrack-Prepared':'1'} : {}),
            ...(withPrepared && progress?.comparison && !onCatalog ? {'X-BuildTrack-Compare':'1'} : {}),
            ...(onCatalog && task==='plan' ? {'X-BuildTrack-Plan-Catalog':'1'} : {})}, signal,
          body: JSON.stringify({projectId, task, documentId, planId, lang}),
        });
        if (!mounted.current || signal?.aborted) throw Error('NETWORK');
        if (pending.current && pending.current !== shell) throw Error('READER');
        if (typeof data.url !== 'string' || !data.url.startsWith('https://') ||
            typeof data.assetId !== 'string' || !data.assetId) throw Error('INVALID_RESPONSE');
        if (trial && data.assetId !== progress?.expectedAssetId) throw Error('CONFLICT');
        if (onCatalog && task==='plan' && planId) {
          if (data.catalog !== undefined && !isPlanCatalog(data.catalog,planId)) throw Error('INVALID_RESPONSE');
          onCatalog(data.catalog);
        }
        if (!mounted.current || signal?.aborted) throw Error('NETWORK');
        // Trial data must never be replayed as a normal preview or question.
        let key=trial ? undefined : pageKey(progress?.owner,input,data.assetId,data.renderVersion,page);
        const pins={planPins:data.planPins,planPinsPartial:data.planPinsPartial};
        // Only use reviews from this request's native response. Never send
        // them into the WebView, take them from the bridge or cache them.
        const count=withReviews ? (value:number)=>progress.onCount?.(data.assetId,value,data.reviews) : undefined;
        // Prepared pixels and geometry are read only from this fresh
        // response. Keep pins, permissions and personal edits separate.
        const prepared = withPrepared && planId ? preparedPart(data.prepared,planId,data.assetId,page) : undefined;
        // A prepared comparison can be a reduced projection. Return it
        // directly, never persist it under the full document's cache key.
        const result = prepared ?? (trial ? undefined : recentPages.get(key));
        if (result) {
          if (result.pageCount) count?.(result.pageCount);
          if (!mounted.current || signal?.aborted) throw Error('NETWORK');
          onLayer?.(pins);
          return {...input, assetId:data.assetId, images:result.images, pages:result.pages,
            pageCount:result.pageCount, analysis:result.analysis};
        }
        const show=!trial && progress?.show && task==='plan'
          ? (image:string,count:number)=>progress.show?.(image,count,pins) : undefined;
        // If the speculative load failed, retry normally with a fresh WebView.
        const warm = !withPrepared && shell && pending.current === shell ? shell : undefined;
        const id = warm?.id ?? randomUUID();
        // Never send the auth header or the project to the WebView, or put
        // media URLs in its location. Only this exact document may receive it.
        const payload = JSON.stringify({ id, url:data.url,
          options:{ page:input.page || 1, plan:task === 'plan', question:input.question || '', ...(show ? {progressive:true,reuseFrame:true} : {}),
            ...(count ? {notifyPageCount:true} : {}),
            ...(trial ? {networkTrial:true} : progress?.owner && !key && task==='plan' ? {verifyContent:true} : {}) } });
        const script = 'if(window===window.top && location.href===' + JSON.stringify(target)
          + '){window.dispatchEvent(new CustomEvent("buildtrack.read",{detail:' + payload + '}));}true;';
        return new Promise<Input>((resolve,reject) => {
          let replayed=false;
          const cancel = () => finish('NETWORK');
          const timer = setTimeout(() => finish('TIMEOUT'), 85000);
          const finish: Job['finish'] = (error,part) => {
            if (pending.current?.id !== id) return;
            pending.current = null;
            clearTimeout(timer);
            signal?.removeEventListener('abort',cancel);
            if (mounted.current) setJob(null);
            if (error || !part) reject(Error(error || 'INPUT'));
            else {
              // Only the native reader needs the layer. Do not send it to the WebView.
              if (task === 'plan') {
                onLayer?.(pins);
                if (!trial && !replayed && !signal?.aborted) recentPages.put(key,page,part);
              }
              resolve({...input, assetId:data.assetId, images:part.images, pages:part.pages, pageCount:part.pageCount,
                analysis:task === 'plan' ? part.analysis : undefined});
            }
          };
          const revision=(value:unknown)=>{
            if (key || !progress?.owner || signal?.aborted || typeof value!=='string' || !/^sha256:[0-9a-f]{64}$/.test(value)) return;
            key=pageKey(progress.owner,input,data.assetId,value,page);
            const stored=recentPages.get(key);
            if (stored) {
              replayed=true;
              if (stored.pageCount) count?.(stored.pageCount);
              finish(undefined,stored);
            }
          };
          const entry = Object.assign(warm ?? {}, {id, target, script, finish, show, count, revision: trial ? undefined : revision});
          pending.current = entry;
          signal?.addEventListener('abort',cancel);
          if (!warm) setJob(entry);
          else deliver(entry);
        });
      } finally {
        signal?.removeEventListener('abort',discard);
        // Includes auth failures and authorized recent-page hits. A job that
        // was handed off to the renderer is closed by finish instead.
        if (!shell?.script) discard();
      }
    };
    return {prepare, prepareWithSession:prepare};
  }, [selection]);

  if (!job) return null;
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ position:'absolute', width:2, height:2, opacity:0, overflow:'hidden' }}>
      <WebView key={job.id} ref={view} source={{uri:job.target}} incognito cacheEnabled={false}
        sharedCookiesEnabled={false} thirdPartyCookiesEnabled={false} allowFileAccess={false}
        allowUniversalAccessFromFileURLs={false} mixedContentMode="never" javaScriptCanOpenWindowsAutomatically={false}
        onOpenWindow={() => {}} originWhitelist={['*']}
        onShouldStartLoadWithRequest={req => req.url === job.target}
        onLoadStart={event => {
          if (event.nativeEvent.url !== job.target) { view.current?.stopLoading(); job.finish('READER'); }
        }}
        onError={() => job.finish('READER')}
        onRenderProcessGone={() => job.finish('READER')}
        onContentProcessDidTerminate={() => job.finish('READER')}
        onHttpError={({ nativeEvent: { url, statusCode } }) => {
          if (url === job.target) job.finish(statusCode === 408 || statusCode === 504 ? 'TIMEOUT' : 'READER');
        }}
        onMessage={event => {
          const {url,data} = event.nativeEvent;
          if (pending.current !== job || (url !== job.target && url !== new URL(job.target).origin + '/' && url !== new URL(job.target).origin)) return;
          if (data === 'ready') { job.ready = true; deliver(job); return; }
          if (!job.sent) return;
          if (data.length > 1_700_000) { job.finish('TOO_LARGE'); return; }
          try {
            const message = JSON.parse(data);
            if (message.id !== job.id) return;
            if (message.pageCount !== undefined) {
              job.count?.(message.pageCount);
              return;
            }
            if (message.revision !== undefined) {
              job.revision?.(message.revision);
              return;
            }
            if (message.frame) {
              const { image, count, sequence } = message.frame;
              if (job.show && Number.isSafeInteger(sequence) && sequence > 0 && usableRaster(image,1,count)) {
                job.frame = {sequence,image,count};
              }
              job.show?.(image,count);
              return;
            }
            if (message.reuseFrame !== undefined) {
              // Restore pixels only from this authorized job and exact frame.
              // The ordinary validation of the requested page still runs.
              const frame = job.frame;
              if (!frame || frame.sequence !== message.reuseFrame || frame.count !== message.part?.pageCount ||
                  message.part.images !== undefined || message.code) {
                job.finish('INPUT');
                return;
              }
              job.finish(undefined, {...message.part, images:[frame.image]});
              return;
            }
            job.finish(message.code, message.part);
          } catch { /* Ignore unrelated messages. */ }
        }}
      />
    </View>
  );
});
