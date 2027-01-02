import { isDocumentPath } from '../../../../lib/plan-pdf-transport';
import { checkRateLimit } from '../../../../lib/rateLimit';

export const dynamic = 'force-dynamic';
export const maxDuration = 45;

const privacy = {
  'Cache-Control': 'private, no-store, no-transform',
  'Vary': 'Authorization, Range',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
};
const fail = (status: number) => new Response(null, {status, headers: privacy});

// Never mint or renew access here. The exact GET issued by the authenticated
// resolver must still pass R2 signature, scope and expiration checks on every
// request, including ranges. There is no fallback to server credentials.
function readGrant(req: Request) {
  const account = process.env.R2_ACCOUNT_ID?.trim();
  const bucket = process.env.R2_BUCKET?.trim();
  const key = process.env.R2_ACCESS_KEY_ID?.trim();
  const auth = req.headers.get('authorization');
  if (!account || !bucket || !key || !auth?.startsWith('PlanPDF ')) return;
  const raw = auth.slice(8);
  const origin = 'https://' + account + '.r2.cloudflarestorage.com';
  if (!raw.startsWith(origin + '/') || raw.length > 4096 || /[\s\\#]/.test(raw)) return;
  const url = new URL(raw);
  if (url.origin !== origin || url.href !== raw || !url.pathname.startsWith('/' + bucket + '/') ||
      !isDocumentPath(url.pathname.slice(bucket.length+1)) ||
      !/\.pdf$/i.test(url.pathname) || /%2f|%5c|%00/i.test(url.pathname)) return;
  const q = url.searchParams;
  const date = q.get('X-Amz-Date') ?? '';
  const ttl = q.get('X-Amz-Expires') ?? '';
  if (Array.from(q).length !== 6 || !/^\d{8}T\d{6}Z$/.test(date) || !/^\d{1,3}$/.test(ttl) ||
      Number(ttl) < 1 || Number(ttl) > 900 ||
      q.get('X-Amz-Credential') !== key + '/' + date.slice(0,8) + '/auto/s3/aws4_request' ||
      q.get('X-Amz-Algorithm') !== 'AWS4-HMAC-SHA256' || q.get('X-Amz-SignedHeaders') !== 'host' ||
      !/^[a-f0-9]{64}$/.test(q.get('X-Amz-Signature') ?? '')) return;
  return url;
}

export async function GET(req: Request) {
  const site = req.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return fail(403);
  const grant = readGrant(req);
  if (!grant) return fail(403);
  const range = req.headers.get('range');
  if (range !== null && !/^bytes=\d{1,12}-\d{0,12}$/.test(range)) return fail(416);
  if (!checkRateLimit('plan-pdf:' + (req.headers.get('x-real-ip') || 'unknown'), 1200, 60_000).allowed) return fail(429);
  try {
    const source = await fetch(grant, {
      method:'GET', redirect:'error', credentials:'omit', cache:'no-store',
      signal:AbortSignal.any([req.signal, AbortSignal.timeout(40_000)]),
      headers: { 'Accept-Encoding':'identity', ...(range ? {Range:range} : {}) },
    });
    const partial = range && source.status === 206 && source.headers.has('content-range');
    const mime = source.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!source.body || source.redirected || (source.status !== 200 && !partial) ||
        (mime && mime !== 'application/pdf' && mime !== 'application/octet-stream') ||
        (source.headers.get('content-encoding') || 'identity') !== 'identity') {
      void source.body?.cancel().catch(() => {});
      return fail([401,403,404,416,429].includes(source.status) ? source.status : 502);
    }
    const headers = new Headers({...privacy, 'Content-Type':'application/pdf', 'Content-Disposition':'attachment'});
    for (const name of ['accept-ranges','content-length','content-range']) {
      const value = source.headers.get(name);
      if (value) headers.set(name,value);
    }
    return new Response(source.body, {status:source.status, headers});
  } catch {
    return fail(req.signal.aborted ? 499 : 502);
  }
}
