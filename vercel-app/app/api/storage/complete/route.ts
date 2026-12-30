import { NextRequest, NextResponse } from 'next/server';
import { businessImageEnabled, businessImageKey, businessImageSession } from '../../../../lib/business-image-v3';
import { checkRateLimit } from '@/lib/rateLimit';
import { authenticateRequest, enforcePrivateMediaClient } from '@/lib/server-auth';
import { headR2Object } from '@/lib/r2';

export const dynamic = 'force-dynamic';
export const maxDuration = 20;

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

export async function POST(req: NextRequest) {
  const headers = corsHeaders(req);
  const auth = await authenticateRequest(req);
  if (!auth) return NextResponse.json({ error: 'Session invalide' }, { status: 401, headers });
  const clientGate = await enforcePrivateMediaClient(req, auth.supabase);
  if (!clientGate.allowed) {
    return NextResponse.json({ error: clientGate.reason, ...clientGate }, { status: clientGate.status, headers });
  }

  const rate = checkRateLimit(`storage-complete:${auth.authority.userId}`, 240, 60_000);
  if (!rate.allowed) {
    return NextResponse.json({ error: 'Trop de validations' }, {
      status: 429,
      headers: { ...headers, 'Retry-After': String(rate.retryAfterSeconds) },
    });
  }

  const body = await req.json().catch(() => ({}));
  const assetId = String(body?.assetId ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(assetId)) {
    return NextResponse.json({ error: 'assetId invalide' }, { status: 400, headers });
  }
  const mediaRef = `btmedia://${assetId}`;
  const { data: rows, error: candidateError } = await auth.supabase.rpc('server_get_media_candidates', {
    p_user_id: auth.authority.userId,
    p_refs: [mediaRef],
  });
  const asset = Array.isArray(rows) ? rows[0] : rows;
  if (candidateError) {
    return NextResponse.json({ error: 'Registre média indisponible' }, { status: 503, headers });
  }
  if (!asset || asset.owner_user_id !== auth.authority.userId) {
    return NextResponse.json({ error: 'Média introuvable' }, { status: 404, headers });
  }

  let size: number | undefined;
  let etag: string | undefined;
  let actualContentType: string | undefined;
  if (asset.provider === 'r2') {
    const result = await headR2Object(asset.object_key);
    if (!result.ok) {
      return result.status === 404
        ? NextResponse.json({ error: 'Upload R2 incomplet' }, { status: 409, headers })
        : NextResponse.json({ error: 'Vérification R2 indisponible' }, { status: 503, headers });
    }
    size = result.size;
    etag = result.etag;
    actualContentType = result.contentType;
  } else {
    const { data, error } = await auth.supabase.storage.from(asset.bucket).info(asset.object_key);
    if (error || !data) return NextResponse.json({ error: 'Upload Supabase incomplet' }, { status: 409, headers });
    size = Number(data.metadata?.size ?? data.metadata?.contentLength ?? 0);
    etag = String(data.metadata?.eTag ?? data.metadata?.etag ?? '') || undefined;
    actualContentType = String(data.metadata?.mimetype ?? data.metadata?.contentType ?? '')
      .split(';')[0]
      .trim()
      .toLowerCase() || undefined;
  }
  if (!size || size <= 0) {
    return NextResponse.json({ error: 'Taille du média indéterminée' }, { status: 409, headers });
  }
  const expectedContentType = String(asset.content_type ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (expectedContentType && actualContentType && actualContentType !== expectedContentType) {
    return NextResponse.json({ error: 'Type du média différent de la réservation' }, { status: 409, headers });
  }

  const business = businessImageEnabled(auth) && businessImageKey(asset.organization_id, assetId, asset.object_key);
  const scope = business && asset.provider === 'r2' ? businessImageSession(auth) : undefined;
  if (business && (!scope || (Array.isArray(rows) && rows.length !== 1))) {
    return NextResponse.json({ error: 'Validation privée indisponible' }, { status: 409, headers });
  }
  if (scope && (asset.organization_id !== scope.p_org || asset.asset_id !== assetId ||
      asset.bucket !== 'photos' || !etag || !actualContentType || actualContentType !== expectedContentType)) {
    return NextResponse.json({ error: 'Image non conforme' }, { status: 409, headers });
  }
  const { data: completed, error: completeError } = scope ? await auth.supabase.rpc('server_business_image_v3', {
    ...scope, p_asset: assetId, p_size: size, p_etag: etag,
  }) : await auth.supabase.rpc('server_complete_media_upload', {
    p_user_id: auth.authority.userId,
    p_asset_id: assetId,
    p_actual_size: size,
    p_etag: etag ?? null,
  });
  if (completeError) {
    return NextResponse.json({ error: completeError.message }, { status: 409, headers });
  }
  if (scope && completed !== true) {
    return NextResponse.json({ error: 'Validation impossible' }, { status: 409, headers });
  }
  if (completed !== true) {
    // A previous attempt may have committed while its response was lost.
    // The RPC above has already checked ownership, active membership and size.
    const { data: ready, error: readyError } = await auth.supabase
      .from('tenant_media_objects')
      .select('id')
      .eq('id', assetId)
      .eq('owner_user_id', auth.authority.userId)
      .eq('status', 'ready')
      .maybeSingle();
    if (readyError) {
      return NextResponse.json({ error: 'État du média indisponible' }, { status: 503, headers });
    }
    if (!ready) {
      return NextResponse.json({ error: 'Validation impossible' }, { status: 409, headers });
    }
  }
  return NextResponse.json({ ok: true, mediaRef, size }, { headers });
}
