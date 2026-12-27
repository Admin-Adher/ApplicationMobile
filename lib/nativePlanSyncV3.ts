import { Platform } from 'react-native';
import { canonicalApiBaseUrl } from './apiBase';
import { privateMediaClientHeaders } from './clientVersion';
import { getSupabaseAuthenticatedSession } from './supabaseRest';
import type { createVisibleSync } from './visibleSync';

type List = ReturnType<typeof createVisibleSync>;
type Owner = Parameters<List['read']>[0];

export function nativePlanSyncV3(owner: Owner | null | undefined): boolean {
  const org = process.env.EXPO_PUBLIC_PLAN_SYNC_V3_ORG;
  return (Platform.OS === 'android' || Platform.OS === 'ios') &&
    !!org && org !== '*' && org.trim() === org && !!owner && owner.organizationId === org &&
    !!owner.id && !!owner.role && owner.role !== 'super_admin';
}

function refused(status: number) {
  return Object.assign(new Error('Plan sync refused'), { status });
}

// Only the two owner-scoped visible manifests use this transport. It never
// receives a fallback reader, an outbox handle or a service credential.
export async function readNativePlanSyncV3(
  list: List, owner: Owner, signal: AbortSignal, current: () => boolean,
) {
  return list.read(owner, signal, current, async params => {
    const origin = canonicalApiBaseUrl();
    if (!/^https:\/\/[a-z\d.-]+(?::\d+)?$/i.test(origin)) throw Error('Plan sync origin unavailable');
    function check() {
      if (signal.aborted || !current()) throw Object.assign(Error('Superseded list read'), { name:'AbortError' });
      if (!nativePlanSyncV3(owner) || owner.id !== params.p_owner || owner.organizationId !== params.p_org ||
          (params.p_kind !== 'reserves' && params.p_kind !== 'site_plans')) throw refused(403);
    }
    const body = JSON.stringify(params);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort',cancel);
    const timer = setTimeout(cancel, 15_000);
    let rejected = false;
    try {
      for (const forceRefresh of [false,true]) {
        check();
        const session = await getSupabaseAuthenticatedSession({forceRefresh});
        check();
        if (controller.signal.aborted) throw Error('Plan sync timed out');
        if (!session?.accessToken || session.userId !== params.p_owner) throw refused(401);
        const response = await fetch(origin + '/api/plan-sync', {
          method:'POST', signal:controller.signal, redirect:'error', credentials:'omit',
          headers:{ ...privateMediaClientHeaders(), 'Content-Type':'application/json',
            Accept:'application/json', Authorization:'Bearer ' + session.accessToken },
          body,
        });
        check();
        if (response.status === 401 && !forceRefresh) {
          rejected = true;
          continue;
        }
        if (response.status !== 200 || response.redirected) throw refused(response.status);
        if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
          throw Error('Invalid plan sync response');
        }
        // The hooks log transport faults. Native JSON errors can contain a
        // fragment of the response, which may include private plan data.
        const data = await response.json().catch(() => { throw Error('Invalid plan sync response'); });
        check();
        if (controller.signal.aborted || !data || data.error || data.fallback) throw Error('Incomplete plan sync');
        return { data };
      }
      throw refused(401);
    } catch (reason) {
      check();
      // A transport failure during a forced refresh cannot undo a prior denial.
      if (rejected) throw refused(401);
      if (controller.signal.aborted) throw Error('Plan sync timed out');
      throw reason;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
    }
  });
}
