import { pageKey, recentPages } from '../../lib/copilot/plan-page-cache';
import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { View } from 'react-native';
import WebView from 'react-native-webview';
import { randomUUID } from 'expo-crypto';
import { canonicalApiBaseUrl } from '../../lib/apiBase';
import type { Input } from '../../lib/copilot/contracts';
import { fetchCopilotJson, isPlanCatalog, type Prepare } from '../../lib/copilot/mobileService';

export type ReaderHandle = {
  prepare: Prepare;
};
type Job = {
  id: string; target: string; script: string;
  revision?: (value:unknown)=>void;
  show?: (image:string,count:number)=>void;
  finish: (error?:string, part?:Pick<Input,'pages'|'images'|'pageCount'|'analysis'>) => void;
};

export default forwardRef<ReaderHandle>(function CopilotReader(_, ref) {
  const view = useRef<WebView>(null);
  const pending = useRef<Job | null>(null);
  const [job,setJob] = useState<Job | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; pending.current?.finish('NETWORK'); };
  }, []);

  useImperativeHandle(ref, () => ({
    async prepare(input, headers, signal, onLayer, onCatalog, progress) {
      const origin = canonicalApiBaseUrl();
      if (!/^https:\/\/[a-z\d.-]+(?::\d+)?$/i.test(origin)) throw Error('UNAVAILABLE');
      const {projectId, task, documentId, planId, lang} = input;
      const trial = task === 'plan' && progress?.networkTrial === true;
      const data = await fetchCopilotJson(origin + '/api/copilot/file', {
        method:'POST', headers:{...headers,'Content-Type':'application/json',
          ...(onCatalog && task==='plan' ? {'X-BuildTrack-Plan-Catalog':'1'} : {})}, signal,
        body: JSON.stringify({projectId, task, documentId, planId, lang}),
      });
      if (!mounted.current || signal?.aborted) throw Error('NETWORK');
      if (pending.current) throw Error('READER');
      if (typeof data.url !== 'string' || !data.url.startsWith('https://') ||
          typeof data.assetId !== 'string' || !data.assetId) throw Error('INVALID_RESPONSE');
      if (trial && data.assetId !== progress?.expectedAssetId) throw Error('CONFLICT');
      if (onCatalog && task==='plan' && planId) {
        if (data.catalog !== undefined && !isPlanCatalog(data.catalog,planId)) throw Error('INVALID_RESPONSE');
        onCatalog(data.catalog);
      }
      const page=input.page || 1;
      // Trial data must never be replayed as a normal preview or question.
      let key=trial ? undefined : pageKey(progress?.owner,input,data.assetId,data.renderVersion,page);
      const pins={planPins:data.planPins,planPinsPartial:data.planPinsPartial};
      const cached=trial ? undefined : recentPages.get(key);
      if (cached) {
        onLayer?.(pins);
        return {...input, ...cached, assetId:data.assetId};
      }
      const show=!trial && progress?.show && task==='plan'
        ? (image:string,count:number)=>progress.show?.(image,count,pins) : undefined;
      const id = randomUUID();
      const target = origin + '/copilot-reader';
      // Never send the auth header or the project to the WebView, or put
      // media URLs in its location. Only this exact document may receive it.
      const payload = JSON.stringify({ id, url:data.url,
        options:{ page:input.page || 1, plan:task === 'plan', question:input.question || '', ...(show ? {progressive:true} : {}),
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
            finish(undefined,stored);
          }
        };
        pending.current = {id, target, script, finish, show, revision: trial ? undefined : revision};
        signal?.addEventListener('abort',cancel);
        setJob(pending.current);
      });
    },
  }), []);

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
          if (data === 'ready') { view.current?.injectJavaScript(job.script); return; }
          if (data.length > 1_700_000) { job.finish('TOO_LARGE'); return; }
          try {
            const message = JSON.parse(data);
            if (message.id !== job.id) return;
            if (message.revision !== undefined) {
              job.revision?.(message.revision);
              return;
            }
            if (message.frame) {
              job.show?.(message.frame.image,message.frame.count);
              return;
            }
            job.finish(message.code, message.part);
          } catch { /* Ignore unrelated messages. */ }
        }}
      />
    </View>
  );
});
