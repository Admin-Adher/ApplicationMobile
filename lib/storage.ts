import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { supabase, isSupabaseConfigured, SUPABASE_URL, SUPABASE_KEY } from './supabase';
import { canonicalApiBaseUrl } from './apiBase';
import { privateMediaClientHeaders } from './clientVersion';
import { reservePhotoRetention } from './reservePhotoRetention';

// ── File reading ──────────────────────────────────────────────────────────────
// On native, we use fetch(uri) to obtain a proper Blob that the Supabase
// Storage SDK can handle reliably.  On older Android where fetch may refuse
// a content:// URI we fall back to FileSystem base64 + manual Uint8Array.
// On web, we use fetch + blob as well (works for blob:, data: and http URIs).

async function readFileAsBlob(uri: string, signal?: AbortSignal): Promise<{ data: Blob; mimeType: string }> {
  try {
    const response = await fetch(uri, { signal });
    if (!response.ok) throw new Error(`fetch ${uri} → HTTP ${response.status}`);
    const blob = await response.blob();
    return { data: blob, mimeType: blob.type || 'application/octet-stream' };
  } catch (fetchErr) {
    if (Platform.OS === 'web' || signal?.aborted) throw fetchErr;
    // Fallback for content:// URIs on older Android that fetch cannot access.
    const base64 = await FileSystem.readAsStringAsync(uri, {
      encoding: FileSystem.EncodingType.Base64,
    });
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const blob = new Blob([bytes], { type: 'application/octet-stream' });
    return { data: blob, mimeType: 'application/octet-stream' };
  }
}

// Délai max pour tout l'upload (lecture + envoi + réponse Supabase). Si le
// délai est dépassé, on renvoie null et l'appelant bascule sur la file de sync.
// 30 s ne suffisait pas sur les connexions de chantier (uplink lent) : chaque
// photo un peu lourde expirait avec « Délai dépassé (upload photo native > 30s) »
// à CHAQUE passe de sync, et la file ne convergeait jamais. 120 s laisse une
// vraie chance à l'upload tout en restant sous le plafond par opération de la
// passe de sync (UPLOAD_STEP_TIMEOUT_MS = 150 s dans NetworkContext).
const PHOTO_UPLOAD_TIMEOUT_MS = 120_000;

// Pour les uploads INTERACTIFS (l'utilisateur attend derrière un spinner :
// galerie photos, pièce jointe de message, photo de levée…) on garde un délai
// court : en cas d'échec, l'appelant bascule immédiatement sur le stockage
// local + file de sync, qui elle bénéficie du délai long ci-dessus.
export const INTERACTIVE_UPLOAD_TIMEOUT_MS = 30_000;

// Documents (PDFs, DXF) peuvent être beaucoup plus lourds que des photos —
// on alloue 120 s pour couvrir les connexions chantier vraiment lentes.
const DOCUMENT_UPLOAD_TIMEOUT_MS = 120_000;

// Borne pour les appels FileSystem.getInfoAsync (stat d'un fichier local).
// Sur certains appareils Android, stat-er un fichier (content provider
// instable, stockage externe/SD lent) peut se bloquer indéfiniment. Sans
// borne, cet await ne se résout jamais : toute la passe d'upload — et donc la
// file de synchronisation — gèle (opérations « en attente » bloquées pendant
// des jours). On borne donc systématiquement ce stat.
const FILE_STAT_TIMEOUT_MS = 8_000;

// Module-level upload counter so that filenames are unique even when several
// photos are uploaded within the same millisecond (e.g. bulk offline sync).
let _uploadSeq = 0;
function nextUploadSeq(): number { return ++_uploadSeq; }

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(
      () => reject(new Error(`Délai dépassé (${label} > ${Math.round(ms / 1000)}s)`)),
      ms,
    );
    p.then(
      v => { clearTimeout(t); resolve(v); },
      e => { clearTimeout(t); reject(e); },
    );
  });
}

/** Relaie une annulation externe vers le contrôleur qui porte la borne de temps. */
function linkAbortSignal(controller: AbortController, external?: AbortSignal | null): () => void {
  if (!external) return () => {};
  if (external.aborted) {
    controller.abort();
    return () => {};
  }
  const onAbort = () => controller.abort();
  external.addEventListener('abort', onAbort);
  return () => external.removeEventListener('abort', onAbort);
}

/**
 * Upload natif réellement interruptible.
 *
 * `FileSystem.uploadAsync` ne peut pas être annulé : borner sa promesse avec
 * `withTimeout` faisait échouer l'opération côté moteur, mais le transfert
 * continuait en arrière-plan. Sur un lien de chantier déjà saturé, cela brûlait
 * la bande passante que le réessai allait réclamer, et l'écriture pouvait
 * aboutir APRÈS le démarrage de ce réessai. `createUploadTask` expose
 * `cancelAsync`, qui coupe réellement la requête.
 */
