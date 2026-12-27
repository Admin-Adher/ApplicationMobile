import { wakeHeartbeat } from './wakeHeartbeat';
import { nativeSyncV2 } from './nativeSyncV2';
import { createListPool, listKind, queuedListGets, queueOpaqueList } from './mobileListReads';
import { createClient } from '@supabase/supabase-js';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform, AppState } from 'react-native';
import { createSupabaseSessionReadCoordinator } from './supabaseSessionReads';
import { runTimedIdempotentRetry, selectFirstAttemptTimeout } from './supabaseFetchRetry';

export const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL;
export const SUPABASE_KEY = process.env.EXPO_PUBLIC_SUPABASE_KEY;

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.warn(
    '[Supabase] EXPO_PUBLIC_SUPABASE_URL ou EXPO_PUBLIC_SUPABASE_KEY non défini. ' +
    "L'application ne fonctionnera pas sans Supabase configuré."
  );
}

const SsrSafeStorage = {
  getItem: (key: string): Promise<string | null> => {
    if (Platform.OS === 'web') {
      if (typeof window === 'undefined') return Promise.resolve(null);
      return Promise.resolve(window.localStorage?.getItem(key) ?? null);
    }
    return AsyncStorage.getItem(key);
  },
  setItem: (key: string, value: string): Promise<void> => {
    if (Platform.OS === 'web') {
      if (typeof window === 'undefined') return Promise.resolve();
      window.localStorage?.setItem(key, value);
      return Promise.resolve();
    }
    return AsyncStorage.setItem(key, value);
  },
  removeItem: (key: string): Promise<void> => {
    if (Platform.OS === 'web') {
      if (typeof window === 'undefined') return Promise.resolve();
      window.localStorage?.removeItem(key);
      return Promise.resolve();
    }
    return AsyncStorage.removeItem(key);
  },
};

type SupabaseClientType = ReturnType<typeof createClient>;

