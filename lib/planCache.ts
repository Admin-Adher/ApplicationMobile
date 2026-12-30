import type { SitePlan } from '../constants/types';
import type { MediaOwner } from './nativePlanMediaV3';
import { offlinePlanTransfer } from './offlinePlanTransfers';
import { pendingPlanRead } from './planReadPriority';
import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { currentMediaCacheUserId, isManagedMediaRef, resolveMediaRef, resolveMediaRefs } from './media';
import { resolvePlanCacheScope, resolvePlanDisplaySource } from './planDisplay';
import { supabase } from './supabase';

const LEGACY_CACHE_DIR = `${FileSystem.documentDirectory ?? ''}plans_cache/`;
const CACHE_ROOT = `${FileSystem.documentDirectory ?? ''}plans_cache_v2/`;
const MAX_CACHE_SIZE = 500 * 1024 * 1024;
const PLAN_DOWNLOAD_TIMEOUT_MS = 20_000;
const inFlightDownloads = new Map<string, Promise<{ localUri: string; fromCache: boolean }>>();
const manifestMutationQueues = new Map<string, Promise<void>>();
// Only this process can own live transfers. A persisted pending marker
// still denies offline access after a restart but cannot block a new sync.
const activePilotBatches = new Set<string>();
let legacyCleanup: Promise<void> | null = null;
let cacheGeneration = 0;

type ManifestEntry = {
  url: string;
  size: number;
  lastAccess: number;
  filename: string;
  pending?: string;
  assetId?: string;
  expiresAt?: number;
};

type Manifest = {
  version: 2;
  entries: Record<string, ManifestEntry>;
};

async function currentUserScope(): Promise<string | null> {
  return resolvePlanCacheScope(currentMediaCacheUserId(), async () => {
    const { data } = await supabase.auth.getSession();
    return data.session?.user?.id ?? null;
  });
}

function cacheDir(scope: string): string {
  return `${CACHE_ROOT}${scope}/`;
}

function manifestPath(scope: string): string {
  return `${cacheDir(scope)}.manifest.json`;
}

async function removeLegacyUnscopedCache(): Promise<void> {
  if (Platform.OS === 'web' || !FileSystem.documentDirectory) return;
  if (!legacyCleanup) {
    legacyCleanup = FileSystem.deleteAsync(LEGACY_CACHE_DIR, { idempotent: true }).catch(() => {});
  }
  await legacyCleanup;
}

