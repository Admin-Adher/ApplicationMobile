import { createClient, type SupabaseClient } from '@supabase/supabase-js';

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

export async function verifiedBearer(
  request: Request,
  client?: SupabaseClient | null,
  options?: { reportUnavailable?: boolean; cancelAuthOnDisconnect?: boolean },
) {
  if (client === undefined) {
    client = createServiceClient(options?.cancelAuthOnDisconnect ? request.signal : undefined);
  }
  if (!client && options?.reportUnavailable) throw new Error('Authentication service unavailable');
  if (!client) return null;
  const token = bearerToken(request);
  if (!token) return null;

  const { data: userData, error: userError } = await client.auth.getUser(token);
  const authUser = userData?.user;
  if (userError && options?.reportUnavailable &&
      (!userError.status || userError.status === 408 || userError.status === 429 || userError.status >= 500)) {
    throw new Error('Authentication service unavailable');
  }
  if (userError || !authUser?.id) return null;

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
  const together = options?.checkMediaClient && options?.combineMediaChecks
    ? await readMediaChecks(request, client, authUser.id, await options.readMediaRefs?.(authUser.id)) : undefined;
  const [{ data, error }, mediaGate] = together ?? await Promise.all([
    client.rpc('get_authorization_context_for_user', { p_user_id: authUser.id }),
    options?.checkMediaClient ? enforcePrivateMediaClient(request, client) : undefined,
  ]);
  const row = Array.isArray(data) ? data[0] : data;
  if (error && options?.reportUnavailable) throw new Error('Authorization service unavailable');
  if (error || !row) return null;

  return {
    token,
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
