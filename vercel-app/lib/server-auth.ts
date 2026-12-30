import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';

export type ServerAuthority = {
  userId: string;
  email: string;
  organizationId: string | null;
  role: string;
  companyId: string | null;
  permissionsOverride: Record<string, boolean>;
  membershipStatus: string | null;
  roleVersion: number;
  isPlatformAdmin: boolean;
};

export type OrganizationUser = {
  id: string;
  name: string;
  email: string;
  preferredLanguage: string | null;
  organizationId: string;
  role: string;
  companyId: string | null;
  permissionsOverride: Record<string, boolean>;
  membershipStatus: string;
};

export type AuthenticatedRequest = {
  // Result for the current request only, never persisted across calls.
  mediaPlatform?:string;
  mediaGate?: PrivateMediaClientGate;
  mediaBatch?: { owner: string; refs: readonly string[]; candidates: unknown[] };
  authority: ServerAuthority;
  token: string;
  supabase: SupabaseClient;
};

export type PrivateMediaClientGate = {
  allowed: boolean;
  status: number;
  reason?: string;
  minimumAndroidBuild?: number;
  minimumMediaProtocol?: number;
};

function supabaseUrl(): string {
  return String(
    process.env.NEXT_PUBLIC_SUPABASE_URL
      ?? process.env.EXPO_PUBLIC_SUPABASE_URL
      ?? '',
  ).trim();
}

// getUser(token) has no signal parameter. Only bind its fetch to this
// request. PostgREST and storage keep their own transport options intact.
function cancellableAuthFetch(signal: AbortSignal): typeof fetch {
  return (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.split('?', 1)[0].endsWith('/auth/v1/user')) return fetch(input, init);
    const sdkSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    return fetch(input, {
      ...init,
      cache: 'no-store',
      signal: sdkSignal ? AbortSignal.any([signal, sdkSignal]) : signal,
    });
  };
}

export function createServiceClient(authSignal?: AbortSignal): SupabaseClient | null {
  const url = supabaseUrl();
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    ...(authSignal ? { global: { fetch: cancellableAuthFetch(authSignal) } } : {}),
  });
}