async function uploadFileCancellable(
  url: string,
  fileUri: string,
  options: FileSystem.FileSystemUploadOptions,
  timeoutMs: number,
  label: string,
  signal?: AbortSignal | null,
): Promise<FileSystem.FileSystemUploadResult> {
  const task = FileSystem.createUploadTask(url, fileUri, options);
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let onAbort: (() => void) | null = null;

  try {
    return await new Promise<FileSystem.FileSystemUploadResult>((resolve, reject) => {
      const abandon = (message: string) => {
        if (settled) return;
        settled = true;
        // Couper le transfert avant de rendre la main : c'est tout l'intérêt.
        void task.cancelAsync().catch(() => {});
        reject(new Error(message));
      };

      if (signal?.aborted) {
        abandon(`${label} annulé avant envoi`);
        return;
      }

      timer = setTimeout(
        () => abandon(`Délai dépassé (${label} > ${Math.round(timeoutMs / 1000)}s)`),
        timeoutMs,
      );
      onAbort = () => abandon(`${label} annulé`);
      signal?.addEventListener('abort', onAbort);

      task.uploadAsync().then(
        result => {
          if (settled) return;
          settled = true;
          // Une tâche annulée résout sur null/undefined : ce n'est pas un succès.
          if (!result) {
            reject(new Error(`${label} annulé`));
            return;
          }
          resolve(result);
        },
        error => {
          if (settled) return;
          settled = true;
          reject(error);
        },
      );
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Sentinel returned by uploadPhoto / uploadDocumentDetailed when the local
 * source file no longer exists on disk (OS-level cleanup, app data wipe, etc.).
 * Callers can detect this case and drop the photo from the payload instead of
 * re-queuing the operation forever.
 */
export const MISSING_LOCAL_FILE = '__BUILDTRACK_MISSING_LOCAL_FILE__';

// ─────────────────────────────────────────────────────────────────────────────
// Registre média privé — chemin canonique mobile et web Expo.
//
//   1. L'API authentifiée réserve un objet rattaché au tenant et retourne une
//      référence opaque btmedia://<uuid> ainsi qu'une destination d'upload.
//   2. Le client envoie directement les octets vers R2 ou Supabase privé.
//   3. L'API vérifie l'objet, puis la ressource métier persiste uniquement la
//      référence opaque. Les lectures passent par /api/storage/resolve après
//      vérification RLS de la ressource liée.
//
// Une indisponibilité du serveur conserve le fichier dans la file hors-ligne :
// aucun nouvel upload ne retombe sur une URL publique non enregistrée.
// ─────────────────────────────────────────────────────────────────────────────

// The reservation and confirmation routes can each run for up to 20 s.
const MEDIA_API_TIMEOUT_MS = 25_000;

class MediaUploadError extends Error {
  constructor(message: string, readonly retryable = false) {
    super(message);
  }
}

function mediaHttpError(message: string, status: number): MediaUploadError {
  return new MediaUploadError(`${message} (HTTP ${status})`, status === 408 || status >= 500);
}

function mediaApiError(label: string, status: number): MediaUploadError {
  if (status === 401) return mediaHttpError(`Session invalide (${label})`, status);
  if (status === 426) return mediaHttpError('Mise à jour de BuildTrack requise', status);
  return mediaHttpError(label, status);
}

function checkMediaCancellation(signal?: AbortSignal | null) {
  if (signal?.aborted) throw new MediaUploadError('Synchronisation du média interrompue');
}

async function fetchMedia<T>(
  request: (signal: AbortSignal) => Promise<T>,
  label: string,
  timeoutMs: number,
  signal?: AbortSignal | null,
): Promise<T> {
  checkMediaCancellation(signal);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const unlink = linkAbortSignal(controller, signal);
  try {
    const result = await request(controller.signal);
    if (controller.signal.aborted) throw new Error('Abort');
    return result;
  } catch (error) {
    checkMediaCancellation(signal);
    if (controller.signal.aborted) throw new MediaUploadError(`Délai dépassé (${label})`, true);
    if (error instanceof MediaUploadError) throw error;
    throw new MediaUploadError(`Connexion interrompue (${label})`, true);
  } finally {
    clearTimeout(timer);
    unlink();
  }
}

async function retryMediaStep<T>(attempt: () => Promise<T>): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (!(error instanceof MediaUploadError) || !error.retryable) throw error;
    return await attempt();
  }
}

type BusinessDestination = 'messages' | 'inventory_products';
type PresignedUpload = {
  createOnly?: boolean;
  provider: 'r2' | 'supabase';
  assetId: string;
  mediaRef: string;
  bucket: 'photos' | 'documents';
  objectKey: string;
  uploadUrl?: string;
};

function storageApiBaseUrl(): string {
  return canonicalApiBaseUrl();
}

async function requestPresignedUpload(
  kind: 'photo' | 'document',
  filename: string,
  contentType: string,
  size: number,
  accessToken: string,
  timeoutMs: number,
  signal?: AbortSignal | null,
  destination?: BusinessDestination,
): Promise<PresignedUpload> {
  const label = 'réservation du média';
  return fetchMedia(async requestSignal => {
    const response = await fetch(`${storageApiBaseUrl()}/api/storage/presign`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
        ...privateMediaClientHeaders(),
      },
      body: JSON.stringify({ kind, filename, contentType, size, destination }),
      signal: requestSignal,
    });
    if (!response.ok) throw mediaApiError('Réservation du média refusée', response.status);
    const data = await response.json().catch(() => null);
    if (!data?.assetId || !data?.mediaRef || !data?.bucket || !data?.objectKey
        || !['r2', 'supabase'].includes(data.provider)
        || (data.provider === 'r2' && !data.uploadUrl)) {
      throw new MediaUploadError('Réponse de réservation du média invalide');
    }
    return data;
  }, label, timeoutMs, signal);
}

