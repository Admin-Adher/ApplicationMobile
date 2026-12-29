import {legacyR2UrlAllowed} from './r2';
import {isEuSignedRead} from './eu-replica';
import type { PDFPageProxy } from 'pdfjs-dist';
import { passages, type PageText } from '../../lib/copilot/retrieval';

type PdfRead = { pages: PageText[]; pageCount: number; images?: string[] };
const maxBytes = 12 * 1024 * 1024;
const maxMillis = 10_000;
const maxPageChars = 120_000;
const maxPages = 12;
const maxPixels = 16_777_216;
const maxEdge = 1200;
const maxImageLength = 1_400_000;

// Only called with a fresh URL from resolveFile, after the registry and
// caller's site access have been checked. The storage service verifies the
// signature itself. Never follow a different origin, even on a redirect.
function signedObject(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return;
  if(isEuSignedRead(url))return url;
  const param = (name: string) => {
    const values = url.searchParams.getAll(name);
    return values.length === 1 ? values[0] : '';
  };
  const account = process.env.R2_ACCOUNT_ID?.trim() ?? '';
  const bucket = process.env.R2_BUCKET?.trim() ?? '';
  if (/^[a-f0-9]{32}$/.test(account) && /^[a-z0-9][a-z0-9-]*$/.test(bucket) &&
      url.hostname === account + '.r2.cloudflarestorage.com' && url.pathname.startsWith('/' + bucket + '/') &&
      url.pathname.length > bucket.length + 2 && param('X-Amz-Algorithm') === 'AWS4-HMAC-SHA256' &&
      param('X-Amz-SignedHeaders') === 'host' && /^[a-f0-9]{64}$/.test(param('X-Amz-Signature')) &&
      /^\d{8}T\d{6}Z$/.test(param('X-Amz-Date')) && /\/\d{8}\/auto\/s3\/aws4_request$/.test(param('X-Amz-Credential')) &&
      Number(param('X-Amz-Expires')) > 0 && Number(param('X-Amz-Expires')) <= 900 && legacyR2UrlAllowed(url)) return url;

  const origin = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.EXPO_PUBLIC_SUPABASE_URL)?.trim().replace(/\/$/, '');
  if (url.origin === origin && /^[a-z0-9-]+\.supabase\.co$/.test(url.hostname) &&
      /^\/storage\/v1\/object\/sign\/[^/]+\/.+/.test(url.pathname) &&
      /^[\w-]+\.[\w-]+\.[\w-]+$/.test(param('token'))) return url;
}

const genericTypes = ['application/octet-stream', 'binary/octet-stream'];
const imageTypes = ['image/jpeg', 'image/png', 'image/webp'];
async function download(url: URL, signal: AbortSignal, kind: 'pdf' | 'image') {
  const res = await fetch(url, { signal, redirect: 'error', credentials: 'omit', cache: 'no-store' });
  if (!res.body) return;
  const reader = res.body.getReader();
  const stop = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', stop, { once: true });
  try {
    const mime = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    const declared = mime && !genericTypes.includes(mime) ? mime : undefined;
    if (res.status !== 200 || res.redirected || Number(res.headers.get('content-length')) > maxBytes ||
        (declared && !(kind === 'image' ? imageTypes.includes(declared) : declared === 'application/pdf'))) return;
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) return;
      chunks.push(value);
    }
    signal.throwIfAborted();
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { bytes, declared };
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}

// Restrict the input before letting a general-purpose decoder inspect it.
// In particular, never pass through SVG, videos or an animated first frame.
function stillFormat(bytes: Uint8Array) {
  const head = String.fromCharCode(...bytes.subarray(0, 24));
  if (head.startsWith('\xff\xd8\xff')) return 'jpeg';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') {
    if (head.slice(12, 16) === 'VP8X' && (bytes[20] & 2)) return;
    return 'webp';
  }
  if (head.startsWith('\x89PNG\r\n\x1a\n')) {
    // Some PNG decoders silently ignore APNG animation control chunks.
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 8; i + 12 <= bytes.length; i += 12 + view.getUint32(i)) {
      const chunk = String.fromCharCode(...bytes.subarray(i + 4, i + 8));
      if (chunk === 'acTL') return;
      if (chunk === 'IDAT') return 'png';
    }
  }
}

export async function readPrivateImage(url: string, signal: AbortSignal): Promise<string | undefined> {
  if (signal.aborted) return;
  try {
    const target = signedObject(url);
    if (!target) return;
    const deadline = Date.now() + maxMillis;
    const limit = AbortSignal.any([signal, AbortSignal.timeout(maxMillis)]);
    const file = await download(target, limit, 'image');
    if (!file || limit.aborted) return;
    const format = stillFormat(file.bytes);
    if (!format || (file.declared && file.declared !== 'image/' + format)) return;
    const { default: sharp } = await import('sharp');
    limit.throwIfAborted();
    const image = sharp(file.bytes, {
      failOn: 'warning', limitInputPixels: maxPixels, limitInputChannels: 4, ignoreIcc: true,
    });
    const stop = () => { image.destroy(); };
    limit.addEventListener('abort', stop, { once: true });
    try {
      const info = await image.metadata();
      const seconds = Math.floor((deadline - Date.now()) / 1000);
      if (limit.aborted || seconds < 1 || info.format !== format || (info.pages ?? 1) !== 1 ||
          info.width > 16_384 || info.height > 16_384 || info.width * info.height > maxPixels) return;
      // Apply orientation before dropping all metadata, including GPS tags.
      // Composite transparent line drawings on paper instead of black.
      const jpeg = await image.autoOrient().flatten({ background: '#ffffff' })
        .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
        .timeout({ seconds }).jpeg({ quality: 80 }).toBuffer();
      if (limit.aborted) return;
      const data = 'data:image/jpeg;base64,' + jpeg.toString('base64');
      if (data.length <= maxImageLength) return data;
    } finally {
      limit.removeEventListener('abort', stop);
      stop();
    }
  } catch {
    // Invalid or unavailable media must not leak its URL or metadata.
    return;
  }
}

