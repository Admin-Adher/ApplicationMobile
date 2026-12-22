'use client';

type NativeWindow = Window & { ReactNativeWebView?: { postMessage: (input:string) => void } };

// Each mounted review owns its own proof. Never put it in a URL, cookie or
// persistent storage. Old clients returning the full URL need no challenge.
export function nativeReview(id:string) {
  let proof:string | undefined;
  let replied=false;
  function send(message:Record<string,unknown>, timeout:number, canChallenge:boolean) {
    return new Promise<unknown>((resolve,reject)=>{
      const requestId=crypto.getRandomValues(new Uint32Array(4)).join('-');
      const page=window as NativeWindow;
      const channel=page.ReactNativeWebView;
      if (!channel || page.top!==page) { reject(Error('BRIDGE')); return; }
      let challenged=false;
      function cleanup() {
        clearTimeout(timer);
        page.removeEventListener('inspection.response',respond);
      }
      function post() {
        try {
          channel?.postMessage(JSON.stringify({...message,requestId,proof}));
          if (message.type==='inspection.close' && (proof || replied)) {
            cleanup();
            resolve(undefined);
          }
        }
        catch { cleanup(); reject(Error('BRIDGE')); }
      }
      function respond(event:Event) {
        const res=(event as CustomEvent).detail;
        if (res?.requestId!==requestId) return;
        if (typeof res.challenge==='string') {
          // Only repeat our own pending read or close. Never replay a mutation.
          if (!canChallenge || challenged || !/^[a-f0-9-]{36}$/i.test(res.challenge)) return;
          challenged=true;
          proof=res.challenge;
          post();
          return;
        }
        replied=true;
        cleanup();
        if (res.ok) resolve(res.data);
        else reject(Error(res.data?.code || 'NETWORK'));
      }
      const timer=setTimeout(()=>{cleanup();reject(Error(proof?'TIMEOUT':'BRIDGE'));},timeout);
      page.addEventListener('inspection.response',respond);
      post();
    });
  }
  const call=(body:Record<string,unknown>)=>{
    if (body.id!==id) return Promise.reject(Error('SESSION'));
    const read=body.action==='get';
    return send({type:'inspection.request',body},read?35_000:95_000,read);
  };
  function onClose(committed:boolean) {
    // Closing unmounts the WebView, so there is no response to await.
    void send({type:'inspection.close',id,committed},5_000,true).catch(()=>{});
  }
  return {call,onClose};
}
