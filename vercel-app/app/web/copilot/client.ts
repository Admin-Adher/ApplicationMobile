import type { DuctCandidates } from '../../../../lib/plan-progress/detection';
import type { Catalog, Input, Result } from '../../../../lib/copilot/contracts';
import type { ConversationReply } from '../../../../lib/copilot/conversations';
import { supabaseBrowser } from '../../../lib/supabase-browser';
import { requestPlanFile } from './plan-file-client';
import type { PlanPreview } from './read-file';
import type { Photo } from './model';

async function authHeaders(userId: string) {
  const { data: { session } } = await supabaseBrowser.auth.getSession();
  if (!session || session.user.id !== userId) throw Error('SESSION');
  return {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + session.access_token,
    'X-BuildTrack-Client': 'web',
    'X-BuildTrack-Client-Version': 'web-current',
    'X-BuildTrack-Media-Protocol': '1',
  };
}

export async function loadPlanDocument(userId: string, input: Input, signal: AbortSignal,
  onCatalog?: (data?: Catalog) => void, onFile?:import('./read-file').FileReady,
  currentPdf?: () => Promise<Blob | undefined>) {
  // Start the authenticated request without waiting for the PDF and
  // geometry modules. One request per opening, owned by its abort signal.
  const [opening, {openPlan}] = await Promise.all([authHeaders(userId).then(headers => {
    signal.throwIfAborted();
    const pending = requestPlanFile(input, headers, signal, !!onCatalog);
    // The request can fail before the module finishes loading. Preserve
    // the original rejection for the reader, including access denials.
    void pending.catch(() => undefined);
    return {headers,pending};
  }), import('./read-file')]);
  signal.throwIfAborted();
  return openPlan(input, opening.headers, signal, onCatalog,userId,onFile,currentPdf,opening.pending);
}

export async function callCopilot<T extends Result | Catalog | ConversationReply | DuctCandidates>(
  userId: string, input: Input, signal: AbortSignal, onPreview?: (data: string) => void, preview?: PlanPreview,
): Promise<T> {
  const headers = await authHeaders(userId);
  if (preview) input = preview.prepare(input);
  else if (!input.ductScanRef && (input.planId || input.documentId)) {
    const { prepareCopilotFile } = await import('./read-file');
    input = await prepareCopilotFile(input, headers, signal);
    signal.throwIfAborted();
    if (input.images?.[0]) onPreview?.(input.images[0]);
  }
  signal.throwIfAborted();
  const response = await fetch('/api/copilot', {
    method: 'POST', redirect: 'error', cache: 'no-store', headers, signal,
    body: JSON.stringify(input),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    if (response.status === 504 || response.status === 408) throw Error('TIMEOUT');
    if (response.status === 401) throw Error('SESSION');
    if (response.status === 403) throw Error('FORBIDDEN');
    throw Error(result?.code || (response.status === 413 ? 'TOO_LARGE' : 'UNAVAILABLE'));
  }
  if (input.task === 'catalog' && !['plans','visits','reserves','companies','documents'].every(
    key => Array.isArray(result[key]),
  )) throw Error('UNAVAILABLE');
  return result;
}

function readData(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(Error('INPUT'));
    reader.readAsDataURL(blob);
  });
}

// Re-encoding strips EXIF location and prevents sending the original bytes to AI.
export async function preparePhoto(file: Blob): Promise<Photo> {
  if (file.size > 24 * 1024 * 1024) throw Error('TOO_LARGE');
  if (!/^image\/(?:jpeg|jpg|webp|png|heic|heif|avif)$/i.test(file.type)) throw Error('INPUT');
  const url = URL.createObjectURL(file);
  const image = new Image();
  image.src = url;
  try {
    await image.decode().catch(() => { throw Error('INPUT'); });
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1500 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    if (canvas.width < 60 || canvas.height < 60) throw Error('INPUT');
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw Error('INPUT');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.87, 0.75, 0.62, 0.48]) {
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob?.type === 'image/jpeg' && blob.size <= 1_040_000) {
        return { data: await readData(blob), file: new File([blob], 'BuildTrack.jpg', { type: blob.type }) };
      }
    }
    throw Error('TOO_LARGE');
  } finally { URL.revokeObjectURL(url); }
}

export function printText(title: string, text: string, lang: string) {
  // A separate printable document never contains workspace menus or hidden data.
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;left:-5000px;width:800px;height:1000px;border:none';
  iframe.setAttribute('aria-hidden', 'true');
  document.body.append(iframe);
  const win = iframe.contentWindow;
  if (!win) { iframe.remove(); throw Error('UNAVAILABLE'); }
  const doc = win.document;
  doc.documentElement.lang = lang;
  doc.title = 'BuildTrack';
  doc.body.style.cssText = 'font:11pt/1.55 Arial,sans-serif;color:#112745;overflow-wrap:anywhere';
  const heading = doc.createElement('h1');
  heading.textContent = title;
  heading.style.cssText = 'border-bottom:3px solid #ff861f;font-size:18pt;padding-bottom:14pt';
  const body = doc.createElement('div');
  body.style.whiteSpace = 'pre-wrap';
  body.textContent = text;
  doc.body.append(heading, body);
  win.addEventListener('afterprint', () => iframe.remove(), { once: true });
  setTimeout(() => iframe.remove(), 60000);
  win.print();
}

export function requestPlanMemory(userId:string): import('../../../../lib/copilot/plan-intelligence').MemoryRequest {
  return async(scope,signal,change)=>{
    const headers=await authHeaders(userId);
    const res=await fetch('/api/copilot/plan-memory',{method:'POST',cache:'no-store',redirect:'error',
      headers,signal,body:JSON.stringify({...scope,change})});
    const result=await res.json().catch(()=>null);
    if(!res.ok||!result)throw Error(result?.code||'UNAVAILABLE');
    return result;
  };
}
