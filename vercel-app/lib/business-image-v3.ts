import type { AuthenticatedRequest } from './server-auth';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function businessImageEnabled({authority}: AuthenticatedRequest) {
  return process.env.PLAN_BUSINESS_IMAGES_V3_MODE === 'active' &&
    Boolean(authority.organizationId) && authority.organizationId === process.env.PLAN_READER_V3_ORG;
}

// Only use after authenticateRequest has verified this exact bearer via getUser.
// A missing or malformed session cannot authorize an upload under the fence.
export function businessImageSession({ authority, token }: AuthenticatedRequest) {
  const org = process.env.PLAN_READER_V3_ORG;
  const site = process.env.PLAN_READER_V3_SITE;
  if (process.env.PLAN_BUSINESS_IMAGES_V3_MODE !== 'active' || !org || !uuid.test(org) ||
      org !== authority.organizationId || authority.membershipStatus !== 'active' ||
      !site || site === '*' || site.trim() !== site || site.length > 255 ||
      process.env.PLAN_READER_V3_MODE !== 'active' || process.env.PLAN_WRITES_V3_MODE !== 'active' ||
      process.env.PLAN_MEDIA_V3_MODE !== 'active') return;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return;
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (claims.sub !== authority.userId || claims.role !== 'authenticated' ||
        typeof claims.session_id !== 'string' || !uuid.test(claims.session_id) ||
        !Number.isSafeInteger(claims.exp) || claims.exp * 1000 <= Date.now()) return;
    return { p_user_id: authority.userId, p_org: org, p_site: site, p_session: claims.session_id };
  } catch {
    return;
  }
}

export function businessImageKey(org: string, asset: string, key: string) {
  if (!uuid.test(org) || !uuid.test(asset) || typeof key !== 'string') return false;
  const prefix = org + '/photo/' + asset + '/business-v3-';
  return key.startsWith(prefix) && uuid.test(key.slice(prefix.length));
}
