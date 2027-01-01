import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit } from '@/lib/rateLimit';
import { authenticateRequest, enforcePrivateMediaClient } from '@/lib/server-auth';
import { resolveAuthorizedMediaRefs } from '@/lib/private-media-server';

export const dynamic = 'force-dynamic';
export const maxDuration = 45;

function corsHeaders(req: NextRequest) {
  const origin = req.headers.get('origin') ?? '';
  const allowed = [
    process.env.EXPO_PUBLIC_APP_URL,
    process.env.NEXT_PUBLIC_APP_URL,
    'https://buildtrack-mobile.vercel.app',
    'http://localhost:5000',
    'http://localhost:3000',
  ].filter(Boolean) as string[];
  return {
    'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : allowed[0],
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-BuildTrack-Client, X-BuildTrack-Client-Version, X-BuildTrack-Build, X-BuildTrack-Media-Protocol',
  };
}

export async function OPTIONS(req: NextRequest) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(req) });
}

function planId(value: unknown) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : undefined;
}

// Only the body distinguishes a web PDF from a batch. Bound the unauthenticated
// probe, including chunked requests. Leave the original stream available for
// the normal authenticated reader if the probe cannot classify it.
async function smallPlan(req: NextRequest) {
  const limit = 4096;
  if (!req.body || req.signal.aborted || Number(req.headers.get('content-length')) > limit ||
      req.headers.has('content-encoding') || req.headers.get('content-type')?.split(';')[0] !== 'application/json') return;
  const reader = req.clone().body?.getReader();
  if (!reader) return;
  const bytes = new Uint8Array(limit);
  let size = 0;
  const stop = () => { void reader.cancel().catch(() => {}); };
  req.signal.addEventListener('abort', stop, {once:true});
  try {
    while (!req.signal.aborted) {
      const {done, value} = await reader.read();
      if (done) {
        const body = JSON.parse(new TextDecoder().decode(bytes.subarray(0, size)));
        const id = planId(body?.planHint);
        if (id && Array.isArray(body.refs) && body.refs.length === 1 && typeof body.refs[0] === 'string') {
          const ref: string = body.refs[0].trim();
          if (ref) return {id, ref};
        }
        return;
      }
      if (!value.length || size + value.length > limit) return;
      bytes.set(value, size);
      size += value.length;
    }
  } catch { return; }
  finally {
    req.signal.removeEventListener('abort', stop);
    stop();
  }
}

export async function POST(req: NextRequest) {
  const headers = { ...corsHeaders(req), 'Cache-Control': 'private, no-store' };
  if (req.signal.aborted) return new NextResponse(null,{status:499});

  // Only a verified owner can incur the single charge for this request.
  let predicted: Awaited<ReturnType<typeof smallPlan>>;
  async function parse(owner: string) {
    const rate = checkRateLimit(`storage-resolve:${owner}`, 180, 60_000);
    if (rate.allowed && !req.signal.aborted && predicted)
      return {owner, rate, refs:[predicted.ref], hint:{id:predicted.id}, webBatch:false};
    const body = rate.allowed && !req.signal.aborted ? await req.json().catch(() => ({})) : undefined;
    const refs = Array.from(new Set<string>(
      (Array.isArray(body?.refs) ? body.refs : [])
        .map((value: unknown) => String(value ?? '').trim())
        .filter(Boolean),
    )).slice(0, 100);
    const id = refs.length === 1 ? planId(body?.planHint) : undefined;
    const hint = id ? {id} : undefined;
    const webBatch = body?.webBatch === true && body.planHint === undefined && refs.length > 0;
    return {owner, rate, refs, hint, webBatch};
  }
  let batch: ReturnType<typeof parse> | undefined;
  const getBatch = (owner: string) => batch ??= parse(owner);
  const readWebMedia = async (owner: string) => {
    const { hint, refs, webBatch } = await getBatch(owner);
    if (hint) return { id: hint.id, ref: refs[0] };
    if (webBatch) return { refs };
  };
  let auth: Awaited<ReturnType<typeof authenticateRequest>>;
  try {
    auth = await authenticateRequest(req, undefined, {
      checkMediaClient: true,
      ...(req.headers.get('x-buildtrack-client') === 'web' ? {
        readWebMedia, reportUnavailable: true, predictWebPlan: async () => (predicted = await smallPlan(req)),
      } : {}),
    });
  } catch {
    if (req.signal.aborted) return new NextResponse(null,{status:499});
    return NextResponse.json({error:'Vérification temporairement indisponible'}, {status:503,headers});
  }
  if (req.signal.aborted) return new NextResponse(null,{status:499});
  if (!auth) return NextResponse.json({ error: 'Session invalide' }, { status: 401, headers });
  const clientGate = auth.mediaGate ?? await enforcePrivateMediaClient(req, auth.supabase);
  if (!clientGate.allowed) {
    return NextResponse.json({ error: clientGate.reason, ...clientGate }, { status: clientGate.status, headers });
  }

  const { owner, rate, refs, hint } = await getBatch(auth.authority.userId);
  if (owner !== auth.authority.userId) return NextResponse.json({ error: 'Session invalide' }, { status: 401, headers });
  if (req.signal.aborted) return new NextResponse(null,{status:499});
  if (!rate.allowed) {
    return NextResponse.json({ error: 'Trop de résolutions' }, {
      status: 429,
      headers: { ...headers, 'Retry-After': String(rate.retryAfterSeconds) },
    });
  }

  if (refs.length === 0) return NextResponse.json({ assets: [] }, { headers });

  try {
    // Only predict an indexed lookup. The server independently checks
    // membership, exact registry link, asset status and caller visibility.
    const assets = hint ? await resolveAuthorizedMediaRefs(auth, refs, 600, hint)
      : await resolveAuthorizedMediaRefs(auth, refs, 600);
    if (req.signal.aborted) return new NextResponse(null,{status:499});
    return NextResponse.json({ assets }, { headers });
  } catch (error: any) {
    if (req.signal.aborted) return new NextResponse(null,{status:499});
    return NextResponse.json({ error: error?.message ?? 'Résolution impossible' }, { status: 400, headers });
  }
}