function hashUrl(url: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < url.length; index += 1) {
    hash ^= url.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function extensionOf(url: string): string {
  const clean = url.split('?')[0].split('#')[0];
  return clean.match(/\.([a-zA-Z0-9]{2,5})$/)?.[1]?.toLowerCase() ?? 'bin';
}

function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label} timeout after ${PLAN_DOWNLOAD_TIMEOUT_MS}ms`)),
      PLAN_DOWNLOAD_TIMEOUT_MS,
    );
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function ensureCacheDir(scope: string): Promise<void> {
  if (Platform.OS === 'web' || !FileSystem.documentDirectory) return;
  await removeLegacyUnscopedCache();
  const directory = cacheDir(scope);
  const info = await FileSystem.getInfoAsync(directory).catch(() => null);
  if (!info?.exists) {
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
  }
}

async function loadManifest(scope: string): Promise<Manifest> {
  if (Platform.OS === 'web') return { version: 2, entries: {} };
  await removeLegacyUnscopedCache();
  try {
    const path = manifestPath(scope);
    const info = await FileSystem.getInfoAsync(path);
    if (!info.exists) return { version: 2, entries: {} };
    const parsed = JSON.parse(await FileSystem.readAsStringAsync(path));
    if (parsed?.version === 2 && parsed.entries && typeof parsed.entries === 'object') {
      return parsed as Manifest;
    }
  } catch (error) {
    if (scope.startsWith('media3-')) throw Error('Cache indisponible.');
    console.warn('[planCache] loadManifest failed:', error);
  }
  return { version: 2, entries: {} };
}

async function saveManifest(scope: string, manifest: Manifest): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await ensureCacheDir(scope);
    await FileSystem.writeAsStringAsync(manifestPath(scope), JSON.stringify(manifest));
  } catch (error) {
    if (scope.startsWith('media3-')) throw Error('Cache indisponible.');
    console.warn('[planCache] saveManifest failed:', error);
    throw error;
  }
}

/** Serializes every read-modify-write cycle for one account's manifest. */
async function mutateManifest(
  scope: string,
  mutate: (manifest: Manifest) => Promise<Manifest | void> | Manifest | void,
): Promise<void> {
  const previous = manifestMutationQueues.get(scope) ?? Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(async () => {
      let manifest = await loadManifest(scope);
      manifest = (await mutate(manifest)) ?? manifest;
      await saveManifest(scope, manifest);
    });
  manifestMutationQueues.set(scope, next);
  try {
    await next;
  } finally {
    if (manifestMutationQueues.get(scope) === next) manifestMutationQueues.delete(scope);
  }
}

async function evictIfNeeded(scope: string, manifest: Manifest): Promise<Manifest> {
  let total = Object.values(manifest.entries).reduce((sum, entry) => sum + entry.size, 0);
  if (total <= MAX_CACHE_SIZE) return manifest;

  const oldestFirst = Object.entries(manifest.entries)
    .sort((left, right) => left[1].lastAccess - right[1].lastAccess);
  for (const [key, entry] of oldestFirst) {
    if (total <= MAX_CACHE_SIZE) break;
    if (scope.startsWith('media3-') && !/^[a-f0-9]{64}-[a-f0-9-]{36}\.pdf$/.test(entry.filename)) continue;
    await FileSystem.deleteAsync(`${cacheDir(scope)}${entry.filename}`, { idempotent: true }).catch(() => {});
    total -= entry.size;
    delete manifest.entries[key];
  }
  return manifest;
}

async function getCachedPlanUriForScope(scope: string, remoteUrl: string): Promise<string | null> {
  const key = hashUrl(remoteUrl);
  const manifest = await loadManifest(scope);
  const entry = manifest.entries[key];
  if (entry?.url !== remoteUrl) return null;
  const path = `${cacheDir(scope)}${entry.filename}`;
  const info = await FileSystem.getInfoAsync(path);
  if (!info.exists) {
    await mutateManifest(scope, latest => {
      delete latest.entries[key];
    });
    return null;
  }
  const lastAccess = Date.now();
  // LRU bookkeeping must not delay an otherwise instant cache hit.
  void mutateManifest(scope, latest => {
    if (latest.entries[key]) latest.entries[key].lastAccess = lastAccess;
  }).catch(() => {});
  return path;
}

async function ensurePlanCachedForScope(
  scope: string,
  remoteUrl: string,
  preResolvedUrl?: string,
): Promise<{ localUri: string; fromCache: boolean }> {
  const key = hashUrl(remoteUrl);
  const inFlightKey = `${scope}:${key}`;
  const existing = inFlightDownloads.get(inFlightKey);
  if (existing) return existing;
  const generation = cacheGeneration;

  const download = (async () => {
    const cached = await getCachedPlanUriForScope(scope, remoteUrl).catch(() => null);
    if (cached) return { localUri: cached, fromCache: true };

    await ensureCacheDir(scope);
    const resolvedUrl = preResolvedUrl ?? await resolveMediaRef(remoteUrl, { cacheDisk: false });
    if (!resolvedUrl) throw new Error('plan access denied or unavailable');
    const filename = `${key}.${extensionOf(resolvedUrl)}`;
    const destination = `${cacheDir(scope)}${filename}`;
    let result: FileSystem.FileSystemDownloadResult;
    try {
      if (resolvedUrl.startsWith('file://')) {
        await withTimeout(
          FileSystem.copyAsync({ from: resolvedUrl, to: destination }),
          'plan cache copy',
        );
        result = { uri: destination, status: 200, headers: {}, mimeType: null };
      } else {
        result = await withTimeout(
          FileSystem.downloadAsync(resolvedUrl, destination),
          'plan download',
        );
      }
    } catch (error) {
      await FileSystem.deleteAsync(destination, { idempotent: true }).catch(() => {});
      throw error;
    }
    if (result.status && result.status >= 400) {
      await FileSystem.deleteAsync(destination, { idempotent: true }).catch(() => {});
      throw new Error(`HTTP ${result.status}`);
    }
    if (generation !== cacheGeneration) {
      await FileSystem.deleteAsync(destination, { idempotent: true }).catch(() => {});
      throw new Error('plan cache was cleared during download');
    }

    const info = await FileSystem.getInfoAsync(result.uri);
    const size = info.exists && 'size' in info ? Number(info.size) : 0;
    await mutateManifest(scope, async manifest => {
      if (generation !== cacheGeneration) {
        await FileSystem.deleteAsync(destination, { idempotent: true }).catch(() => {});
        throw new Error('plan cache was cleared before manifest commit');
      }
      manifest.entries[key] = {
        url: remoteUrl,
        size,
        lastAccess: Date.now(),
        filename,
      };
      return evictIfNeeded(scope, manifest);
    });
    return { localUri: result.uri, fromCache: false };
  })();

  inFlightDownloads.set(inFlightKey, download);
  try {
    return await download;
  } finally {
    if (inFlightDownloads.get(inFlightKey) === download) {
      inFlightDownloads.delete(inFlightKey);
    }
  }
}

/**
 * Speculative thumbnails are local-only. Do not fetch a session, touch
 * LRU timestamps, repair missing files or fall through to a remote URI.
 */
export async function peekPickerPlan(ref: string, owner?: string): Promise<string | null> {
  if (Platform.OS === 'web' || !FileSystem.documentDirectory || !ref ||
      !owner || currentMediaCacheUserId() !== owner) return null;
  const generation = cacheGeneration;
  const current = () => generation === cacheGeneration && currentMediaCacheUserId() === owner;
  try {
    const key = hashUrl(ref);
    const entry = (await loadManifest(owner)).entries[key];
    if (!current() || entry?.url !== ref || typeof entry.filename !== 'string' ||
        !entry.filename.startsWith(key + '.') || !/^[0-9a-f]{8}\.[a-z0-9]{2,5}$/.test(entry.filename)) return null;
    const path = cacheDir(owner) + entry.filename;
    if (!path.startsWith('file:///')) return null;
    const info = await FileSystem.getInfoAsync(path);
    return current() && info.exists && !info.isDirectory && info.size > 0 ? path : null;
  } catch {
    return null;
  }
}

/** Returns a cached plan only inside the currently authenticated user's scope. */
export async function getCachedPlanUri(remoteUrl: string): Promise<string | null> {
  if (Platform.OS === 'web' || !FileSystem.documentDirectory || !remoteUrl) return null;
  try {
    const scope = await currentUserScope();
    return scope ? await getCachedPlanUriForScope(scope, remoteUrl) : null;
  } catch (error) {
    console.warn('[planCache] getCachedPlanUri failed:', error);
    return null;
  }
}

/** Downloads a plan into the authenticated user's private offline cache. */
export async function ensurePlanCached(
  remoteUrl: string,
): Promise<{ localUri: string; fromCache: boolean }> {
  if (Platform.OS === 'web' || !FileSystem.documentDirectory) {
    throw new Error('plan cache is mobile-only');
  }
  if (!remoteUrl) throw new Error('empty url');

  const scope = await currentUserScope();
  if (!scope) throw new Error('authenticated session required for plan cache');
  return ensurePlanCachedForScope(scope, remoteUrl);
}

export type OfflinePlanSyncResult = {
  total: number;
  available: number;
  failed: number;
};

/**
 * Makes a chantier's plan files durable with bounded network pressure. Managed
 * refs are authorized in batches, then downloaded by at most `concurrency`
 * workers. The caller controls priority by ordering the input list.
 */
export async function syncPlansForOffline(
  remoteUrls: string[],
  options?: { concurrency?: number; current?: () => boolean },
): Promise<OfflinePlanSyncResult> {
  if (Platform.OS === 'web' || !FileSystem.documentDirectory) {
    return { total: 0, available: 0, failed: 0 };
  }
  const scope = await currentUserScope();
  if (!scope) throw new Error('authenticated session required for plan cache');
  const accountScope = scope;
  const generation = cacheGeneration;
  async function canResume() {
    const reading = pendingPlanRead();
    if (reading) await reading;
    return (await currentUserScope()) === accountScope && generation === cacheGeneration &&
      (!options?.current || options.current());
  }
  function automatic<T>(transfer: () => Promise<T>) {
    return options?.current ? offlinePlanTransfer(canResume, transfer) : transfer();
  }

  const urls = Array.from(new Set(remoteUrls.filter(Boolean)));
  const interrupted = { total: urls.length, available: 0, failed: urls.length };
  if (!urls.length || !(await canResume())) return interrupted;

  // A background pass is not user activity. Do not refresh every LRU timestamp
  // or put every local PDF through media resolution. Only use this snapshot to
  // skip work, never to serve a file or to overwrite the latest manifest.
  const { entries } = await loadManifest(accountScope);
  const local = urls.filter(url => entries[hashUrl(url)]?.url === url);
  const hits = new Set<string>();
  let nextLocal = 0;
  async function checkLocal(): Promise<void> {
    while (nextLocal < local.length) {
      if (generation !== cacheGeneration || (pendingPlanRead() && !(await canResume()))) return;
      const url = local[nextLocal++];
      if (!url) return;
      const entry = entries[hashUrl(url)];
      const path = cacheDir(accountScope) + entry.filename;
      const info = await FileSystem.getInfoAsync(path).catch(() => null);
      if (info?.exists && !info.isDirectory) hits.add(url);
    }
  }
  const concurrency = Math.max(1, options?.concurrency ?? 2);
  if (local.length) {
    await Promise.all(Array.from({ length: Math.min(concurrency, local.length, 4) }, checkLocal));
  }
  if (!(await canResume())) return interrupted;
  const missing = urls.filter(url => !hits.has(url));
  if (!missing.length) return { total: urls.length, available: hits.size, failed: 0 };

  // Join active manual transfers below. If a transfer ends in the meantime,
  // ensurePlanCachedForScope will recheck disk and authorize any needed retry.
  const managedUrls = missing.filter(url => isManagedMediaRef(url)
    && !inFlightDownloads.has(accountScope + ':' + hashUrl(url)));
  // A failed batch must not fall through to a fresh per-file authorization.
  // Leave unresolved files for the next sync or an explicit user selection.
  const preResolvedUrls: Record<string, string> = {};
  const requested = new Set(managedUrls);
  for (let offset = 0; offset < managedUrls.length; offset += 100) {
    if (offset > 0 && !(await canResume())) return interrupted;
    try {
      Object.assign(preResolvedUrls,
        await automatic(() => resolveMediaRefs(managedUrls.slice(offset, offset + 100), { cacheDisk: false })));
    } catch { break; }
  }
  if (!(await canResume())) return interrupted;
  let cursor = 0;
  let available = hits.size;
  const workerCount = Math.min(concurrency, missing.length);

  async function worker(): Promise<void> {
    while (cursor < missing.length) {
      if (options?.current && !options.current()) return;
      const remoteUrl = missing[cursor++];
      try {
        const reading = pendingPlanRead();
        if ((reading && !(await canResume())) || generation !== cacheGeneration) return;
        if (requested.has(remoteUrl) && !preResolvedUrls[remoteUrl] &&
            !inFlightDownloads.has(accountScope + ':' + hashUrl(remoteUrl))) continue;
        await automatic(() => ensurePlanCachedForScope(accountScope, remoteUrl, preResolvedUrls[remoteUrl]));
        available += 1;
      } catch { /* Count missing files, including interrupted workers, below. */ }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return { total: urls.length, available, failed: urls.length - available };
}

/**
 * Returns a local plan immediately when available; otherwise returns the
 * authorized short-lived URL. Durable downloads are owned by the prioritized
 * screen/project sync queues, avoiding a second competing fetch in this path.
 */
export async function getPlanUriForDisplay(
  remoteUrl: string,
  selected?: (owner: string, ref: string) => Promise<string | undefined>,
): Promise<{ uri: string; fromCache: boolean }> {
  if (Platform.OS === 'web' || !FileSystem.documentDirectory) {
    throw new Error('plan display resolver is mobile-only');
  }
  if (!remoteUrl) throw new Error('empty url');

  const scope = await currentUserScope();
  if (!scope) throw new Error('authenticated session required for plan access');
  return resolvePlanDisplaySource(remoteUrl, {
    getCachedUri: () => getCachedPlanUriForScope(scope, remoteUrl).catch(() => null),
    resolveRemoteUri: async () => {
      if (selected) {
        const url = await selected(scope, remoteUrl);
        if (scope !== currentMediaCacheUserId()) throw new Error('plan owner changed');
        if (url) return url;
      }
      return resolveMediaRef(remoteUrl, { cacheDisk: false });
    },
  });
}

/** Clears every account-scoped cache plus the unsafe legacy unscoped cache. */
export async function clearPlanCache(): Promise<number> {
  if (Platform.OS === 'web' || !FileSystem.documentDirectory) return 0;
  try {
    cacheGeneration += 1;
    inFlightDownloads.clear();
    activePilotBatches.clear();
    await Promise.allSettled(Array.from(manifestMutationQueues.values()));
    manifestMutationQueues.clear();
    let total = 0;
    const scope = await currentUserScope();
    if (scope) {
      // Even a corrupted manifest must not prevent a logout purge.
      total = (await storedPlanStats(scope).catch(() => ({bytes:0}))).bytes;
    }
    await FileSystem.deleteAsync(CACHE_ROOT, { idempotent: true }).catch(() => {});
    await FileSystem.deleteAsync(LEGACY_CACHE_DIR, { idempotent: true }).catch(() => {});
    legacyCleanup = Promise.resolve();
    return total;
  } catch (error) {
    console.warn('[planCache] clearPlanCache failed:', error);
    return 0;
  }
}

export async function getPlanCacheStats(): Promise<{ count: number; bytes: number }> {
  if (Platform.OS === 'web') return { count: 0, bytes: 0 };
  const scope = await currentUserScope();
  if (!scope) return { count: 0, bytes: 0 };
  return storedPlanStats(scope);
}

async function storedPlanStats(scope: string) {
  const manifests = await Promise.all([loadManifest(scope),loadManifest('media3-' + scope)]);
  // A grant placeholder has no bytes. An expired file still occupies space.
  const entries = manifests.flatMap(m => Object.values(m.entries))
    .filter(entry => Number.isSafeInteger(entry?.size) && entry.size > 0);
  return {count:entries.length, bytes:entries.reduce((sum,entry) => sum + entry.size,0)};
}

// A file failure is local to that item. An authorization failure applies
// to the batch and stops the entire background sync.
class PartialPlanTransfer extends Error {}

// No legacy keys, local paths or signed URLs are accepted as input here.
// Each authorization first invalidates any offline grant on disk. A failure,
// restart, or a stale response cannot reinstate it.
async function pilotBatch(
  owner: MediaOwner, plans: SitePlan[], online: boolean, current: () => boolean, background: boolean,
) {
  const generation = cacheGeneration;
  const [{ mediaRevision, resolvePilotPdfs, validPilotGrant }, Crypto] = await Promise.all([
    import('./nativePlanMediaV3'), import('expo-crypto'),
  ]);
  const scope = 'media3-' + owner.id;
  const active = () => generation === cacheGeneration && currentMediaCacheUserId() === owner.id && current();
  const check = () => { if (!active() || !FileSystem.documentDirectory) throw Error('Session expirée.'); };
  const automatic = async <T>(run: () => Promise<T>) => background
    ? offlinePlanTransfer(async () => { await pendingPlanRead(); return active(); },run) : run();
  check();
  const items = await Promise.all(plans.map(async plan => {
    const revision = mediaRevision(owner, plan);
    const key = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, revision);
    return { plan, revision, key };
  }));
  check();
  const token = Crypto.randomUUID();
  const directory = cacheDir(scope);
  async function local(entry: ManifestEntry | undefined, key: string) {
    if (!entry || entry.url !== key || typeof entry.filename !== 'string' || !entry.filename.startsWith(key + '-') ||
        !/^[a-f0-9]{64}-[a-f0-9-]{36}\.pdf$/.test(entry.filename)) return;
    const path = directory + entry.filename;
    const info = await FileSystem.getInfoAsync(path);
    if (info.exists && !info.isDirectory && info.size > 0 && info.size === entry.size) return path;
  }

  if (!online) {
    const {plan, key, revision} = items[0];
    const entry = (await loadManifest(scope)).entries[key];
    const path = await local(entry,key);
    await manifestMutationQueues.get(scope);
    const fresh = (await loadManifest(scope)).entries[key];
    check();
    const now = Date.now();
    if (!path || mediaRevision(owner,plan) !== revision || !fresh || fresh.pending !== undefined ||
        !validPilotGrant(plan.uri ?? '',fresh.assetId,fresh.expiresAt,now) ||
        !Number.isSafeInteger(fresh.lastAccess) || fresh.lastAccess > now ||
        !fresh.expiresAt || fresh.expiresAt > fresh.lastAccess + 180_000 ||
        fresh.url !== key || fresh.assetId !== entry.assetId || manifestMutationQueues.has(scope) ||
        fresh.filename !== entry.filename || fresh.size !== entry.size ||
        fresh.expiresAt !== entry.expiresAt) throw Error('Accès hors ligne expiré.');
    return path;
  }

  const requested: typeof items = [];
  activePilotBatches.add(token);
  try {
    const assets = await automatic(async () => {
      await mutateManifest(scope, async manifest => {
        check();
        for (const item of items) {
          const {key} = item;
          const entry = manifest.entries[key];
          // Never preempt an interactive authorization for speculative work.
          if (background && ((entry?.pending && activePilotBatches.has(entry.pending)) ||
              await local(entry,key))) continue;
          requested.push(item);
          const previous = entry ?? {url:key, size:0, filename:key + '-' + token + '.pdf'};
          manifest.entries[key] = {...previous, lastAccess:Date.now(), pending:token, expiresAt:0};
        }
        check();
      });
      check();
      if (!requested.length) return [];
      return resolvePilotPdfs(owner,requested.map(item => item.plan),active);
    });
    let result = '';
    let interrupted = false;
    for (const [index, grant] of assets.entries()) {
      const {plan, key, revision} = requested[index];
      function verify(entry: ManifestEntry | undefined) {
        check();
        if (mediaRevision(owner,plan) !== revision || entry?.pending !== token ||
            Date.now() >= grant.expiresAt) throw Error('Accès expiré.');
      }
      async function transfer() {
        const entry = (await loadManifest(scope)).entries[key];
        verify(entry);
        const old = await local(entry,key);
        const cached = entry.assetId === grant.assetId && old;
        const filename = cached ? entry.filename : key + '-' + token + '.pdf';
        const path = directory + filename;
        let published = false;
        try {
          let size = entry.size;
          if (!cached) {
            verify(entry);
            const transfer = FileSystem.downloadAsync(grant.url,path);
            const downloaded = await withTimeout(transfer,'PDF').catch(error => {
              // Expo may still complete after a timeout. Each attempt owns
              // a distinct filename, so this cannot erase a later success.
              const remove = () => FileSystem.deleteAsync(path,{idempotent:true});
              void transfer.then(remove,remove).catch(() => {});
              throw error;
            });
            if (downloaded.status !== 200 || downloaded.uri !== path) throw Error('PDF inaccessible.');
            const info = await FileSystem.getInfoAsync(path);
            if (!info.exists || info.isDirectory || !info.size || info.size > MAX_CACHE_SIZE) throw Error('PDF invalide.');
            size = info.size;
          }
          await mutateManifest(scope, async manifest => {
            verify(manifest.entries[key]);
            manifest.entries[key] = { url:key, size, lastAccess:Date.now(), filename,
              assetId:grant.assetId, expiresAt:grant.expiresAt };
            await evictIfNeeded(scope,manifest);
            check();
          });
          published = true;
          if (old && old !== path) await FileSystem.deleteAsync(old,{idempotent:true}).catch(() => {});
          check();
          const committed = (await loadManifest(scope)).entries[key];
          check();
          if (committed?.filename !== filename || committed.pending ||
              committed.expiresAt !== grant.expiresAt || Date.now() >= grant.expiresAt) throw Error('Accès expiré.');
          return path;
        } catch {
          if (!cached && !published) await FileSystem.deleteAsync(path,{idempotent:true}).catch(() => {});
          throw Error('Accès au PDF indisponible.');
        }
      }
      try {
        result = await automatic(transfer);
      } catch (error) {
        // Finish other already-authorized files. Never retry this one or ask
        // for a fallback URL. A cancelled operation must leave immediately.
        if (!background || !active()) throw error;
        interrupted = true;
      }
    }
    check();
    if (interrupted) throw new PartialPlanTransfer('Transfert incomplet.');
    return result;
  } catch (error) {
    // Drop only our own unfinished reservations. Keep invalidated grants
    // invalid, even if an older PDF is still on disk. A new owner or purge
    // must not cause a stale operation to recreate this directory.
    if (requested.length && generation === cacheGeneration && currentMediaCacheUserId() === owner.id) {
      await mutateManifest(scope, manifest => {
        if (generation !== cacheGeneration || currentMediaCacheUserId() !== owner.id) throw Error('Session expirée.');
        for (const {key} of requested) {
          const entry = manifest.entries[key];
          if (entry?.pending !== token) continue;
          if (!entry.size) delete manifest.entries[key];
          else {
            delete entry.pending;
            entry.expiresAt = 0;
          }
        }
      }).catch(() => {});
    }
    throw error;
  } finally {
    activePilotBatches.delete(token);
  }
}

export async function openPilotPdf(owner: MediaOwner, plan: SitePlan, online: boolean, current: () => boolean) {
  try {
    const localUri = await pilotBatch(owner,[plan],online,current,false);
    if (!localUri || !current() || currentMediaCacheUserId() !== owner.id) throw Error();
    return {localUri};
  } catch {
    throw Error('PDF indisponible. Vérifiez le compte et la connexion.');
  }
}

export async function syncPilotPdfs(owner: MediaOwner, plans: SitePlan[], current: () => boolean) {
  try {
    const unique = [...new Map(plans.map(plan => [plan.id,plan])).values()];
    const generation = cacheGeneration;
    let incomplete = false;
    for (let i=0; i<unique.length && current(); i+=10) {
      if (generation !== cacheGeneration) throw Error('Cache effacé.');
      try {
        await pilotBatch(owner,unique.slice(i,i+10),true,current,true);
      } catch (error) {
        if (!(error instanceof PartialPlanTransfer)) throw error;
        incomplete = true;
      }
    }
    if (incomplete) throw Error('Transfert incomplet.');
  } catch {
    throw Error('Synchronisation des PDF indisponible.');
  }
}
