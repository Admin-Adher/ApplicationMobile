import type { Session } from '@supabase/supabase-js';
import { authenticatedWorkspaceState, type AuthenticatedWorkspaceState } from './authenticated-workspace-state';
import { boundedRead } from './bounded-read';

type Lookup = () => Promise<{ data: { session: Session | null }; error: unknown }>;

function failedLookup(error: unknown): AuthenticatedWorkspaceState {
  const { status, code, name } = (error ?? {}) as { status?: number; code?: string; name?: string };
  if (status === 401 || status === 403 || name === 'AuthSessionMissingError' ||
      ['session_not_found', 'session_expired', 'bad_jwt', 'no_authorization', 'user_banned',
        'user_not_found', 'invalid_grant', 'refresh_token_not_found', 'refresh_token_already_used'].includes(code ?? '')) {
    return { status: 'anonymous', reason: 'expired' };
  }
  return { status: 'unavailable' };
}

// The SDK can emit INITIAL_SESSION(null) for both an empty account and a
// failed token refresh. Only the explicit lookup distinguishes these cases.
// Keep the subscription alive across retries. A real auth event supersedes
// every pending lookup, even when getSession itself cannot be cancelled.
export function restoreWorkspaceSession(lookup: Lookup, publish: (state: AuthenticatedWorkspaceState) => void) {
  let pending: AbortController | undefined;
  let closed = false;
  let initial = true;
  let hadSession = false;
  let unavailable = false;

  function commit(next: AuthenticatedWorkspaceState) {
    initial = false;
    pending?.abort();
    pending = undefined;
    unavailable = next.status === 'unavailable';
    if (next.status === 'authenticated') hadSession = true;
    if (next.status === 'anonymous') hadSession = false;
    publish(next);
  }

  async function check() {
    const controller = new AbortController();
    pending = controller;
    let next: AuthenticatedWorkspaceState;
    try {
      const result = await boundedRead(signal => {
        signal.throwIfAborted();
        return lookup();
      }, { signal: controller.signal, timeoutMs: 8_000, retries: 0 });
      if (result.error) next = failedLookup(result.error);
      else if (result.data?.session === undefined) next = { status: 'unavailable' };
      else next = authenticatedWorkspaceState(result.data.session, { hadSession, intendedSignOut: false });
    } catch (error) {
      next = failedLookup(error);
    }
    if (!closed && pending === controller) commit(next);
  }

  void check();
  return {
    event(event: string, session: Session | null, intendedSignOut = false) {
      if (closed || (event === 'INITIAL_SESSION' && (!initial || !session))) return;
      if (!session && event !== 'SIGNED_OUT') return;
      commit(authenticatedWorkspaceState(session, { event, hadSession, intendedSignOut }));
    },
    retry() {
      if (closed || !unavailable || pending) return;
      unavailable = false;
      publish({ status: 'checking' });
      void check();
    },
    close() {
      closed = true;
      pending?.abort();
      pending = undefined;
    },
  };
}

// A missing profile uses one POST. Even if the SDK stalls while obtaining
// its token, the page must be able to leave the pending state. There is no
// automatic retry of this write, including for an ambiguous timeout.
export async function provisionWorkspaceProfile(
  owner: AbortSignal,
  create: (signal: AbortSignal) => PromiseLike<{ error: unknown; status?: number }>,
) {
  owner.throwIfAborted();
  const request = new AbortController();
  const cancel = () => request.abort(owner.reason);
  owner.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => {
    request.abort(Object.assign(new Error('PROFILE_TIMEOUT'), { code: 'READ_TIMEOUT' }));
  }, 8_000);
  try {
    const stopped = new Promise<never>((_, reject) => {
      request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true });
    });
    const response = await Promise.race([create(request.signal), stopped]);
    if (response.error) throw Object.assign(new Error('PROFILE_CREATE_FAILED'), response.error, { status: response.status });
  } finally {
    clearTimeout(timer);
    owner.removeEventListener('abort', cancel);
  }
}
