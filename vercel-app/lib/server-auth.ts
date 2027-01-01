import { planIdentity, planReader, type PlanIdentity } from './plan-reader-acl';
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
  mediaPlan?: { owner: string; id: string; ref: string; visible: boolean; candidates?: Record<string, any>[] };
  mediaBatch?: { owner: string; refs: string[]; signal: AbortSignal; candidates?: Record<string, any>[] };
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

export function createServiceClient(): SupabaseClient | null {
  const url = supabaseUrl();
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export function bearerToken(request: Request): string | null {
  const auth = request.headers.get('authorization') ?? '';
  if (!auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim() || null;
}

export async function verifiedBearer(
  request: Request,
  client: SupabaseClient | null = createServiceClient(),
  options?: { reportUnavailable?: boolean },
) {
  if (!client && options?.reportUnavailable) throw new Error('Authentication service unavailable');
  if (!client) return null;
  const token = bearerToken(request);
  if (!token) return null;

  const { data: userData, error: userError } = await client.auth.getUser(token);
  const authUser = userData?.user;
  if (userError && options?.reportUnavailable && (!userError.status || userError.status >= 500 || userError.status === 429)) {
    throw new Error('Authentication service unavailable');
  }
  if (userError || !authUser?.id) return null;

  return { client, token, authUser };
}

type WebPlan = { id: string; ref: string };
type WebMediaLookup = WebPlan | { refs: string[] };
type PlanSession = {
  caller: SupabaseClient;
  reader: NonNullable<ReturnType<typeof planReader>>;
  ticket: PlanIdentity;
  plan: WebPlan;
};

// Only an exact plan hint can predict the RLS query. Other web batches
// still verify the actual linked rows under the caller's bearer afterwards.
async function readMediaAccess(request: Request, client: SupabaseClient, owner: string,
  token: string, lookup: WebMediaLookup, session?: PlanSession) {
  const plan = 'id' in lookup ? lookup : undefined;
  if (session && (!plan || plan.id !== session.plan.id || plan.ref !== session.plan.ref))
    throw Error('Plan lookup changed');
  const refs = 'refs' in lookup ? lookup.refs.slice() : [lookup.ref];
  const caller = session?.caller ?? (plan ? createUserScopedClient(token) : undefined);
  if ((plan && !caller) || request.signal.aborted) throw new Error('Media access unavailable');
  const reader = session?.reader ?? (plan && caller ? planReader() : undefined);
  const ticket = session?.ticket ?? (reader && caller ? await planIdentity(caller, request.signal) : undefined);
  if (reader && ticket?.actor !== owner) throw Error('Plan session unavailable');
  const access = reader && ticket && plan && caller ? await reader(ticket, {
    kind:'pdf', plan:plan.id, scope:plan.ref,
  },caller,request.signal) : undefined;
  const source = async () => {
    const registry = client.rpc('server_read_media_batch', { p_user_id: owner, p_refs: refs });
    const visibility = plan && caller ? caller.from('site_plans').select('id').in('id', [plan.id]) : undefined;
    return Promise.all([
      registry.abortSignal?.(request.signal) ?? registry,
      visibility?.abortSignal?.(request.signal) ?? visibility,
    ]);
  };
  const [{data,error},scoped] = access?.data ?
    [{ data:access.data.service, error:null },{ data:[access.data.visible], error:null }] : await source();
  if (request.signal.aborted || (plan && (!scoped || scoped.error))) throw new Error('Plan visibility unavailable');
  const mediaPlan: AuthenticatedRequest['mediaPlan'] = plan ? { owner, ...plan,
    visible: Array.isArray(scoped?.data) && scoped.data.length === 1 && scoped.data[0].id === plan.id,
  } : undefined;
  const mediaBatch: AuthenticatedRequest['mediaBatch'] = plan ? undefined : { owner, refs, signal: request.signal };
  // Keep the older schema compatibility of the single-plan reader only.
  if (mediaPlan && error?.code === 'PGRST202') return { mediaPlan, mediaBatch };
  if (error || !data?.control || data.authority === undefined ||
      (data.authority !== null && data.authority?.user_id !== owner)) {
    throw new Error('Plan access unavailable');
  }
  const gate = checkPrivateMediaClient(request, data.control);
  if (gate.allowed && data.authority) {
    if (data.authority.membership_status !== 'active' && data.authority.is_platform_admin !== true)
      throw new Error('Invalid membership');
    if (data.overflow === true) {
      if (data.candidates !== undefined) throw new Error('Invalid media overflow');
    } else {
      if (data.overflow !== undefined || !Array.isArray(data.candidates) || data.candidates.length > 250 ||
          data.candidates.some((row: Record<string, unknown> | null) => !row ||
            typeof row.asset_id !== 'string' || !row.asset_id || typeof row.organization_id !== 'string' ||
            !row.organization_id || typeof row.object_key !== 'string' || !row.object_key ||
            typeof row.provider !== 'string' || !row.provider))
        throw new Error('Invalid media registry');
      if (mediaPlan) {
        if (access && mediaPlan.visible) {
          await access.confirm({visible:{id:mediaPlan.id},service:data});
          if (access.data) console.info('plan-reader-acl','pdf','granted','live');
        }
        mediaPlan.candidates = data.candidates;
      }
      if (mediaBatch) mediaBatch.candidates = data.candidates;
    }
  }
  return { mediaPlan, mediaBatch, checks: [{ data: data.authority, error: null }, gate] as const };
}

export async function authenticateRequest(
  request: Request,
  client: SupabaseClient | null = createServiceClient(),
  options?: { reportUnavailable?: boolean; checkMediaClient?: boolean;
    predictWebPlan?: () => Promise<WebPlan | undefined>;
    readWebMedia?: (owner: string) => Promise<WebMediaLookup | undefined> },
): Promise<AuthenticatedRequest | null> {
  // Same principal proof as openPlanBundle. PostgREST validates the bearer,
  // then the stamp RPC verifies the live account and session on the primary.
  // A denial or failure here must never retry through a different identity.
  let proof: PlanSession | undefined;
  const predict = client && options?.checkMediaClient && options.readWebMedia &&
    request.headers.get('x-buildtrack-client') === 'web' && process.env.VERCEL_ENV === 'production' &&
    process.env.BT_PLAN_ACL_V1 ? options.predictWebPlan : undefined;
  const bearer = predict && bearerToken(request);
  if (predict && bearer) {
    const plan = await predict();
    request.signal.throwIfAborted();
    if (plan) {
      const reader = planReader();
      const caller = createUserScopedClient(bearer);
      if (!reader || !caller) throw Error('Plan reader unavailable');
      const ticket = await planIdentity(caller,request.signal);
      if (!ticket) return null;
      proof = {caller, reader, ticket, plan};
    }
  }
  const session = proof && bearer ? {token:bearer,authUser:{id:proof.ticket.actor,email:undefined}} :
    await verifiedBearer(request,client,options);
  if (!session || !client) return null;
  const { token, authUser } = session;
  const lookup = options?.checkMediaClient ? await options.readWebMedia?.(authUser.id) : undefined;
  const combined = lookup ? await readMediaAccess(request, client, authUser.id, token, lookup, proof) : undefined;
  // After verifying the bearer, these checks have no data dependency.
  // Wait for both before the caller can load any private plan or issue.
  const [{ data, error }, mediaGate] = combined?.checks ?? await Promise.all([
    client.rpc('get_authorization_context_for_user', { p_user_id: authUser.id }),
    options?.checkMediaClient ? enforcePrivateMediaClient(request, client) : undefined,
  ]);
  const row = Array.isArray(data) ? data[0] : data;
  if (error && options?.reportUnavailable) throw new Error('Authorization service unavailable');
  if (error || !row) return null;
  if (proof && row.user_id !== authUser.id) throw Error('Plan owner mismatch');

  return {
    token,
    ...(mediaGate ? { mediaGate } : {}),
    ...(combined?.mediaPlan ? { mediaPlan: combined.mediaPlan } : {}),
    ...(combined?.mediaBatch ? { mediaBatch: combined.mediaBatch } : {}),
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
