import { r2Client } from './r2-signing';
import { dualStorage } from '../../cloudflare/plan-exclusion-storage-v3.dual.mjs';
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

const PRESIGN_MAX_READ_SECONDS = 900;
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
  const dual=dualStorage(process.env,'server');
  if(!dual&&raw===undefined&&pin===undefined&&process.env.PLAN_WRITES_V3_MODE!=='active')return;
  const digest=(value:string)=>createHash('sha256').update(value,'utf8').digest('hex');
  if(!raw||raw.length>65000||!pin||!/^[a-f0-9]{64}$/.test(pin)||digest(raw)!==pin)
    throw Error('R2_WRITE_GUARD');
  const keys=raw.split(',');
  if(!keys.every((v,i)=>/^[a-f0-9]{64}$/.test(v)&&(!i||keys[i-1]<v)))throw Error('R2_WRITE_GUARD');
  return {pin,dual,locked:(key:string)=>keys.includes(digest(key))};
}

// Once the immutable EU inventory is selected, no legacy signer or
// helper (including preparation, old clients and cleanup) can use any
// of these documents. Reject path aliases before the URL is normalized.
function requireSourceAccess(key:string,read=false) {
  const guard=sourceGuard();
  if(read&&!guard?.dual)return;
  if(guard&&(typeof key!=='string'||/[\\\x00-\x1f\x7f]/.test(key)||
     key.split('/').some(s=>!s||s==='.'||s==='..')||guard.locked(key)))
    throw Error(read?'R2_READ_GUARD':'R2_WRITE_GUARD');
}

// Veto only. The caller must still check its own allowlist or signature.
// A historical public Worker can map aliases to keys, so it cannot serve
// as evidence of a particular object. Its deployment must also be retired.
export function legacyR2UrlAllowed(url:URL):boolean {
  try {
    if(!dualStorage(process.env,'server'))return true;
    const prefix='/'+env('R2_BUCKET')+'/';
    if(url.protocol!=='https:'||url.host!==r2EndpointHost()||url.host===r2PublicHost()||
      url.username||url.password||url.hash||!url.pathname.startsWith(prefix))return false;
    const encoded=url.pathname.slice(prefix.length);
    if(/%2f|%5c|%25/i.test(encoded))return false;
    requireSourceAccess(decodeURIComponent(encoded),true);
    return true;
  }catch{return false;}
}

// Private signed probe only. Never return storage keys or credentials.
export function uploadGuardPin() {
  if(!isR2Configured()||PRESIGN_EXPIRES_SECONDS!==600||PRESIGN_MAX_READ_SECONDS!==900)throw Error('R2_WRITE_GUARD');
  return sourceGuard()?.pin;
}

export async function presignR2Upload(
  key: string,
  contentType: string,
  createOnly = false,
): Promise<{ uploadUrl: string; expiresIn: number }> {
  requireSourceAccess(key);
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
  requireSourceAccess(key,true);
  const ttl = Math.max(60, Math.min(PRESIGN_MAX_READ_SECONDS, Math.trunc(expiresIn)));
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
    requireSourceAccess(key,true);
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
  try { requireSourceAccess(key); } catch { return {ok:false,error:'R2_WRITE_GUARD'}; }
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
  requireSourceAccess(key,true);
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