const isValidUrl = (url: string | undefined): boolean => {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

export const isSupabaseConfigured = isValidUrl(SUPABASE_URL) && Boolean(SUPABASE_KEY);

// ─────────────────────────────────────────────────────────────────────────────
// Verrou auth tolérant — fix critique React Native
//
// Bug critique identifié :
//   Supabase-js v2 passe acquireTimeoutMs = Infinity à notre safeLock.
//   Math.max(50, Infinity) = Infinity → le setTimeout ne se déclenche JAMAIS.
//   Quand l'app est mise en veille pendant un refresh en cours, le verrou
//   reste tenu par une promesse fantôme (JS gelé). Au réveil, TOUS les appels
//   getSession() / refreshSession() attendent ce verrou à l'infini :
//     → diagnostic bloqué sur "Vérification en cours..."
//     → query hooks bloqués → écrans vides à l'infini
//
// Fix : plafonnement strict du timeout à LOCK_MAX_MS (5 s).
//   Si on n'acquiert pas le verrou en 5 s on force la libération et on
//   continue. Pire scénario : deux refresh concurrents (bénin — le second
//   réutilise le token du premier depuis le cache de session).
//
// Fix complémentaire : au retour en premier plan (AppState → 'active'),
//   on réinitialise lockChain à une promesse déjà résolue, ce qui libère
//   instantanément tout appel en attente, avant de relancer startAutoRefresh.
// ─────────────────────────────────────────────────────────────────────────────

const LOCK_MAX_MS = 5_000;

// ─────────────────────────────────────────────────────────────────────────────
// Fetch avec timeout — cause racine des "sync serveur aléatoires"
//
// Sur Android, après une mise en veille / un changement de réseau, le pool de
// connexions HTTP (OkHttp) peut conserver un socket TCP mort vers l'hôte
// Supabase. Toute requête réutilisant ce socket pend indéfiniment : React
// Native n'applique aucun read-timeout, et supabase-js n'en définit aucun.
// Le reste du réseau répond normalement (autres hôtes = autres sockets), d'où
// le symptôme "réseau local OK mais serveur Supabase muet > 15 s" que seul un
// redémarrage complet de l'app (nouveau pool) corrigeait.
//
// Pire : au démarrage, GoTrueClient lance _recoverAndRefresh() et TOUS les
// appels auth.* attendent initializePromise AVANT d'acquérir le verrou — le
// plafonnement du verrou (safeLock ci-dessous) ne protège donc pas ce chemin.
// Si ce refresh initial pend, getSession()/refreshSession() pendent pour
// toujours, quel que soit l'état du verrou.
//
// Fix : on injecte ce fetch dans createClient (global.fetch). Chaque requête
// est bornée par un AbortController. L'abandon ferme le socket mort (OkHttp
// l'évince du pool) et :
//   • auth-js convertit le reject en AuthRetryableFetchError → son retry
//     interne (backoff 200 ms × 2^n, fenêtre 30 s) repart sur un socket neuf ;
//   • pour les GET idempotents (PostgREST, /auth/v1/user), on retente nous-
//     mêmes une fois immédiatement — le second essai aboutit en ~1 s ;
//   • les mutations (POST/PATCH/DELETE) ne sont jamais rejouées ici : la file
//     offline (NetworkContext) gère déjà leur reprise sans doublon.
// ─────────────────────────────────────────────────────────────────────────────

const FETCH_TIMEOUT_AUTH_MS = 12_000;     // /auth/v1/* — petits payloads, retry interne auth-js
const FETCH_TIMEOUT_REST_MS = 15_000;     // /rest/v1/* — requêtes JSON, + 1 retry si GET
const FETCH_TIMEOUT_STORAGE_MS = 120_000; // /storage/v1/* — uploads de photos sur réseau lent
// A dead Android HTTP/2 socket made every concurrent startup GET wait for the
// full 15 s deadline before the already-safe retry. Probe native PostgREST
// reads sooner, then keep the original 15 s budget for the recovery request.
const FETCH_STALE_SOCKET_PROBE_MS = 5_000;

type StoredAuthSnapshot = {
  token: string;
  expiresAt: number;
  userId: string;
  issuedAt: number;
};

let storedAuthCache: (StoredAuthSnapshot & { checkedUntil: number }) | null = null;

export function clearSupabaseStoredAuthCache(): void {
  storedAuthCache = null;
}

function supabaseStorageKey(): string | null {
  try {
    if (!SUPABASE_URL) return null;
    const ref = new URL(SUPABASE_URL).hostname.split('.')[0];
    return `sb-${ref}-auth-token`;
  } catch {
    return null;
  }
}

type JwtAuthClaims = {
  subject: string;
  issuedAt: number;
  expiresAt: number;
};

function jwtAuthClaims(token: string | null | undefined): JwtAuthClaims | null {
  if (!token || typeof globalThis.atob !== 'function') return null;
  try {
    const payload = token.split('.')[1];
    if (!payload) return null;
    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
    const decoded = JSON.parse(globalThis.atob(padded));
    if (typeof decoded?.sub !== 'string') return null;
    return {
      subject: decoded.sub,
      issuedAt: typeof decoded.iat === 'number' ? decoded.iat : 0,
      expiresAt: typeof decoded.exp === 'number' ? decoded.exp : 0,
    };
  } catch {
    return null;
  }
}

async function getValidStoredAuth(): Promise<StoredAuthSnapshot | null> {
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  if (storedAuthCache && storedAuthCache.checkedUntil > nowMs && storedAuthCache.expiresAt - 10 > nowSec) {
    return storedAuthCache;
  }

  const key = supabaseStorageKey();
  if (!key) return null;
  try {
    const raw = await SsrSafeStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const claims = jwtAuthClaims(parsed?.access_token);
    const userId = typeof parsed?.user?.id === 'string'
      ? parsed.user.id
      : claims?.subject;
    if (!parsed?.access_token || typeof parsed.expires_at !== 'number' || !userId) return null;
    if (parsed.expires_at - 10 <= nowSec) return null;
    storedAuthCache = {
      token: parsed.access_token,
      expiresAt: parsed.expires_at,
      userId,
      issuedAt: claims?.issuedAt ?? 0,
      checkedUntil: nowMs + 2_000,
    };
    return storedAuthCache;
  } catch {
    return null;
  }
}

/** Reads the persisted, non-expired access token without entering auth-js' lock. */
export async function getValidStoredAccessToken(): Promise<string | null> {
  return (await getValidStoredAuth())?.token ?? null;
}

async function initWithStoredAuthIfNeeded(url: string, init?: any, input?: any): Promise<any> {
  if (!SUPABASE_URL || !SUPABASE_KEY || url.includes('/auth/v1/')) return init;
  if (!url.startsWith(SUPABASE_URL)) return init;

  const headers = new Headers(init?.headers ?? input?.headers ?? {});
  const authorization = headers.get('authorization');
  const usingPublishableAuth = !authorization || authorization === `Bearer ${SUPABASE_KEY}`;
  const stored = await getValidStoredAuth();
  if (!stored) return init;

  const suppliedToken = authorization?.replace(/^Bearer\s+/i, '') ?? null;
  const suppliedClaims = jwtAuthClaims(suppliedToken);
  const suppliedTokenIsOlder =
    !!suppliedClaims &&
    (
      (suppliedClaims.expiresAt > 0 && suppliedClaims.expiresAt - 10 <= Math.floor(Date.now() / 1000))
      || (stored.issuedAt > 0 && suppliedClaims.issuedAt > 0 && stored.issuedAt > suppliedClaims.issuedAt)
    );
  const staleTokenForSameUser =
    !!suppliedToken &&
    suppliedToken !== SUPABASE_KEY &&
    suppliedToken !== stored.token &&
    suppliedClaims?.subject === stored.userId &&
    suppliedTokenIsOlder;

  // A raw refresh can update AsyncStorage while supabase-js still holds the
  // expired access token in memory. Heal only requests belonging to the same
  // user; never swap credentials across an account change or a late mutation.
  if (!usingPublishableAuth && !staleTokenForSameUser) return init;
  headers.set('authorization', `Bearer ${stored.token}`);
  return { ...(init ?? {}), headers };
}

function timeoutForUrl(url: string): number {
  if (url.includes('/auth/v1/')) return FETCH_TIMEOUT_AUTH_MS;
  if (url.includes('/storage/v1/')) return FETCH_TIMEOUT_STORAGE_MS;
  return FETCH_TIMEOUT_REST_MS;
}

const scheduleList = createListPool(undefined, nativeSyncV2);
const joinQueuedGet = queuedListGets();
function fetchWithTimeout(input: any, init?: any): Promise<Response> {
  const url = typeof input === 'string' ? input : (input?.url ?? String(input));
  const method = String(init?.method ?? input?.method ?? 'GET').toUpperCase();
  const retryTimeoutMs = timeoutForUrl(url);
  const firstTimeoutMs = selectFirstAttemptTimeout({
    method,
    url,
    isNative: Platform.OS !== 'web',
    fullTimeoutMs: retryTimeoutMs,
    staleSocketProbeMs: FETCH_STALE_SOCKET_PROBE_MS,
  });
  const upstream: AbortSignal | undefined = init?.signal;

  const attempt = async (timeoutMs: number): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (upstream) {
      if (upstream.aborted) controller.abort();
      else upstream.addEventListener('abort', () => controller.abort(), { once: true } as any);
    }
    const authInit = await initWithStoredAuthIfNeeded(url, init, input);
    return fetch(input, { ...(authInit ?? {}), signal: controller.signal })
      .finally(() => clearTimeout(timer));
  };

  const dispatch = () => runTimedIdempotentRetry({
    method,
    firstTimeoutMs,
    retryTimeoutMs,
    attempt,
    isUpstreamAborted: () => Boolean(upstream?.aborted),
    onRetry: (elapsedMs, recoveryMs) => {
      console.warn(`[supabase-fetch] timeout ${elapsedMs}ms (socket mort probable) — retry ${recoveryMs}ms sur connexion neuve: ${method} ${url.split('?')[0]}`);
    },
  });
  // Queue only reads already bound to this user's token. A missing credential
  // must not be resolved after a different account signs in.
  const kind = Platform.OS === 'web' ? undefined : listKind(url,method,SUPABASE_URL,nativeSyncV2);
  if (!kind) return dispatch();
  const requestHeaders = new Headers(init?.headers ?? input?.headers ?? {});
  const header = requestHeaders.get('authorization');
  if (!header || header === 'Bearer ' + SUPABASE_KEY) return dispatch();
  if (!jwtAuthClaims(header.replace(/^Bearer\s+/i,''))) {
    // Opaque credentials do not enter the JWT coalescer or authorize a
    // stored-session substitution. Preserve the request's original headers.
    return nativeSyncV2 && queueOpaqueList(header, SUPABASE_KEY)
      ? scheduleList(kind,upstream,dispatch) : dispatch();
  }
  if (nativeSyncV2 && method === 'GET' && !upstream && kind === 'other') {
    return joinQueuedGet(url, requestHeaders, task => scheduleList(kind, undefined, task), dispatch);
  }
  return scheduleList(kind,upstream,dispatch);
}

