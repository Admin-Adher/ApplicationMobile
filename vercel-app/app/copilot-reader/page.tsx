'use client';
import { useEffect } from 'react';
import { readSource, warmPlanReader } from '../web/copilot/read-file';

// A short-lived, top-level WebView. No application session or bearer token is
// passed into the renderer. The native host supplies a single signed read.
export default function CopilotReaderPage() {
  useEffect(() => {
    const bridge = (window as Window & {ReactNativeWebView?:{postMessage:(data:string)=>void}}).ReactNativeWebView;
    if (window !== window.top || !bridge) return;
    // Warm the public parser while the native host checks document access.
    const warm = warmPlanReader();
    const controller = new AbortController();
    async function read(event: Event) {
      const { id, url, options } = (event as CustomEvent).detail;
      try {
        // Older app versions expect exactly one reply. Send an early,
        // read-only frame only to a reader that explicitly opted in.
        const reuse = options?.reuseFrame === true && options.networkTrial !== true;
        const sent = {sequence:0, image:'', count:0};
        const frame=options?.progressive===true && options.plan===true
          ? (image:string,count:number)=>{
            if (controller.signal.aborted) return;
            if (reuse) {
              sent.sequence++;
              sent.image = image;
              sent.count = count;
              bridge?.postMessage(JSON.stringify({id,frame:sent}));
            } else bridge?.postMessage(JSON.stringify({id,frame:{image,count}}));
          } : undefined;
        const revision=options?.verifyContent===true && options.plan===true
          ? (value:string)=>{
            if (!controller.signal.aborted) bridge?.postMessage(JSON.stringify({id,revision:value}));
          } : undefined;
        // Only opted-in native clients understand the page-count message.
        // Never put an asset id, session or review in this page.
        const count=options?.notifyPageCount===true && options.plan===true && options.networkTrial!==true
          ? (pageCount:number)=>{
            if (!controller.signal.aborted) bridge?.postMessage(JSON.stringify({id,pageCount}));
          } : undefined;
        const part = await readSource(url, options, controller.signal,frame,revision,warm,count);
        // Old clients always receive the complete part. A compatible client
        // can reuse this job's JPEG only if the final bytes are identical.
        const match = sent.sequence > 0 && sent.count === part.pageCount &&
          part.images?.length === 1 && part.images[0] === sent.image;
        const message = match
          ? JSON.stringify({id,part:{...part,images:undefined},reuseFrame:sent.sequence})
          : JSON.stringify({id,part});
        if (message.length + (match ? sent.image.length : 0) > 1_700_000) throw Error('TOO_LARGE');
        if (!controller.signal.aborted) bridge?.postMessage(message);
      } catch (e) {
        const code = e instanceof Error && ['INPUT','TOO_LARGE','UNAVAILABLE'].includes(e.message) ? e.message : 'INPUT';
        if (!controller.signal.aborted) bridge?.postMessage(JSON.stringify({id,code}));
      } finally { warm.close(); }
    }
    window.addEventListener('buildtrack.read', read, {once:true});
    bridge.postMessage('ready');
    return () => {
      controller.abort();
      warm.close();
      window.removeEventListener('buildtrack.read', read);
    };
  }, []);
  return null;
}