export function bearerToken(request: Request): string | null {
  const auth = request.headers.get('authorization') ?? '';
  if (!auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim() || null;
}

// Only the active V3 read endpoints use the service-created verifier this way.
// Explicit clients, writes, legacy reads and other pilots keep their own call.
// This table is local to one server instance and contains *pending* checks
// only. A different token (including a refresh) always starts a fresh check.
const pendingReads = new Map<string, ReadCheck>();
const authDeadlineMs = 8_000; // leave time for the Worker within the mobile 15 s deadline
const joinWindowMs = 500;
const unavailable = () => new Error('Authentication service unavailable');
type ReadResult = User | null | undefined; // revoked/invalid = null, unavailable = undefined
type ReadCheck = {
  started: number;
  waiters: Set<(result: ReadResult) => void>;
  finish: (result?: ReadResult) => void;
};

async function planReadKey(request: Request, token: string): Promise<string | undefined> {
  if (request.method !== 'POST' || process.env.PLAN_READER_V3_MODE !== 'active' ||
      process.env.PLAN_SYNC_V3_MODE !== 'active') return;
  const { pathname, search, hash, origin } = new URL(request.url);
  const media = pathname === '/api/plan-media-v3' && process.env.PLAN_MEDIA_V3_MODE === 'active';
  if (search || hash || (!media && pathname !== '/api/copilot/file' && pathname !== '/api/plan-sync')) return;
  const site = process.env.PLAN_READER_V3_SITE;
  const org = process.env.PLAN_READER_V3_ORG;
  if (!site || site === '*' || site.length > 255 || site.trim() !== site ||
      !org || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(org)) return;
  const bytes = new TextEncoder().encode(JSON.stringify([
    origin, org, site, supabaseUrl(), process.env.SUPABASE_SERVICE_ROLE_KEY, token,
  ]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function checkedUser(client: SupabaseClient, token: string, reportUnavailable?: boolean, planRead = false) {
  const { data, error } = await client.auth.getUser(token);
  if (error && reportUnavailable &&
      (!error.status || error.status === 408 || error.status === 429 || error.status >= 500)) {
    throw unavailable();
  }
  // An incomplete successful response is not evidence that a session ended.
  if (planRead && !error && !data?.user?.id) throw unavailable();
  if (error || !data?.user?.id) return null;
  return data.user;
}

function beginReadCheck(key: string | undefined, token: string): ReadCheck {
  const controller = new AbortController();
  const client = createServiceClient(controller.signal);
  if (!client) throw unavailable();
  let done = false;
  const check: ReadCheck = {
    started: Date.now(),
    waiters: new Set(),
    finish(result) {
      if (done) return;
      done = true;
      if (Date.now() - check.started >= authDeadlineMs) result = undefined;
      clearTimeout(timer);
      if (key && pendingReads.get(key) === check) pendingReads.delete(key);
      if (result === undefined) controller.abort();
      // Remove the check before releasing any caller, including a retry
      // scheduled from one of the waiting requests.
      for (const receive of check.waiters) receive(result);
      check.waiters.clear();
    },
  };
  const timer = setTimeout(() => check.finish(), authDeadlineMs);
  if (key) pendingReads.set(key, check);
  void checkedUser(client, token, true, true).then(check.finish, () => check.finish());
  return check;
}

function planReadUser(key: string, token: string, signal: AbortSignal): Promise<User | null> {
  if (signal.aborted) throw unavailable();
  const current = pendingReads.get(key);
  const age = current && Date.now() - current.started;
  const join = current && age !== undefined && age >= 0 && age <= joinWindowMs && current.waiters.size < 8;
  // A slow prior lookup or full table cannot delay a new authentication.
  // Run a separate, bounded lookup without replacing an earlier caller's check.
  const check = join ? current : beginReadCheck(!current && pendingReads.size < 64 ? key : undefined, token);
  return new Promise((resolve, reject) => {
    function receive(result: ReadResult) {
      signal.removeEventListener('abort', cancel);
      check.waiters.delete(receive);
      if (signal.aborted || result === undefined) reject(unavailable());
      else resolve(result);
    }
    function cancel() {
      receive(undefined);
      if (!check.waiters.size) check.finish();
    }
    check.waiters.add(receive);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
  });
}

export async function verifiedBearer(
  request: Request,
  client?: SupabaseClient | null,
  options?: { reportUnavailable?: boolean; cancelAuthOnDisconnect?: boolean },
) {
  const token = bearerToken(request);
  if (client === undefined && token && options?.reportUnavailable && options.cancelAuthOnDisconnect) {
    const key = await planReadKey(request, token);
    if (key) {
      const user = await planReadUser(key, token, request.signal);
      if (request.signal.aborted) throw unavailable();
      if (!user) return null;
      // Share neither the service client nor mutable user data across requests.
      const isolated = createServiceClient(request.signal);
      if (!isolated) throw unavailable();
      return { client: isolated, token, authUser: structuredClone(user) };
    }
  }
  if (client === undefined) {
    client = createServiceClient(options?.cancelAuthOnDisconnect ? request.signal : undefined);
  }
  if (!client && options?.reportUnavailable) throw new Error('Authentication service unavailable');
  if (!client) return null;
  if (!token) return null;
  const authUser = await checkedUser(client, token, options?.reportUnavailable);
  if (!authUser) return null;
  return { client, token, authUser };
}

async function readMediaChecks(request: Request, client: SupabaseClient, owner: string, refs?: string[]) {
  if (request.signal.aborted) throw new Error('Request aborted');
  const batch = refs?.length ? refs.slice() : undefined;
  const read = batch
    ? client.rpc('server_read_media_batch', { p_user_id: owner, p_refs: batch })
    : client.rpc('server_read_media_access', { p_user_id: owner });
  const { data, error } = await (read.abortSignal?.(request.signal) ?? read);
  if (request.signal.aborted) throw new Error('Request aborted');
  // An old schema may be visible during deployment. Never retry a timeout,
  // failed check or missing membership on a less restrictive path.
  if (error?.code === 'PGRST202') return undefined;
  if (error || !data || !('authority' in data) ||
      (data.authority !== null && data.authority?.user_id !== owner)) {
    throw new Error('Authorization service unavailable');
  }
  const gate = checkPrivateMediaClient(request, data.control);
  let mediaBatch: AuthenticatedRequest['mediaBatch'];
  if (batch && data.authority && gate.allowed && data.overflow !== true) {
    if (!Array.isArray(data.candidates) || data.candidates.length > 250) {
      throw new Error('Media registry unavailable');
    }
    mediaBatch = { owner, refs: batch, candidates: data.candidates };
  }
  return [{ data: data.authority, error: null }, gate, mediaBatch] as const;
}

export async function authenticateRequest(
  request: Request,
  client: SupabaseClient | null = createServiceClient(),
  options?: { reportUnavailable?: boolean; checkMediaClient?: boolean; combineMediaChecks?: boolean;
    readMediaRefs?: (owner: string) => Promise<string[]> },
): Promise<AuthenticatedRequest | null> {
  const session = await verifiedBearer(request,client,options);
  if (!session || !client) return null;
  const { token, authUser } = session;
  const combined = options?.checkMediaClient && options?.combineMediaChecks;
  // Always parse authenticated batches and charge the rate limiter, even on a
  // schema without the optional aggregate RPC. The preview can explicitly
  // select the installed checks and avoid a redundant missing-function call.
  const refs = combined ? await options.readMediaRefs?.(authUser.id) : undefined;
  const platform = request.headers.get('x-buildtrack-client')?.trim().toLowerCase();
  const separate = combined && process.env.VERCEL_ENV === 'preview' &&
    process.env.BT_EU_MODE === 'preview' && process.env.BT_MEDIA_ACCESS_MODE === 'separate' &&
    (platform === 'web' || platform === 'android');
  if (combined && request.signal.aborted) throw unavailable();
  const together = combined && !separate
    ? await readMediaChecks(request, client, authUser.id, refs) : undefined;
  const [{ data, error }, mediaGate] = together ?? await Promise.all([
    client.rpc('get_authorization_context_for_user', { p_user_id: authUser.id }),
    options?.checkMediaClient ? enforcePrivateMediaClient(request, client) : undefined,
  ]);
  const row = Array.isArray(data) ? data[0] : data;
  if (error && options?.reportUnavailable) throw new Error('Authorization service unavailable');
  if (error || !row) return null;
  if (separate && (request.signal.aborted || row.user_id !== authUser.id ||
      (Array.isArray(data) && data.length !== 1))) throw unavailable();

  return {
    token,
    ...(process.env.BT_EU_MODE ? {mediaPlatform:request.headers.get('x-buildtrack-client')??''} : {}),
    ...(mediaGate ? { mediaGate } : {}),
    ...(together?.[2] ? {mediaBatch:together[2]} : {}),
    supabase: client,
    authority: {
      userId: authUser.id,
      email: String(authUser.email ?? '').trim().toLowerCase(),
      organizationId: row.organization_id ?? null,
      role: String(row.role ?? ''),
      companyId: row.company_id ?? null,
      permissionsOverride: row.permissions_override && typeof row.permissions_override === 'object'
        ? row.permissions_override as Record<string, boolean>
        : {},
      membershipStatus: row.membership_status ?? null,
      roleVersion: Number(row.role_version ?? 0),
      isPlatformAdmin: row.is_platform_admin === true,
    },
  };
}

export async function enforcePrivateMediaClient(
  request: Request,
  client: SupabaseClient,
): Promise<PrivateMediaClientGate> {
  const { data, error } = await client.rpc('server_get_private_media_storage_status');
  if (error || !data) {
    return { allowed: false, status: 503, reason: 'security_control_plane_unavailable' };
  }
  return checkPrivateMediaClient(request,data);
}

export function checkPrivateMediaClient(
  request: Request, data: { enabled: boolean; details?: Record<string, unknown> },
): PrivateMediaClientGate {
  if (typeof data?.enabled !== 'boolean') return { allowed: false, status: 503 };
  if (data.enabled !== true) return { allowed: true, status: 200 };

  const details = data.details && typeof data.details === 'object' ? data.details : {};
  const minimumAndroidBuild = Math.max(0, Number(details.minimum_android_build ?? 0) || 0);
  const minimumMediaProtocol = Math.max(1, Number(details.minimum_media_protocol ?? 1) || 1);
  const platform = String(request.headers.get('x-buildtrack-client') ?? '').trim().toLowerCase();
  const protocol = Number(request.headers.get('x-buildtrack-media-protocol') ?? 0);
  const build = Number(request.headers.get('x-buildtrack-build') ?? 0);

  if (!['android', 'ios', 'web'].includes(platform) || protocol < minimumMediaProtocol) {
    return {
      allowed: false,
      status: 426,
      reason: 'private_media_client_upgrade_required',
      minimumAndroidBuild,
      minimumMediaProtocol,
    };
  }
  if (platform === 'android' && minimumAndroidBuild > 0 && build < minimumAndroidBuild) {
    return {
      allowed: false,
      status: 426,
      reason: 'android_build_upgrade_required',
      minimumAndroidBuild,
      minimumMediaProtocol,
    };
  }
  return { allowed: true, status: 200, minimumAndroidBuild, minimumMediaProtocol };
}

export function createUserScopedClient(token: string): SupabaseClient | null {
  const url = supabaseUrl();
  const anonKey = String(
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
      ?? process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY
      ?? '',
  ).trim();
  if (!url || !anonKey || !token) return null;
  return createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

export async function getOrganizationUsers(
  client: SupabaseClient,
  organizationId: string,
  includeInactive = false,
): Promise<OrganizationUser[]> {
  let membershipQuery = client
    .from('organization_memberships')
    .select('user_id, organization_id, role, company_id, permissions_override, status')
    .eq('organization_id', organizationId);
  if (!includeInactive) membershipQuery = membershipQuery.eq('status', 'active');
  const { data: memberships, error: membershipError } = await membershipQuery;
  if (membershipError) throw membershipError;
  const memberRows = memberships ?? [];
  const userIds = memberRows.map(row => String(row.user_id)).filter(Boolean);
  if (userIds.length === 0) return [];
  const { data: profiles, error: profileError } = await client
    .from('profiles')
    .select('id, name, email, preferred_language')
    .in('id', userIds);
  if (profileError) throw profileError;
  const profileById = new Map((profiles ?? []).map(profile => [String(profile.id), profile]));
  return memberRows.map(membership => {
    const profile: any = profileById.get(String(membership.user_id)) ?? {};
    return {
      id: String(membership.user_id),
      name: String(profile.name ?? ''),
      email: String(profile.email ?? '').trim().toLowerCase(),
      preferredLanguage: profile.preferred_language ?? null,
      organizationId: String(membership.organization_id),
      role: String(membership.role ?? ''),
      companyId: membership.company_id ?? null,
      permissionsOverride: membership.permissions_override && typeof membership.permissions_override === 'object'
        ? membership.permissions_override as Record<string, boolean>
        : {},
      membershipStatus: String(membership.status ?? ''),
    };
  });
}

export async function getOrganizationUser(
  client: SupabaseClient,
  organizationId: string,
  userId: string,
  includeInactive = false,
): Promise<OrganizationUser | null> {
  const users = await getOrganizationUsers(client, organizationId, includeInactive);
  return users.find(user => user.id === userId) ?? null;
}