let lockChain: Promise<unknown> = Promise.resolve();

export function resetAuthLock(reason = 'app resumed from background') {
  lockChain = Promise.resolve();
  console.log(`[supabase-lock] lock chain reset (${reason})`);
}

function safeLock<R>(_name: string, acquireTimeoutMs: number, fn: () => Promise<R>): Promise<R> {
  const previous = lockChain;
  let release!: () => void;
  let released = false;
  const next = new Promise<void>(resolve => { release = resolve; });
  const releaseOnce = () => {
    if (released) return;
    released = true;
    release();
  };
  lockChain = next;

  // CRITICAL FIX: cap acquireTimeoutMs to LOCK_MAX_MS regardless of what
  // supabase-js passes (it can pass Infinity, making the timer never fire).
  const requestedTimeout = Number.isFinite(acquireTimeoutMs) ? acquireTimeoutMs : LOCK_MAX_MS;
  const effectiveTimeout = Math.min(Math.max(50, requestedTimeout), LOCK_MAX_MS);

  const wait = new Promise<void>((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      console.log(`[supabase-lock] acquire timeout after ${effectiveTimeout}ms (was ${acquireTimeoutMs}ms), forcing release`);
      resolve();
    }, effectiveTimeout);
    previous.finally(() => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    });
  });

  return wait.then(async () => {
    const leaseTimer = setTimeout(() => {
      console.log(`[supabase-lock] held longer than ${LOCK_MAX_MS}ms, releasing queue lease`);
      releaseOnce();
    }, LOCK_MAX_MS);
    try {
      return await fn();
    } finally {
      clearTimeout(leaseTimer);
      releaseOnce();
    }
  });
}

