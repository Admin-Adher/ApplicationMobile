import type { AuthenticatedRequest } from '@/lib/server-auth';
import { createUserScopedClient } from '@/lib/server-auth';
import { presignR2Read } from '@/lib/r2';
import {euEnabled,readVerifiedReplica,revisionFields} from './eu-replica';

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
  const useEu=euEnabled(auth.mediaPlatform);
  const fields=(table:string)=>useEu && table==='site_plans'?revisionFields:'id';
  const revisions=new Map<string,Record<string,any>>();
  const planId = !auth.mediaBatch && refs.length === 1 ? planHint?.id : undefined;
  const planVisible = planId
    ? Promise.resolve(userClient.from('site_plans').select(fields('site_plans')).in('id', [planId]))
        .then(({ data, error }) => {
          const row=data?.[0] as unknown as Record<string,any>|undefined;
          if(error||data?.length!==1||!row||row.id!==planId)return false;
          if(useEu)revisions.set(planId,row);
          return true;
        }, () => false)
    : undefined;
  // The combined RPC is a registry lookup only. No caller-scoped visibility
  // checks are skipped. The result belongs to this user and exact batch.
  const batch = auth.mediaBatch;
  let candidates: any[];
  if (batch) {
    if (auth.mediaGate?.allowed !== true || batch.owner !== auth.authority.userId ||
        batch.refs.length !== refs.length || refs.some((ref,i)=>ref !== batch.refs[i])) {
      throw new Error('Media request mismatch');
    }
    candidates = batch.candidates;
  } else {
    const { data, error } = await auth.supabase.rpc('server_get_media_candidates', {
      p_user_id: auth.authority.userId,
      p_refs: refs,
    });
    if (error) throw error;
    candidates = Array.isArray(data) ? data : [];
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
    if (planVisible && table === 'site_plans' && direct?.resource_id === planId
        && direct.organization_id === auth.authority.organizationId
        && (direct.status === 'ready' || direct.status === 'legacy')
        && (!planHint?.assetId || planHint.assetId === direct.asset_id)
        && (refs[0].startsWith('btmedia://')
          ? refs[0] === `btmedia://${direct.asset_id}`
          : path === direct.legacy_url || path.replace(/^\/?(photos|documents)\//i, '') === direct.object_key)) {
      if (await planVisible) visibleLinks.add(`site_plans:${planId}`);
      return;
    }
    const { data: visible, error: visibilityError } = await userClient
      .from(table)
      .select(fields(table))
      .in('id', Array.from(ids));
    if (visibilityError) return;
    for (const row of (visible ?? []) as unknown as Record<string,any>[]) {
      visibleLinks.add(`${table}:${String(row.id)}`);
      if(useEu && table==='site_plans')revisions.set(String(row.id),row);
    }
  }));

  const byAsset = new Map<string, any[]>();
  for (const row of candidates) {
    if (row.status !== 'ready' && row.status !== 'legacy') continue;
    const rows = byAsset.get(row.asset_id) ?? [];
    rows.push(row);
    byAsset.set(row.asset_id, rows);
  }

  const assets = await Promise.all(Array.from(byAsset.values()).map(async rows => {
    const asset = rows.find(row=>visibleLinks.has(`${row.resource_type}:${row.resource_id}`));
    if(!asset)return null;
    const revision=asset.resource_type==='site_plans'?revisions.get(asset.resource_id):undefined;
    const url = await signAuthorizedObject(auth.supabase, asset, expiresIn, useEu?{revision}:undefined);
    if (!url) return null;
    const requestedRef = refs.find(ref =>
      ref === `btmedia://${asset.asset_id}`
      || ref.split('?')[0] === asset.legacy_url
      || ref.replace(/^\/?(photos|documents)\//i, '').split('?')[0] === asset.object_key,
    ) ?? `btmedia://${asset.asset_id}`;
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
  replica?: {revision?: Record<string,any>},
) {
  if(replica) {
    const signed=await readVerifiedReplica(asset,expiresIn,replica.revision);
    if(signed)return signed;
  }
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
