import { validId } from '../../lib/videoInspection';

const backTimeout = 2000;

function androidOrigin(url: string, expected: string) {
  const origin = expected.match(/^https:\/\/[a-z\d.-]+(?::\d+)?(?=\/inspection\?)/i)?.[0];
  return !!origin && (url === origin || url === origin + '/');
}

// Back is a request to the editor, never permission to close. Use a one-time
// acknowledgement separate from the document proof and all API requests.
export function createReviewBack(target: string, android: boolean) {
  let pending: { nonce: string; timer: ReturnType<typeof setTimeout>; fallback: () => void } | undefined;
  function cancel() {
    if (pending) clearTimeout(pending.timer);
    pending = undefined;
  }
  function request(nonce: string, inject: (script: string) => void, fallback: () => void) {
    if (pending) return;
    if (!validId(nonce)) { fallback(); return; }
    // A suspended WebView may run queued scripts after the user chose to stay.
    const script = 'if(window.top===window&&location.href===' + JSON.stringify(target)
      + '&&Date.now()<' + (Date.now() + backTimeout)
      + '){const handled=!window.dispatchEvent(new CustomEvent("inspection.back",{cancelable:true}));'
      + 'window.ReactNativeWebView.postMessage((handled?"inspection.handled:":"inspection.unhandled:")+'
      + JSON.stringify(nonce) + ');}true;';
    const unavailable = () => {
      if (pending?.nonce !== nonce) return;
      cancel();
      fallback();
    };
    pending = { nonce, timer: setTimeout(unavailable, backTimeout), fallback: unavailable };
    try { inject(script); } catch { unavailable(); }
  }
  function receive(url: string, raw: string) {
    if (!pending || (url !== target && !(android && androidOrigin(url, target)))) return false;
    if (raw === 'inspection.handled:' + pending.nonce) cancel();
    else if (raw === 'inspection.unhandled:' + pending.nonce) pending.fallback();
    else return false;
    return true;
  }
  return { request, receive, cancel };
}
