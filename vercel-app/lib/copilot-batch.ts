import type { Input } from '../../lib/copilot/contracts';
import { check } from './copilot-input';
import { checkRateLimit } from './rateLimit';
import { bearerToken, type AuthenticatedRequest } from './server-auth';

// Only the server-side inventory creates this handle from a scoped snapshot.
// Neither a JSON body nor a header can supply a ticket or its credentials.
declare const inventory: unique symbol;
export type Survey = { readonly [inventory]: true };
const surveys = new WeakMap<Survey, {
  owner: string;
  organizationId: string | null;
  token: string;
  client: AuthenticatedRequest['supabase'];
  projectId: string;
  remaining: Set<string>;
  expires: number;
}>();

export function createSurvey(auth: AuthenticatedRequest, projectId: string, planIds: string[]): Survey {
  const { userId: owner, organizationId, membershipStatus } = auth.authority;
  const remaining = new Set(planIds);
  check(owner && projectId && remaining.size && planIds.every(id => typeof id === 'string' && id), 'FORBIDDEN');
  // The HTTP entry point already charged one question. Limit expensive
  // inventories per caller across sites, without truncating any inventory.
  const large = remaining.size > 45;
  check(checkRateLimit((large ? 'copilot-survey-large:' : 'copilot-survey:') + owner,
    large ? 3 : 10, 60_000).allowed, 'RATE');
  const survey = Object.freeze({}) as Survey;
  surveys.set(survey, { owner, organizationId: membershipStatus === 'active' ? organizationId : null,
    token: auth.token, client: auth.supabase, projectId, remaining, expires: Date.now() + 120_000 });
  return survey;
}

export function takeSurveyPlan(survey: Survey, request: Request, input: Input, page: number) {
  const state = surveys.get(survey);
  check(state && Date.now() < state.expires && input.projectId === state.projectId &&
    input.task === 'plan' && input.planId && page === 1 &&
    request.headers.get('x-buildtrack-prepared') === '1' &&
    !request.headers.has('x-buildtrack-compare') && !request.headers.has('x-buildtrack-plan-catalog'), 'FORBIDDEN');
  const { token, owner, organizationId, client } = state;
  check(token && bearerToken(request) === token, 'SESSION');
  check(organizationId, 'FORBIDDEN');
  // Spend once, synchronously, before any RPC. A private V2 fallback may
  // reuse this session within the same opening, never in another call.
  check(state.remaining.delete(input.planId), 'FORBIDDEN');
  if (!state.remaining.size) surveys.delete(survey);
  return { client, token, authUser: { id: owner }, organizationId };
}
