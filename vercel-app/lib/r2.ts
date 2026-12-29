import { r2Client } from './r2-signing';
import { createHash } from 'node:crypto';

// ─────────────────────────────────────────────────────────────────────────────
// Cloudflare R2 — stockage de fichiers (photos, plans, documents).
//
// Architecture « hybride » :
//   - Écriture : le client (mobile/web) demande une URL présignée PUT à
//     /api/storage/presign (auth Bearer), puis uploade directement vers
//     l'endpoint S3 de R2. Aucun octet ne transite par Vercel.
//   - Lecture : l'API canonique vérifie le tenant et la ressource, puis émet
//     une URL S3 GET de courte durée. Aucune URL publique n'est persistée.
//
// Si les variables R2_* ne sont pas configurées, le registre réserve un objet
// dans un bucket Supabase privé. Aucun chemin public de repli n'est utilisé.
//
// Variables d'environnement (Vercel) :
//   R2_ACCOUNT_ID        — id du compte Cloudflare
//   R2_ACCESS_KEY_ID     — token API R2 (Object Read & Write sur le bucket)
//   R2_SECRET_ACCESS_KEY
//   R2_BUCKET            — ex. buildtrack-files
//   R2_PUBLIC_BASE_URL   — hôte historique, lecture seule pendant la migration
// ─────────────────────────────────────────────────────────────────────────────

const PRESIGN_EXPIRES_SECONDS = 600; // 10 min — large pour les connexions chantier

function env(name: string): string {
  return String(process.env[name] ?? '').trim();
}

export function isR2Configured(): boolean {
  return Boolean(
    env('R2_ACCOUNT_ID') &&
    env('R2_ACCESS_KEY_ID') &&
    env('R2_SECRET_ACCESS_KEY') &&
    env('R2_BUCKET')
  );
}

export function r2PublicBaseUrl(): string {
  return env('R2_PUBLIC_BASE_URL').replace(/\/+$/, '');
}

export function r2PublicHost(): string | null {
  try {
    return new URL(r2PublicBaseUrl()).host || null;
  } catch {
    return null;
  }
}

function r2Endpoint(): string {
  return `https://${env('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`;
}

export function r2EndpointHost(): string | null {
  try {
    return new URL(r2Endpoint()).host || null;
  } catch {
    return null;
  }
}

// Encode chaque segment du chemin sans toucher aux « / » (clé S3).
function encodeKey(key: string): string {
  return key.split('/').map(encodeURIComponent).join('/');
}

// Applied at the last common point for uploads, user deletes and media GC.
// Only exact object keys are pinned. The legacy bucket also serves other sites.
function sourceGuard() {
  const raw=process.env.PLAN_SOURCE_R2_KEYS,pin=process.env.PLAN_SOURCE_R2_PIN;
  if(raw===undefined&&pin===undefined&&process.env.PLAN_WRITES_V3_MODE!=='active')return;
  const digest=(value:string)=>createHash('sha256').update(value,'utf8').digest('hex');
  if(!raw||raw.length>65000||!pin||!/^[a-f0-9]{64}$/.test(pin)||digest(raw)!==pin)
    throw Error('R2_WRITE_GUARD');
  const keys=raw.split(',');
  if(!keys.every((v,i)=>/^[a-f0-9]{64}$/.test(v)&&(!i||keys[i-1]<v)))throw Error('R2_WRITE_GUARD');
  return {pin,locked:(key:string)=>keys.includes(digest(key))};
}

function requireWritableObject(key:string) {
  const guard=sourceGuard();
  if(guard&&(typeof key!=='string'||/[\\\x00-\x1f\x7f]/.test(key)||
     key.split('/').some(s=>!s||s==='.'||s==='..')||guard.locked(key)))
    throw Error('R2_WRITE_GUARD');
}

// Private signed probe only. Never return storage keys or credentials.
export function uploadGuardPin() {
  if(!isR2Configured()||PRESIGN_EXPIRES_SECONDS!==600)throw Error('R2_WRITE_GUARD');
  return sourceGuard()?.pin;
}