// Keep the full selected page for structured counts. The normal passage
// window (1,600 characters) is applied only to other pages.
async function pageText(page: PDFPageProxy, signal: AbortSignal) {
  const reader = page.streamTextContent().getReader();
  const stop = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', stop, { once: true });
  let text = '';
  try {
    while (text.length < maxPageChars) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      for (const item of value.items) {
        if (!item.str) continue;
        const part = item.str.slice(0, maxPageChars - text.length).replace(/\s+/g, ' ').trim();
        if (part) text += (text ? ' ' : '') + part;
        if (text.length >= maxPageChars) break;
      }
    }
    return text.slice(0, maxPageChars);
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}

async function preview(page: PDFPageProxy, signal: AbortSignal) {
  const { createCanvas } = await import('@napi-rs/canvas');
  signal.throwIfAborted();
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: maxEdge / Math.max(base.width, base.height) });
  const w = Math.round(viewport.width), h = Math.round(viewport.height);
  if (!(w > 0 && h > 0 && w <= maxEdge && h <= maxEdge)) return;
  const canvas = createCanvas(w, h);
  const render = page.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport, annotationMode: 0 });
  const stop = () => render.cancel();
  signal.addEventListener('abort', stop, { once: true });
  try {
    await render.promise;
    signal.throwIfAborted();
    const image = canvas.toDataURL('image/jpeg', 0.78);
    if (image.length <= maxImageLength) return image;
  } finally {
    signal.removeEventListener('abort', stop);
    canvas.width = canvas.height = 1;
  }
}

async function extract(bytes: Uint8Array, selected: number, question: string, signal: AbortSignal, drawing:boolean, survey:boolean) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  signal.throwIfAborted();
  const task = getDocument({
    data: bytes, verbosity: 0, stopAtErrors: true, useWorkerFetch: false, disableFontFace: true,
    maxImageSize: maxPixels, canvasMaxAreaInBytes: 64 * 1024 * 1024,
    wasmUrl: process.cwd() + '/node_modules/pdfjs-dist/wasm/',
  });
  let cleanup: Promise<void> | undefined;
  const stop = () => { cleanup ??= task.destroy().catch(() => undefined); };
  signal.addEventListener('abort', stop, { once: true });
  try {
    const pdf = await task.promise;
    if (selected > pdf.numPages || pdf.numPages > 9999) return;
    const numbers = [selected];
    for (let n = 1; n <= pdf.numPages && (survey || numbers.length < maxPages); n++) if (n !== selected) numbers.push(n);
    const pages: PageText[] = [];
    let image: string | undefined;
    // Bound a single file's text in memory. The survey checks pageCount
    // against the returned pages and reports any missing or clipped page.
    let chars=0;
    for (const n of numbers) {
      if(survey&&chars>=2_000_000)break;
      signal.throwIfAborted();
      const page = await pdf.getPage(n).catch(() => undefined);
      if (!page) {
        if (n === selected) return;
        continue;
      }
      try {
        const text = await pageText(page, signal);
        chars+=text.length;
        if (!survey && n === selected && (!text||drawing)) image = await preview(page, signal).catch(()=>undefined);
        pages.push({ page: n, text });
      } catch {
        if (n === selected) return;
      } finally {
        page.cleanup();
      }
    }
    signal.throwIfAborted();
    if(survey)return {pages,pageCount:pdf.numPages};
    const extras = passages(pages.slice(1), question, selected).slice(0, 6);
    if (!pages[0]?.text && !image && !extras.length) return;
    return { pages: [pages[0], ...extras], pageCount: pdf.numPages, ...(image ? { images: [image] } : {}) };
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
    await cleanup;
  }
}

export async function readPrivatePdf(
  url: string, question: string, signal: AbortSignal, page: number, drawing=false, survey=false,
): Promise<PdfRead | undefined> {
  if (signal.aborted || !Number.isInteger(page) || page < 1 || page > 9999) return;
  try {
    const target = signedObject(url);
    if (!target) return;
    const limit = AbortSignal.any([signal, AbortSignal.timeout(maxMillis)]);
    const file = await download(target, limit, 'pdf');
    if (!file || limit.aborted || String.fromCharCode(...file.bytes.subarray(0, 5)) !== '%PDF-') return;
    const result = await extract(file.bytes, page, question, limit, drawing, survey);
    if (!limit.aborted) return result;
  } catch {
    // Neither errors containing signed URLs nor document text belong in logs.
    return;
  }
}