const configuredSupabase: SupabaseClientType | null = isSupabaseConfigured
  ? createClient(SUPABASE_URL!, SUPABASE_KEY!, {
      ...(nativeSyncV2 ? { realtime: { heartbeatCallback: wakeHeartbeat.heartbeat } } : {}),
      auth: {
        storage: SsrSafeStorage,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: false,
        lock: Platform.OS === 'web' ? undefined : safeLock,
      } as any,
      global: {
        // Borne TOUTES les requêtes du client (auth, PostgREST, storage) —
        // sans cela une connexion morte du pool OkHttp pend indéfiniment.
        fetch: fetchWithTimeout,
      },
    })
  : null;

let sessionReadCoordinator: ReturnType<
  typeof createSupabaseSessionReadCoordinator<any, any>
> | null = null;

if (configuredSupabase && Platform.OS !== 'web') {
  const auth = configuredSupabase.auth as any;
  const originalGetSession = auth.getSession.bind(auth);
  sessionReadCoordinator = createSupabaseSessionReadCoordinator<any, any>(
    originalGetSession,
  );
  // SupabaseClient's PostgREST/Storage fetch path calls auth.getSession() for
  // every request. Route those calls through one short-lived, account-aware
  // coordinator so a cold-start query burst does not serialize hundreds of
  // AsyncStorage reads through the auth lock.
  auth.getSession = sessionReadCoordinator.getSession;
}

export function primeSupabaseSessionReadCache(session: any | null): void {
  sessionReadCoordinator?.prime(session);
}

export const supabase: SupabaseClientType = configuredSupabase
  ?? (null as unknown as SupabaseClientType);

// ─────────────────────────────────────────────────────────────────────────────
// Démarrage / arrêt du auto-refresh selon l'état de l'app (React Native)
//
// Fix renforcé : au retour en premier plan on réinitialise d'abord le verrou
// AVANT de relancer startAutoRefresh(), de sorte que le refresh qui suit ne
// soit jamais bloqué derrière une promesse fantôme de la session précédente.
// ─────────────────────────────────────────────────────────────────────────────
if (isSupabaseConfigured && Platform.OS !== 'web') {
  let previousAuthAppState = AppState.currentState;
  AppState.addEventListener('change', (state) => {
    try {
      const previousState = previousAuthAppState;
      previousAuthAppState = state;
      if (state === 'active') {
        // createClient(autoRefreshToken: true) already owns the cold-start
        // initialization. Treating the first redundant `active` event as a
        // resume restarted auth while that initialization was refreshing an
        // expired token, creating a multi-second lock race on Android.
        if (previousState === 'active') return;
        // 1. Libère le verrou AVANT le refresh pour éviter tout blocage
        resetAuthLock();
        // 2. Relance le timer de refresh (déclenche un refresh immédiat si expiré)
        (supabase as any).auth?.startAutoRefresh?.();
      } else if (previousState === 'active' || previousState === null) {
        (supabase as any).auth?.stopAutoRefresh?.();
      }
    } catch (err) {
      console.warn('[supabase] auto-refresh toggle failed:', (err as any)?.message ?? err);
    }
  });
}