// Le natif envoie le fichier via une tâche FileSystem annulable.
async function putFileToR2(
  presigned: PresignedUpload,
  uri: string,
  contentType: string,
  timeoutMs: number,
  signal?: AbortSignal | null,
): Promise<void> {
  const uploadUrl = presigned.uploadUrl;
  if (!uploadUrl) throw new MediaUploadError('Adresse d’envoi R2 manquante');
  checkMediaCancellation(signal);
  if (Platform.OS !== 'web') {
    let result: FileSystem.FileSystemUploadResult;
    try {
      result = await uploadFileCancellable(
        uploadUrl,
        uri,
        {
          httpMethod: 'PUT',
          uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
          headers: { 'Content-Type': contentType, ...(presigned.createOnly === true && { 'If-None-Match': '*' }) },
        },
        timeoutMs,
        'envoi vers R2',
        signal,
      );
    } catch (error) {
      checkMediaCancellation(signal);
      const timedOut = error instanceof Error && error.message.startsWith('Délai dépassé');
      throw new MediaUploadError(timedOut ? error.message : 'Connexion interrompue (envoi vers R2)', true);
    }
    if (result.status < 200 || result.status >= 300) {
      throw mediaHttpError('Envoi vers R2 refusé', result.status);
    }
    return;
  }
  await fetchMedia(async requestSignal => {
    const { data: blob } = await readFileAsBlob(uri, requestSignal);
    const response = await fetch(uploadUrl, {
      method: 'PUT',
      body: blob,
      headers: { 'Content-Type': contentType, ...(presigned.createOnly === true && { 'If-None-Match': '*' }) },
      signal: requestSignal,
    });
    if (!response.ok) throw mediaHttpError('Envoi vers R2 refusé', response.status);
  }, 'envoi vers R2', timeoutMs, signal);
}

async function fileSize(uri: string): Promise<number> {
  if (Platform.OS !== 'web') {
    const info = await withTimeout(FileSystem.getInfoAsync(uri), FILE_STAT_TIMEOUT_MS, 'taille fichier');
    const nativeSize = Number((info as any)?.size ?? 0);
    if ((info as any)?.exists && nativeSize > 0) return nativeSize;
  }
  const { data } = await readFileAsBlob(uri);
  return data.size;
}

async function putFileToSupabase(
  reservation: PresignedUpload,
  uri: string,
  contentType: string,
  timeoutMs: number,
  accessToken: string,
  signal?: AbortSignal | null,
): Promise<boolean> {
  if (Platform.OS !== 'web' && SUPABASE_URL && SUPABASE_KEY) {
    const encodedKey = reservation.objectKey.split('/').map(encodeURIComponent).join('/');
    const result = await uploadFileCancellable(
      `${SUPABASE_URL}/storage/v1/object/${reservation.bucket}/${encodedKey}`,
      uri,
      {
        httpMethod: 'POST',
        uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          apikey: SUPABASE_KEY,
          'Content-Type': contentType,
        },
      },
      timeoutMs,
      'upload Supabase privé',
      signal,
    );
    return result.status >= 200 && result.status < 300;
  }

  const { data } = await readFileAsBlob(uri);
  const result = await withTimeout(
    supabase.storage.from(reservation.bucket).upload(reservation.objectKey, data, {
      contentType,
      upsert: false,
    }),
    timeoutMs,
    'upload Supabase privé web',
  );
  return !result.error;
}

