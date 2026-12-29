import { Platform } from 'react-native';
import type { SitePlan } from '../constants/types';
import { canonicalApiBaseUrl } from './apiBase';
import { privateMediaClientHeaders } from './clientVersion';
import { getSupabaseAuthenticatedSession } from './supabaseRest';
import { nativePlanSyncV3 } from './nativePlanSyncV3';

export type MediaOwner = NonNullable<Parameters<typeof nativePlanSyncV3>[0]> & { companyId?: string | null };
type Grant = { ref:string; assetId:string; url:string; expiresAt:number };
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const unavailable = () => Error('Accès au PDF indisponible. Vérifiez le compte et la connexion.');

// Persisted JSON has no TypeScript guarantees. Apply the same identifier
// and deadline checks when reopening a cached file as for a fresh grant.
export function validPilotGrant(ref:string, assetId:unknown, expiresAt:unknown, now:number) {
  return typeof assetId === 'string' && uuid.test(assetId) &&
    (!ref.startsWith('btmedia://') || ref.slice(10) === assetId) &&
    typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt) &&
    expiresAt > now && expiresAt <= now + 180_000;
}

// Selection is independent of readiness. A missing sync or site setting must
// reject the request inside the pilot, never select the legacy media resolver.
export function nativePlanMediaV3(owner: MediaOwner | null | undefined) {
  const org = process.env.EXPO_PUBLIC_PLAN_MEDIA_V3_ORG;
  return (Platform.OS === 'android' || Platform.OS === 'ios') &&
    !!org && org !== '*' && org === owner?.organizationId;
}

export function mediaRevision(owner: MediaOwner, plan: SitePlan) {
  const ref = plan.uri;
  const site = process.env.EXPO_PUBLIC_PLAN_MEDIA_V3_SITE;
  if (!nativePlanMediaV3(owner) || !nativePlanSyncV3(owner) || !uuid.test(owner.id) ||
      !uuid.test(owner.organizationId ?? '') || !['admin','conducteur','chef_equipe'].includes(owner.role) ||
      !site || site === '*' || site.trim() !== site ||
      site !== plan.chantierId || !plan.id || plan.id.trim() !== plan.id || plan.id.length > 255 ||
      plan.deletedAt || plan.fileDeletedAt || plan.replacedByPlanId || plan.isLatestRevision === false ||
      (plan.fileType && plan.fileType !== 'pdf') ||
      !ref || ref.length > 4096 || /[?#\\\x00-\x1f\x7f]/.test(ref) || ref.trim() !== ref ||
      !(ref.startsWith('btmedia://') && uuid.test(ref.slice(10)) ||
        /^https:\/\/[a-z\d.-]+\/.+/i.test(ref) || /^\/?documents\/[^:]+$/i.test(ref))) {
    throw unavailable();
  }
  return JSON.stringify([owner.id, owner.organizationId, owner.role, owner.companyId,
    site, plan.id, ref, plan.uploadedAt, plan.revisionCode, plan.revisionNumber]);
}

function signedR2(value:string, remainingMs:number) {
  if (typeof value !== 'string' || value.length > 16384 ||
      !/^https:\/\/(?:[a-z\d]+|[a-f\d]{32}\.eu)\.r2\.cloudflarestorage\.com\/[^?#\\\s]+\?[^#\\\s]+$/i.test(value)) return false;
  const query = value.slice(value.indexOf('?') + 1).split('&');
  return query.filter(item => item.startsWith('X-Amz-Signature=')).length === 1 &&
    query.some(item => /^X-Amz-Signature=[a-f0-9]{64}$/i.test(item)) &&
    query.filter(item => item.startsWith('X-Amz-Expires=')).length === 1 &&
    query.some(item => /^X-Amz-Expires=(?:[6-9]\d|1[0-7]\d|180)$/.test(item) &&
      Number(item.split('=')[1]) * 1000 >= remainingMs);
}

export async function resolvePilotPdfs(
  owner: MediaOwner, plans: SitePlan[], current: () => boolean,
): Promise<Grant[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const origin = canonicalApiBaseUrl();
    if (!/^https:\/\/[a-z\d.-]+(?::\d+)?$/i.test(origin) || !plans.length ||
        plans.length > 100 || new Set(plans.map(p => p.id)).size !== plans.length) throw unavailable();
    const revisions = plans.map(p => mediaRevision(owner,p));
    function check() {
      if (!current() || controller.signal.aborted ||
          plans.some((p,i) => mediaRevision(owner,p) !== revisions[i])) throw unavailable();
    }
    const body = JSON.stringify({ site:plans[0].chantierId, plans:plans.map(p => ({id:p.id,ref:p.uri})) });
    if (encodeURIComponent(body).replace(/%../g, '.').length > 65536) throw unavailable();
    check();
    const session = await getSupabaseAuthenticatedSession();
    check();
    if (session?.userId !== owner.id || !session.accessToken || /\s/.test(session.accessToken)) throw unavailable();
    const endpoint = origin + '/api/plan-media-v3';
    const response = await fetch(endpoint, {
      method:'POST', credentials:'omit', cache:'no-store', redirect:'error', signal:controller.signal,
      headers:{...privateMediaClientHeaders(), 'Content-Type':'application/json',
        Accept:'application/json', Authorization:'Bearer ' + session.accessToken}, body,
    });
    check();
    if (response.status !== 200 || response.redirected || (response.url && response.url !== endpoint)) throw unavailable();
    const parsed = await response.json();
    check();
    if (!parsed || Object.keys(parsed).length !== 1 || !Array.isArray(parsed.assets) ||
        parsed.assets.length !== plans.length) throw unavailable();
    const verified = await getSupabaseAuthenticatedSession();
    check();
    if (verified?.userId !== owner.id || verified.accessToken !== session.accessToken) throw unavailable();
    const now = Date.now();
    return parsed.assets.map((asset:Grant, index:number) => {
      if (!asset || Object.keys(asset).sort().join(',') !== 'assetId,expiresAt,ref,url' ||
          asset.ref !== plans[index].uri || !validPilotGrant(asset.ref,asset.assetId,asset.expiresAt,now) ||
          !signedR2(asset.url,asset.expiresAt-now)) throw unavailable();
      return asset;
    });
  } catch {
    // Network and file errors can contain private URLs. Do not retain, log or retry them.
    throw unavailable();
  } finally { clearTimeout(timer); }
}
