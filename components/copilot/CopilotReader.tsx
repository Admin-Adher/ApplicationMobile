import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { View } from 'react-native';
import WebView from 'react-native-webview';
import { randomUUID } from 'expo-crypto';
import { canonicalApiBaseUrl } from '../../lib/apiBase';
import type { Input } from '../../lib/copilot/contracts';
import type { Prepare } from '../../lib/copilot/mobileService';

export type ReaderHandle = {
  prepare: Prepare;
};
type Job = {
  id: string; target: string; script: string;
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
    async prepare(input, headers, signal, onLayer) {
      const origin = canonicalApiBaseUrl();
      if (!/^https:\/\/[a-z\d.-]+(?::\d+)?$/i.test(origin)) throw Error('UNAVAILABLE');
      const {projectId, task, documentId, planId, lang} = input;
      const response = await fetch(origin + '/api/copilot/file', {
        method:'POST', headers:{...headers,'Content-Type':'application/json'}, signal,
        body: JSON.stringify({projectId, task, documentId, planId, lang}),
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.code || 'UNAVAILABLE');
      if (!mounted.current || signal?.aborted || pending.current) throw Error('NETWORK');
      const id = randomUUID();
      const target = origin + '/copilot-reader';
      // Never send the auth header or the project to the WebView, or put
      // media URLs in its location. Only this exact document may receive it.
      const payload = JSON.stringify({ id, url:data.url,
        options:{ page:input.page || 1, plan:task === 'plan', question:input.question || '' } });
      const script = 'if(window===window.top && location.href===' + JSON.stringify(target)
        + '){window.dispatchEvent(new CustomEvent("buildtrack.read",{detail:' + payload + '}));}true;';
      return new Promise<Input>((resolve,reject) => {
        const cancel = () => finish('NETWORK');
        const timer = setTimeout(cancel, 60000);
        const finish: Job['finish'] = (error,part) => {
          if (pending.current?.id !== id) return;
          pending.current = null;
          clearTimeout(timer);
          signal?.removeEventListener('abort',cancel);
          if (mounted.current) setJob(null);
          if (error || !part) reject(Error(error || 'INPUT'));
          else {
            // Only the native reader needs the layer. Do not send it to the WebView.
            if (task === 'plan') onLayer?.({planPins:data.planPins, planPinsPartial:data.planPinsPartial});
            resolve({...input, assetId:data.assetId, images:part.images, pages:part.pages, pageCount:part.pageCount,
              analysis:task === 'plan' ? part.analysis : undefined});
          }
        };
        pending.current = {id, target, script, finish};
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
          if (event.nativeEvent.url !== job.target) { view.current?.stopLoading(); job.finish('NETWORK'); }
        }}
        onError={() => job.finish('NETWORK')}
        onHttpError={event => { if (event.nativeEvent.url === job.target) job.finish('NETWORK'); }}
        onMessage={event => {
          const {url,data} = event.nativeEvent;
          if (pending.current !== job || (url !== job.target && url !== new URL(job.target).origin + '/' && url !== new URL(job.target).origin)) return;
          if (data === 'ready') { view.current?.injectJavaScript(job.script); return; }
          if (data.length > 1_700_000) { job.finish('TOO_LARGE'); return; }
          try {
            const message = JSON.parse(data);
            if (message.id === job.id) job.finish(message.code, message.part);
          } catch { /* Ignore unrelated messages. */ }
        }}
      />
    </View>
  );
});