async function completeRegisteredUpload(
  reservation: PresignedUpload,
  accessToken: string,
  timeoutMs: number,
  signal?: AbortSignal | null,
): Promise<void> {
  await fetchMedia(async requestSignal => {
    const response = await fetch(`${storageApiBaseUrl()}/api/storage/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
        ...privateMediaClientHeaders(),
      },
      body: JSON.stringify({ assetId: reservation.assetId }),
      signal: requestSignal,
    });
    if (!response.ok) throw mediaApiError('Validation du média refusée', response.status);
    const data = await response.json().catch(() => null);
    if (data?.ok !== true || data.mediaRef !== reservation.mediaRef) {
      throw new MediaUploadError('Réponse de validation du média invalide', true);
    }
  }, 'validation du média', timeoutMs, signal);
}

async function uploadRegisteredMedia(
  kind: 'photo' | 'document',
  uri: string,
  filename: string,
  contentType: string,
  timeoutMs: number,
  tag: string,
  signal?: AbortSignal | null,
  destination?: BusinessDestination,
): Promise<{ url: string | null; error: string | null }> {
  const deadline = Date.now() + timeoutMs;
  const remaining = (maximum = timeoutMs) => {
    checkMediaCancellation(signal);
    const time = Math.min(maximum, deadline - Date.now());
    if (time <= 0) throw new MediaUploadError('Délai total de synchronisation du média dépassé');
    return time;
  };
  const getAccessToken = async () => {
    const budget = remaining();
    const token = await withTimeout(resolveStorageAccessToken(tag), budget, 'session média');
    if (!token || token === SUPABASE_KEY) throw new MediaUploadError('Session indisponible pour synchroniser le média');
    return token;
  };
  try {
    const sizeBudget = remaining(FILE_STAT_TIMEOUT_MS);
    const size = await withTimeout(fileSize(uri), sizeBudget, 'lecture du fichier');
    if (!Number.isFinite(size) || size <= 0) return { url: null, error: 'Taille de fichier invalide' };
    const token = await getAccessToken();
    const reservation = await requestPresignedUpload(
      kind, filename, contentType, size, token, remaining(MEDIA_API_TIMEOUT_MS), signal, destination,
    );
    if (reservation.provider === 'r2') {
      // Replay the same object key with the same file after a transient failure.
      await retryMediaStep(() => putFileToR2(reservation, uri, contentType, remaining(), signal));
    } else {
      const uploaded = await putFileToSupabase(reservation, uri, contentType, remaining(), token, signal);
      if (!uploaded) throw new MediaUploadError('Envoi vers Supabase Storage refusé');
    }
    const completionToken = await getAccessToken();
    // Completion is idempotent even if the first response was lost after commit.
    await retryMediaStep(() => completeRegisteredUpload(
      reservation, completionToken, remaining(MEDIA_API_TIMEOUT_MS), signal,
    ));
    return { url: reservation.mediaRef, error: null };
  } catch (error: any) {
    return { url: null, error: error?.message ?? String(error) };
  }
}

async function localFileMissing(uri: string): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  if (!uri.startsWith('file://')) return false;
  try {
    // Borné : si le stat se bloque (cf. FILE_STAT_TIMEOUT_MS), on suppose le
    // fichier présent et on laisse l'upload (lui-même borné) trancher, plutôt
    // que de figer toute la file de synchronisation sur un await éternel.
    const info = await withTimeout(
      FileSystem.getInfoAsync(uri),
      FILE_STAT_TIMEOUT_MS,
      'stat fichier local',
    );
    return !info?.exists;
  } catch {
    return false;
  }
}

async function resolveStorageAccessToken(tag: string): Promise<string> {
  if (!SUPABASE_KEY) return '';
  try {
    const sessionRace = await Promise.race([
      supabase.auth.getSession(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('getSession timeout')), 8_000)),
    ]) as Awaited<ReturnType<typeof supabase.auth.getSession>>;

    const session = sessionRace.data?.session;
    if (sessionRace.error) throw sessionRace.error;
    if (!session?.access_token) throw new Error('no-session');
    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof session.expires_at === 'number' && session.expires_at - 10 <= nowSec) {
      throw new Error('jwt-expired');
    }
    return session.access_token;
  } catch (sessionError: any) {
    console.warn(`${tag} getSession unavailable (${sessionError?.message ?? sessionError}), using cache fallback`);
    try {
      const { getSessionFromStorage, forceRefreshSession } = await import('./offlineCache');
      const cached = await getSessionFromStorage();
      const nowSec = Math.floor(Date.now() / 1000);
      if (cached?.access_token && typeof cached.expires_at === 'number' && cached.expires_at - 10 > nowSec) {
        return cached.access_token;
      }
      const refreshed = await forceRefreshSession();
      return refreshed ?? SUPABASE_KEY;
    } catch (fallbackError: any) {
      console.warn(`${tag} cache token fallback failed:`, fallbackError?.message ?? fallbackError);
      return SUPABASE_KEY;
    }
  }
}

/**
 * Internal helper: upload a photo and return both the URL and the error message.
 * This allows callers to surface the actual failure reason instead of a generic message.
 *
 * ── Why a native FileSystem upload instead of supabase.storage.upload ─────────
 * The Supabase JS SDK uploads files via fetch() + Blob body. On Android/React
 * Native (Hermes engine), Blob bodies in fetch() consistently fail with the
 * opaque error "Network request failed" — even when Supabase API calls and
 * realtime connections work perfectly. This is a long-standing React Native
 * limitation: the native network layer does not support Blob request bodies.
 *
 * The native FileSystem upload bypasses JS fetch entirely. It reads the file
 * natively from disk and sends it through the platform's HTTP stack, which
 * correctly handles file:// URIs and binary payloads on both iOS and Android.
 *
 * We go through `uploadFileCancellable` (createUploadTask + cancelAsync) rather
 * than the one-shot helper: the one-shot variant cannot be interrupted, so a
 * transfer kept running after the engine had already given up on it.
 */
async function _uploadPhotoWithError(
  uri: string,
  filename: string,
  timeoutMs: number = PHOTO_UPLOAD_TIMEOUT_MS,
  signal?: AbortSignal | null,
  destination?: BusinessDestination,
): Promise<{ url: string | null; error: string | null }> {
  if (!isSupabaseConfigured) return { url: null, error: 'Supabase non configuré' };
  const startedAt = Date.now();
  const remainingBudgetMs = () => Math.max(0, timeoutMs - (Date.now() - startedAt));
  const timeoutMessage = () => `Délai dépassé (upload photo complet > ${Math.round(timeoutMs / 1000)}s)`;
  if (signal?.aborted) return { url: null, error: 'Synchronisation du média interrompue' };
  if (await localFileMissing(uri)) {
    console.warn('[uploadPhoto] local file missing, dropping:', uri);
    return { url: MISSING_LOCAL_FILE as any, error: null };
  }
  try {
    const ext = filename.split('.').pop()?.toLowerCase() ?? 'jpg';
    const contentType =
      ext === 'png' ? 'image/png' :
      ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' :
      'image/jpeg';
    const remaining = remainingBudgetMs();
    if (remaining <= 0) return { url: null, error: timeoutMessage() };
    return await uploadRegisteredMedia(
      'photo', uri, filename, contentType, remaining, '[uploadPhoto]', signal, destination,
    );

  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.warn('[uploadPhoto] failed:', msg);
    return { url: null, error: msg };
  }
}

export async function uploadPhoto(
  uri: string,
  filename: string,
  timeoutMs?: number,
): Promise<string | null> {
  const { url } = await _uploadPhotoWithError(uri, filename, timeoutMs);
  // La sentinelle « fichier local disparu » ne doit jamais fuiter comme une
  // URL vers les appelants directs : ils la stockeraient telle quelle dans un
  // enregistrement (URI de photo inutilisable). Seul uploadLocalPhotosInPayload
  // la consomme, via _uploadPhotoWithError.
  return url === (MISSING_LOCAL_FILE as any) ? null : url;
}

export async function uploadDocument(
  uri: string,
  filename: string,
  mimeType?: string
): Promise<string | null> {
  const { url } = await uploadDocumentDetailed(uri, filename, mimeType);
  return url;
}

export async function uploadDocumentDetailed(
  uri: string,
  filename: string,
  mimeType?: string
): Promise<{ url: string | null; error: string | null }> {
  const tag = '[DOC_UPLOAD]';
  const shortUri = uri.length > 80 ? uri.slice(0, 80) + '…' : uri;
  console.log(`${tag} ── début ──────────────────────────────────`);
  console.log(`${tag} uri      : ${shortUri}`);
  console.log(`${tag} filename : ${filename}`);
  console.log(`${tag} mimeType : ${mimeType ?? '(auto)'}`);
  console.log(`${tag} platform : ${Platform.OS}`);
  console.log(`${tag} supabase : ${isSupabaseConfigured ? 'configuré' : 'NON CONFIGURÉ'}`);

  if (!isSupabaseConfigured) {
    const err = 'Supabase non configuré (EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_KEY manquantes).';
    console.error(`${tag} ECHEC — ${err}`);
    return { url: null, error: err };
  }

  // ── 1. Vérifier que le fichier local existe encore ─────────────────────────
  let missing = false;
  try {
    missing = await localFileMissing(uri);
  } catch (checkErr) {
    console.warn(`${tag} Erreur vérification existence fichier:`, checkErr);
  }
  console.log(`${tag} fichier local présent : ${missing ? 'NON (supprimé par l\'OS)' : 'OUI'}`);
  if (missing) {
    console.warn(`${tag} ABANDON — fichier local introuvable sur disque : ${shortUri}`);
    return { url: MISSING_LOCAL_FILE as any, error: null };
  }

  const contentType = mimeType ?? 'application/octet-stream';
  const registered = await uploadRegisteredMedia(
    'document', uri, filename, contentType, DOCUMENT_UPLOAD_TIMEOUT_MS, tag,
  );
  return registered;

}

/**
 * Check if a URI points to a local file (not a remote URL).
 */
export function isLocalUri(uri: string): boolean {
  return (
    uri.startsWith('file://') ||
    uri.startsWith('content://') ||
    uri.startsWith('ph://') ||
    uri.startsWith('data:')
  );
}

/**
 * Copy a photo from a temporary location (camera cache, gallery temp) to the
 * app's persistent documentDirectory so it survives app restarts.
 * Returns the persistent local URI, or the original URI on web / if already persistent.
 */
export async function persistLocalPhoto(uri: string): Promise<string> {
  if (Platform.OS === 'web') return uri;
  if (!isLocalUri(uri)) return uri;
  if (uri.startsWith(FileSystem.documentDirectory ?? '\0')) return uri;

  try {
    const dir = `${FileSystem.documentDirectory}photos/`;
    const dirInfo = await FileSystem.getInfoAsync(dir);
    if (!dirInfo.exists) {
      await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
    }
    const ext = uri.split('.').pop()?.toLowerCase() ?? 'jpg';
    const safeExt = ['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(ext) ? ext : 'jpg';
    const destUri = `${dir}reserve_v2_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${safeExt}`;
    await FileSystem.copyAsync({ from: uri, to: destUri });
    return destUri;
  } catch (e) {
    console.warn('[persistLocalPhoto] failed to copy, using original URI:', e);
    return uri;
  }
}

export async function initStorageBuckets(): Promise<void> {
  // Les buckets doivent être créés via Supabase SQL Editor (voir lib/schema.sql).
  // La création programmatique via la clé anon est bloquée par RLS.
}

/**
 * Purge local photo files from documentDirectory/photos/ that are no longer
 * referenced by a pending operation. Restore device retention markers first.
 * Preserve all legacy reserve captures, including when offline, while other
 * unprotected images and new captures retain the usual age limit.
 * A missing queue entry alone cannot establish that a cover is disposable.
 *
 * The age guard prevents accidentally deleting photos taken offline within the
 * current sync window (in case they weren't enqueued yet).
 */
export async function purgeOrphanedPhotoFiles(
  referencedUris: Set<string>,
  maxAgeMs = 7 * 24 * 60 * 60 * 1000,
): Promise<void> {
  if (Platform.OS === 'web' || !FileSystem.documentDirectory) return;
  try {
    const dir = `${FileSystem.documentDirectory}photos/`;
    const dirInfo = await FileSystem.getInfoAsync(dir);
    if (!dirInfo.exists) return;

    const files = await FileSystem.readDirectoryAsync(dir);
    const now = Date.now();
    let deleted = 0;

    for (const filename of files) {
      const fullPath = `${dir}${filename}`;
      if (referencedUris.has(fullPath) || !reservePhotoRetention.canPurge(filename)) continue;
      try {
        const info = await FileSystem.getInfoAsync(fullPath, { md5: false });
        if (!info.exists || info.isDirectory) continue;
        // modificationTime is seconds since epoch on iOS/Android. If the
        // platform does not report it, KEEP the file: deleting a photo whose
        // age we cannot prove risks destroying the only copy of user data.
        const mtime = (info as any).modificationTime;
        if (!Number.isFinite(mtime) || mtime <= 0) continue;
        const ageMs = now - mtime * 1000;
        if (ageMs < maxAgeMs || !reservePhotoRetention.canPurge(filename)) continue;
        await FileSystem.deleteAsync(fullPath, { idempotent: true });
        deleted += 1;
      } catch {}
    }

    if (deleted > 0) {
      console.log(`[storage] purged ${deleted} orphaned local photo file(s)`);
    }
  } catch {}
}

/**
 * Walks a payload destined for Supabase and uploads any local photo URIs
 * (file://, content://, ph://, data:) to Supabase Storage, replacing them
 * with public URLs in-place.
 *
 * Returns:
 *   - data        : a NEW payload object with remote URLs (do not mutate the input)
 *   - allOk       : true only if every local URI we found was uploaded successfully
 *                   (also true when there were no local URIs at all)
 *   - hadLocal    : true if at least one field still pointed to a local URI when
 *                   we were called (useful for callers to know "did this row need
 *                   photo work")
 *   - uploadErrors: list of actual error messages from failed uploads (for display/logging)
 */
export async function uploadLocalPhotosInPayload(
  table: string,
  payload: Record<string, any> | null | undefined,
  options?: {
    onProgress?: (data: Record<string, any>) => void | Promise<void>;
    /** Coupe les transferts en cours quand la passe est préemptée ou abandonnée. */
    signal?: AbortSignal | null;
  },
): Promise<{ data: Record<string, any> | null | undefined; allOk: boolean; hadLocal: boolean; uploadErrors: string[] }> {
  if (!payload || !isSupabaseConfigured) {
    return { data: payload, allOk: true, hadLocal: false, uploadErrors: [] };
  }
  // Tous les envois de cette charge utile partagent le signal d'annulation.
  const uploadPhotoWithSignal = (uri: string, filename: string) =>
    _uploadPhotoWithError(uri, filename, undefined, options?.signal,
      table === 'messages' || table === 'inventory_products' ? table : undefined);
  const data = { ...payload };
  let allOk = true;
  let hadLocal = false;
  const uploadErrors: string[] = [];
  const reportProgress = async (progressData: Record<string, any>) => {
    try {
      await options?.onProgress?.(progressData);
    } catch (err) {
      console.warn('[upload] impossible de persister la progression:', (err as any)?.message ?? err);
    }
  };

  if (table === 'reserves') {
    const uploadedLocalUris = new Map<string, Awaited<ReturnType<typeof _uploadPhotoWithError>>>();
    const uploadReservePhotoOnce = async (uri: string, filename: string) => {
      const cached = uploadedLocalUris.get(uri);
      if (cached) return cached;
      const result = await uploadPhotoWithSignal(uri, filename);
      uploadedLocalUris.set(uri, result);
      return result;
    };

    if (typeof data.photo_uri === 'string' && isLocalUri(data.photo_uri)) {
      hadLocal = true;
      const { url: remote, error: uploadErr } = await uploadReservePhotoOnce(data.photo_uri, `reserve_${Date.now()}_${nextUploadSeq()}.jpg`);
      if (remote === (MISSING_LOCAL_FILE as any)) data.photo_uri = null;
      else if (remote) data.photo_uri = remote;
      else { allOk = false; if (uploadErr) uploadErrors.push(`photo_uri: ${uploadErr}`); }
      await reportProgress({ ...data });
    }
    if (Array.isArray(data.photos)) {
      const sourcePhotos = data.photos;
      const newPhotos: any[] = [];
      for (let i = 0; i < sourcePhotos.length; i++) {
        const p = sourcePhotos[i];
        if (p && typeof p.uri === 'string' && isLocalUri(p.uri)) {
          hadLocal = true;
          const { url: remote, error: uploadErr } = await uploadReservePhotoOnce(p.uri, `reserve_photo_${Date.now()}_${nextUploadSeq()}_${i}.jpg`);
          if (remote === (MISSING_LOCAL_FILE as any)) {
            await reportProgress({
              ...data,
              photos: [...newPhotos, ...sourcePhotos.slice(i + 1)],
            });
            continue;
          }
          if (remote) newPhotos.push({ ...p, uri: remote });
          else { newPhotos.push(p); allOk = false; if (uploadErr) uploadErrors.push(`photos[${i}]: ${uploadErr}`); }
        } else {
          newPhotos.push(p);
        }
        await reportProgress({
          ...data,
          photos: [...newPhotos, ...sourcePhotos.slice(i + 1)],
        });
      }
      data.photos = newPhotos;
    }
  } else if (table === 'incidents') {
    if (typeof data.photo_uri === 'string' && isLocalUri(data.photo_uri)) {
      hadLocal = true;
      const { url: remote, error: uploadErr } = await uploadPhotoWithSignal(data.photo_uri, `incident_${Date.now()}_${nextUploadSeq()}.jpg`);
      if (remote === (MISSING_LOCAL_FILE as any)) data.photo_uri = null;
      else if (remote) data.photo_uri = remote;
      else { allOk = false; if (uploadErr) uploadErrors.push(`photo_uri: ${uploadErr}`); }
    }
  } else if (table === 'visites') {
    if (typeof data.cover_photo_uri === 'string' && isLocalUri(data.cover_photo_uri)) {
      hadLocal = true;
      const { url: remote, error: uploadErr } = await uploadPhotoWithSignal(
        data.cover_photo_uri,
        `visite_${String(data.id ?? Date.now()).replace(/[^a-zA-Z0-9._-]/g, '_')}_${nextUploadSeq()}.jpg`,
      );
      if (remote === (MISSING_LOCAL_FILE as any)) data.cover_photo_uri = null;
      else if (remote) data.cover_photo_uri = remote;
      else { allOk = false; if (uploadErr) uploadErrors.push(`cover_photo_uri: ${uploadErr}`); }
    }
  } else if (table === 'inventory_products') {
    if (typeof data.photo_url === 'string' && isLocalUri(data.photo_url)) {
      hadLocal = true;
      const reference = String(data.reference ?? 'produit').replace(/[^a-zA-Z0-9._-]/g, '_');
      const { url: remote, error: uploadErr } = await uploadPhotoWithSignal(
        data.photo_url,
        `stock_${reference}_${Date.now()}_${nextUploadSeq()}.jpg`,
      );
      if (remote === (MISSING_LOCAL_FILE as any)) data.photo_url = null;
      else if (remote) data.photo_url = remote;
      else { allOk = false; if (uploadErr) uploadErrors.push(`photo_url: ${uploadErr}`); }
    }
  } else if (table === 'incidents') {
    if (typeof data.photo_uri === 'string' && isLocalUri(data.photo_uri)) {
      hadLocal = true;
      const { url: remote, error: uploadErr } = await uploadPhotoWithSignal(data.photo_uri, `incident_${Date.now()}_${nextUploadSeq()}.jpg`);
      if (remote === (MISSING_LOCAL_FILE as any)) data.photo_uri = null;
      else if (remote) data.photo_uri = remote;
      else { allOk = false; if (uploadErr) uploadErrors.push(`photo_uri: ${uploadErr}`); }
      await reportProgress({ ...data });
    }
  } else if (table === 'photos') {
    if (typeof data.uri === 'string' && isLocalUri(data.uri)) {
      hadLocal = true;
      const { url: remote, error: uploadErr } = await uploadPhotoWithSignal(data.uri, `photo_${Date.now()}.jpg`);
      if (remote === (MISSING_LOCAL_FILE as any)) {
        return { data: null, allOk: true, hadLocal: true, uploadErrors: [] };
      }
      if (remote) data.uri = remote;
      else { allOk = false; if (uploadErr) uploadErrors.push(uploadErr); }
    }
  } else if (table === 'messages') {
    if (typeof data.attachment_uri === 'string' && isLocalUri(data.attachment_uri)) {
      hadLocal = true;
      const { url: remote, error: uploadErr } = await uploadPhotoWithSignal(
        data.attachment_uri,
        `message_${Date.now()}_${nextUploadSeq()}.jpg`,
      );
      if (remote === (MISSING_LOCAL_FILE as any)) data.attachment_uri = null;
      else if (remote) data.attachment_uri = remote;
      else { allOk = false; if (uploadErr) uploadErrors.push(`attachment_uri: ${uploadErr}`); }
    }
  } else if (table === 'site_plans') {
    if (typeof data.uri === 'string' && isLocalUri(data.uri)) {
      hadLocal = true;
      const ext = (() => {
        const m = data.uri.match(/\.([a-zA-Z0-9]{2,5})(?:\?|$)/);
        return m
          ? m[1].toLowerCase()
          : data.file_type === 'pdf'
          ? 'pdf'
          : data.file_type === 'dxf'
          ? 'dxf'
          : 'jpg';
      })();
      const safeName = (typeof data.name === 'string' ? data.name : 'plan').replace(
        /[^a-zA-Z0-9._-]/g,
        '_',
      );
      const filename = `plan_${Date.now()}_${safeName}.${ext}`;
      const mime =
        data.file_type === 'pdf'
          ? 'application/pdf'
          : data.file_type === 'dxf'
          ? 'application/octet-stream'
          : undefined;
      const { url, error: uploadErr } = await uploadDocumentDetailed(data.uri, filename, mime);
      // Local file was deleted by the OS — drop the URI but keep the row data
      if (url === (MISSING_LOCAL_FILE as any)) {
        data.uri = null;
      } else if (url) {
        data.uri = url;
      } else {
        allOk = false;
        if (uploadErr) uploadErrors.push(uploadErr);
      }
    }
  } else if (table === 'documents' || table === 'regulatory_docs') {
    if (typeof data.uri === 'string' && isLocalUri(data.uri)) {
      hadLocal = true;
      const name = typeof data.name === 'string' && data.name.trim() ? data.name.trim() : 'document';
      const safeName = name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const filename = `document_${Date.now()}_${nextUploadSeq()}_${safeName}`;
      const { url, error: uploadErr } = await uploadDocumentDetailed(data.uri, filename);
      if (url === (MISSING_LOCAL_FILE as any)) {
        data.uri = null;
      } else if (url) {
        data.uri = url;
      } else {
        allOk = false;
        if (uploadErr) uploadErrors.push(uploadErr);
      }
    }
  }

  return { data, allOk, hadLocal, uploadErrors };
}
