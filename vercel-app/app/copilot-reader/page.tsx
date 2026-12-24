'use client';
import { useEffect } from 'react';
import { readSource } from '../web/copilot/read-file';

// A short-lived, top-level WebView. No application session or bearer token is
// passed into the renderer. The native host supplies a single signed read.
export default function CopilotReaderPage() {
  useEffect(() => {
    const bridge = (window as Window & {ReactNativeWebView?:{postMessage:(data:string)=>void}}).ReactNativeWebView;
    if (window !== window.top || !bridge) return;
    const controller = new AbortController();
    async function read(event: Event) {
      const { id, url, options } = (event as CustomEvent).detail;
      try {
        // Older app versions expect exactly one reply. Send an early,
        // read-only frame only to a reader that explicitly opted in.
        const frame=options?.progressive===true && options.plan===true
          ? (image:string,count:number)=>{
            if (!controller.signal.aborted) bridge?.postMessage(JSON.stringify({id,frame:{image,count}}));
          } : undefined;
        const revision=options?.verifyContent===true && options.plan===true
          ? (value:string)=>{
            if (!controller.signal.aborted) bridge?.postMessage(JSON.stringify({id,revision:value}));
          } : undefined;
        const part = await readSource(url, options, controller.signal,frame,revision);
        const message = JSON.stringify({id,part});
        if (message.length > 1_700_000) throw Error('TOO_LARGE');
        if (!controller.signal.aborted) bridge?.postMessage(message);
      } catch (e) {
        const code = e instanceof Error && ['INPUT','TOO_LARGE','UNAVAILABLE'].includes(e.message) ? e.message : 'INPUT';
        if (!controller.signal.aborted) bridge?.postMessage(JSON.stringify({id,code}));
      }
    }
    window.addEventListener('buildtrack.read', read, {once:true});
    bridge.postMessage('ready');
    return () => {
      controller.abort();
      window.removeEventListener('buildtrack.read', read);
    };
  }, []);
  return null;
}