export async function presignR2Upload(
  key: string,
  contentType: string,
  createOnly = false,
): Promise<{ uploadUrl: string; expiresIn: number }> {
  requireWritableObject(key);
  const url = new URL(`${r2Endpoint()}/${env('R2_BUCKET')}/${encodeKey(key)}`);
  url.searchParams.set('X-Amz-Expires', String(PRESIGN_EXPIRES_SECONDS));
  const signed = await r2Client().sign(
    new Request(url.toString(), {
      method: 'PUT',
      headers: { 'Content-Type': contentType, ...(createOnly && { 'If-None-Match': '*' }) },
    }),
    { aws: { signQuery: true, allHeaders: createOnly } }
  );
  if (createOnly) {
    const names = new URL(signed.url).searchParams.get('X-Amz-SignedHeaders')?.split(';');
    if (!names?.includes('if-none-match') || !names.includes('content-type')) throw Error('R2_CREATE_ONLY');
  }
  return {
    uploadUrl: signed.url,
    expiresIn: PRESIGN_EXPIRES_SECONDS,
  };
}

export async function presignR2Read(
  key: string,
  expiresIn = PRESIGN_EXPIRES_SECONDS,
): Promise<{ url: string; expiresIn: number }> {
  const ttl = Math.max(60, Math.min(900, Math.trunc(expiresIn)));
  const url = new URL(`${r2Endpoint()}/${env('R2_BUCKET')}/${encodeKey(key)}`);
  url.searchParams.set('X-Amz-Expires', String(ttl));
  const signed = await r2Client().sign(
    new Request(url.toString(), { method: 'GET' }),
    { aws: { signQuery: true } },
  );
  return { url: signed.url, expiresIn: ttl };
}

export async function headR2Object(
  key: string, signal?: AbortSignal,
): Promise<{ ok: boolean; size?: number; etag?: string; contentType?: string; lastModified?: string; contentEncoding?: string; status?: number; error?: string }> {
  try {
    const response = await r2Client().fetch(
      `${r2Endpoint()}/${env('R2_BUCKET')}/${encodeKey(key)}`,
      { method: 'HEAD', signal, redirect: 'error', cache: 'no-store', credentials: 'omit' },
    );
    if (!response.ok) return { ok: false, status: response.status, error: `HTTP ${response.status}` };
    const size = Number(response.headers.get('content-length') ?? '');
    return {
      ok: true,
      size: Number.isFinite(size) ? size : undefined,
      etag: response.headers.get('etag')?.replace(/^\"|\"$/g, '') || undefined,
      lastModified: response.headers.get('last-modified') || undefined,
      contentEncoding: response.headers.get('content-encoding') || undefined,
      contentType: response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() || undefined,
    };
  } catch (error: any) {
    return { ok: false, error: error?.message ?? String(error) };
  }
}

export async function deleteR2Object(key: string): Promise<{ ok: boolean; error?: string }> {
  try { requireWritableObject(key); } catch { return {ok:false,error:'R2_WRITE_GUARD'}; }
  try {
    const response = await r2Client().fetch(
      `${r2Endpoint()}/${env('R2_BUCKET')}/${encodeKey(key)}`,
      { method: 'DELETE' }
    );
    // S3 renvoie 204 même si l'objet n'existe pas — idempotent.
    if (response.status === 204 || response.ok) return { ok: true };
    const body = await response.text().catch(() => '');
    return { ok: false, error: `HTTP ${response.status} ${body.slice(0, 200)}` };
  } catch (err: any) {
    return { ok: false, error: err?.message ?? String(err) };
  }
}

// Server-only conditional GET. No public/presigned URL, redirect or storage
// fallback. Callers must validate the response before serving a single byte.
export async function getPinnedR2Photo(key: string, etag: string, signal: AbortSignal): Promise<Response> {
  const bucket = env('R2_BUCKET');
  if (!isR2Configured() || !/^[a-z0-9]+$/.test(env('R2_ACCOUNT_ID')) ||
      !/^[a-z0-9][a-z0-9-]*$/.test(bucket) || !/^[a-zA-Z0-9._-]{1,128}$/.test(etag) ||
      /[\\?#\x00-\x1f\x7f]/.test(key) || key.includes('://') ||
      key.split('/').some(s => !s || s === '.' || s === '..')) throw Error('PHOTO_OBJECT');
  const request = await r2Client().sign(`${r2Endpoint()}/${bucket}/${encodeKey(key)}`, {
    method: 'GET', headers: { 'If-Match': '"' + etag + '"' },
  });
  return fetch(request, { signal, cache: 'no-store', redirect: 'error', credentials: 'omit' });
}
