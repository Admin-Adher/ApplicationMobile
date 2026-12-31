import type { AuthenticatedRequest } from '@/lib/server-auth';
import { createUserScopedClient } from '@/lib/server-auth';
import { presignR2Read } from '@/lib/r2';

const RESOURCE_TABLES = new Set([
  'photos',
  'documents',
  'site_plans',
  'regulatory_docs',
  'incidents',
  'journal_entries',
  'inventory_products',
  'visites',
  'messages',
  'reserves',
]);

export type ResolvedPrivateMedia = {
  ref: string;
  assetId: string;
  url: string;
  expiresAt: number;
};

export function isRegistryBackedMediaRef(value: unknown): value is string {
  const ref = String(value ?? '').trim();
  return /^btmedia:\/\/[0-9a-f-]{36}$/i.test(ref)
    || /\/storage\/v1\/object\/public\/(photos|documents)\//i.test(ref)
    || /buildtrack-files\.[^/]*workers\.dev/i.test(ref);
}

export async function resolveAuthorizedMediaRefs(
  auth: AuthenticatedRequest,
  inputRefs: string[],
  expiresIn = 600,
  planHint?: { id: string; assetId?: string },
): Promise<ResolvedPrivateMedia[]> {
  const refs = Array.from(new Set(
    inputRefs.map(value => String(value ?? '').trim()).filter(Boolean),
  )).slice(0, 100);
  if (refs.length === 0) return [];

  const userClient = createUserScopedClient(auth.token);
  if (!userClient) throw new Error('Configuration serveur manquante');
  // The hint only predicts a query, never its result. Check visibility
  // with the current bearer while the registry resolves the resource link.
  const planId = refs.length === 1 ? planHint?.id : undefined;
  const plan = auth.mediaPlan;
  const batch = auth.mediaBatch;
  // The service snapshot is private to this owner and exact ordered request.
  // It only replaces the registry lookup, never the caller's row checks.
  if (batch && (plan || planHint || batch.signal.aborted || auth.mediaGate?.allowed !== true ||
      batch.owner !== auth.authority.userId || batch.refs.length !== refs.length ||
      refs.some((ref, i) => ref !== batch.refs[i]))) return [];
  if (plan && (auth.mediaGate?.allowed !== true || plan.owner !== auth.authority.userId ||
      plan.id !== planId || plan.ref !== refs[0] || !plan.visible)) return [];
  const planVisible = plan ? Promise.resolve(plan.visible) : planId
    ? Promise.resolve(userClient.from('site_plans').select('id').in('id', [planId]))
        .then(({ data, error }) => !error && data?.length === 1 && data[0].id === planId, () => false)
    : undefined;
  let candidates = plan?.candidates ?? batch?.candidates;
  if (!candidates) {
    // A successful explicit overflow still uses the capped registry query.
    const lookup = auth.supabase.rpc('server_get_media_candidates', {
      p_user_id: auth.authority.userId,
      p_refs: refs,
    });
    const { data, error } = await (batch ? lookup.abortSignal?.(batch.signal) ?? lookup : lookup);
    if (error) throw error;
    candidates = Array.isArray(data) ? data : [];
  }
  const referenceFor = (asset: Record<string, any>) => refs.find(ref =>
    ref === `btmedia://${asset.asset_id}`
    || ref.split('?')[0] === asset.legacy_url
    || ref.replace(/^\/?(photos|documents)\//i, '').split('?')[0] === asset.object_key,
  );
  if (batch) {
    batch.signal.throwIfAborted();
    candidates = candidates.filter(row =>
      (row.organization_id === auth.authority.organizationId || auth.authority.isPlatformAdmin) && referenceFor(row));
  }
  const direct = candidates.length === 1 ? candidates[0] : undefined;
  const path = refs[0].split('?')[0];

  const visibleLinks = new Set<string>();
  const linksByTable = new Map<string, Set<string>>();
  for (const row of candidates) {
    const table = String(row.resource_type ?? '');
    const id = String(row.resource_id ?? '');
    if (!RESOURCE_TABLES.has(table) || !id) continue;
    const ids = linksByTable.get(table) ?? new Set<string>();
    ids.add(id);
    linksByTable.set(table, ids);
  }
  await Promise.all(Array.from(linksByTable.entries()).map(async ([table, ids]) => {
    // Only the exact, unambiguous link may use the parallel read. Other
    // assets, indirect links and batches keep the normal per-table check.
    if (planVisible && table === 'site_plans' && direct && direct.resource_id === planId) {
      const matches = (direct.status === 'ready' || direct.status === 'legacy')
        && (!planHint?.assetId || planHint.assetId === direct.asset_id)
        && (refs[0].startsWith('btmedia://')
          ? refs[0] === `btmedia://${direct.asset_id}`
          : path === direct.legacy_url || path.replace(/^\/?(photos|documents)\//i, '') === direct.object_key);
      if (matches && direct.organization_id === auth.authority.organizationId) {
        if (await planVisible) visibleLinks.add(`site_plans:${planId}`);
        return;
      }
      // Only a platform admin's cross-organization lookup can continue to
      // the full per-table check. Never accept a conflicting direct record.
      if (plan && (!matches || !auth.authority.isPlatformAdmin)) return;
    }
    const visibility = userClient
      .from(table)
      .select('id')
      .in('id', Array.from(ids));
    const { data: visible, error: visibilityError } = await (batch ? visibility.abortSignal?.(batch.signal) ?? visibility : visibility);
    if (visibilityError) return;
    for (const row of visible ?? []) visibleLinks.add(`${table}:${String(row.id)}`);
  }));

  batch?.signal.throwIfAborted();
  const byAsset = new Map<string, any[]>();
  for (const row of candidates) {
    if (row.status !== 'ready' && row.status !== 'legacy') continue;
    const rows = byAsset.get(row.asset_id) ?? [];
    rows.push(row);
    byAsset.set(row.asset_id, rows);
  }

  const assets = await Promise.all(Array.from(byAsset.values()).map(async rows => {
    const asset = rows[0];
    if (!rows.some(row => visibleLinks.has(`${row.resource_type}:${row.resource_id}`))) return null;
    const url = await signAuthorizedObject(auth.supabase, asset, expiresIn);
    if (!url) return null;
    const requestedRef = referenceFor(asset) ?? `btmedia://${asset.asset_id}`;
    return {
      ref: requestedRef,
      assetId: String(asset.asset_id),
      url,
      expiresAt: Date.now() + expiresIn * 1000,
    };
  }));
  return assets.filter((asset): asset is ResolvedPrivateMedia => Boolean(asset));
}

export function collectRegistryMediaRefs(value: unknown, output = new Set<string>()): Set<string> {
  if (typeof value === 'string') {
    if (isRegistryBackedMediaRef(value)) output.add(value.trim());
    return output;
  }
  if (Array.isArray(value)) {
    value.forEach(item => collectRegistryMediaRefs(item, output));
    return output;
  }
  if (value && typeof value === 'object') {
    Object.values(value as Record<string, unknown>).forEach(item => collectRegistryMediaRefs(item, output));
  }
  return output;
}

export function replaceResolvedMediaRefs(value: unknown, urls: Map<string, string>): unknown {
  if (typeof value === 'string') return urls.get(value) ?? value;
  if (Array.isArray(value)) return value.map(item => replaceResolvedMediaRefs(item, urls));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .map(([key, item]) => [key, replaceResolvedMediaRefs(item, urls)]),
    );
  }
  return value;
}

// Only after proving the exact registry link is visible to the caller.
export async function signAuthorizedObject(
  client: AuthenticatedRequest['supabase'],
  asset: { provider: string; object_key: string; bucket: string },
  expiresIn: number,
) {
  let url = '';
  if (asset.provider === 'r2') {
    url = (await presignR2Read(asset.object_key, expiresIn)).url;
  } else {
    const { data: signed, error: signError } = await client.storage
      .from(asset.bucket)
      .createSignedUrl(asset.object_key, expiresIn);
    if (signError) return null;
    url = signed?.signedUrl ?? '';
  }
  return url || null;
}
