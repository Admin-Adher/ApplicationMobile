"""Instrument the disposable clone only. Do not fetch anything during instrumentation."""
import argparse
import os
from pathlib import Path
import re

RELAY = re.compile(r'https://bt-qa-[a-f0-9]{16}\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev')
ORG = re.compile(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}')


def once(text, old, new):
    if text.count(old) != 1:
        raise ValueError('Unexpected candidate source')
    return text.replace(old, new)


def instrument_plan_errors(text):
    """Only mark failed/empty plan-query paths in the disposable load build.

    Never emit text from an error, a response, the cache or the session.
    No new loader, request, wait, timeout, fallback or query invalidation.
    """
    start = '  const sitePlansQuery = useQuery({'
    end = '  const displayedPlans = useMemo('
    before, body = text.split(start)
    body, after = body.split(end)
    scoped = '      const sessionReady = await isSupabaseSessionValid();' in body
    if scoped:
        # Also recognize the owner-guarded startup query. Do not remove any
        # guard or change its result when an account or signal changes.
        old = 'if (!current()) return [];'
        if body.count(old) != 5:
            raise ValueError('Unexpected owner guards')
        body = body.replace(old, "if (!current()) { qaAccess('BT_QA_ACCESS_aborted'); return []; }")
    else:
        body = once(body, '        if (signal.aborted) return cached ?? [];\n        if (error)',
                    "        if (signal.aborted) { qaAccess('BT_QA_ACCESS_aborted'); return cached ?? []; }\n        if (error)")
    for condition, marker in [
        ('!isSupabaseConfigured', "'BT_QA_ACCESS_config'"),
        ('!sessionReady' if scoped else '!(await isSupabaseSessionValid())', "'BT_QA_ACCESS_session'"),
        ('!queueLoaded || signal.aborted', "!queueLoaded ? 'BT_QA_ACCESS_queue' : 'BT_QA_ACCESS_aborted'"),
    ]:
        body = once(body, f'if ({condition}) return cached ?? [];',
                    f"if ({condition}) {{ qaAccess({marker}); return cached ?? []; }}")
    body = once(body, '        return merged;',
                "        if (merged.length === 0) qaAccess('BT_QA_ACCESS_empty');\n        return merged;")
    body = once(body, '      } catch (err) {', """      } catch (err) {
        try {
          if (signal.aborted || (err as Error)?.name === 'AbortError') qaAccess('BT_QA_ACCESS_aborted');
          else if ((err as Error)?.message === 'Plan sync timed out') qaAccess('BT_QA_ACCESS_timeout');
          else if (['Invalid plan sync response','Incomplete plan sync','Incomplete delegated list',
                   'Empty list response'].includes((err as Error)?.message)) qaAccess('BT_QA_ACCESS_invalid');
          else switch ((err as {status?: number})?.status) {
            case 401: qaAccess('BT_QA_ACCESS_auth'); break;
            case 403: qaAccess('BT_QA_ACCESS_forbidden'); break;
            case 429: qaAccess('BT_QA_ACCESS_limited'); break;
            case 500: case 502: case 503: case 504: qaAccess('BT_QA_ACCESS_server'); break;
            default: qaAccess('BT_QA_ACCESS_other');
          }
        } catch { /* Optional, never replace the original error. */ }""")
    body = once(body, '        if (scoped && isVisibleReadDenied(err)) {',
                "        if (scoped && isVisibleReadDenied(err)) {\n          qaAccess('BT_QA_ACCESS_denied');")
    body = once(body, "        console.warn('[useChantiers/sitePlans] fetch failed, using cache', err);",
                "        qaAccess('BT_QA_ACCESS_cache');")
    query = "    queryFn: async ({ signal }): Promise<SitePlan[]> => {"
    body = once(body, query, query + """
      function qaAccess(marker: string) {
        try {
          if (!delegated) console.info('BT_QA_ACCESS_legacy');
          console.info(marker);
        } catch { /* Diagnostics cannot affect this query. */ }
      }""")
    return before + start + body + end + after


def instrument(native, network, origin, load=False):
    if not RELAY.fullmatch(origin):
        raise ValueError('Invalid disposable relay')
    # Preserve the actual organization, actor, queue and feature gates. The
    # only URL change is canonical API -> the explicitly bound QA relay.
    native = once(native, "import { canonicalApiBaseUrl } from './apiBase';",
                  "import { observeD1 } from './v3Network';")
    native = once(native, "  return list.read(owner, signal, current, async params => {\n"
                          "    const origin = canonicalApiBaseUrl();",
                  "  const origin = '" + origin + "';\n"
                  "  const qaD1 = observeD1(origin);\n"
                  "  const qaRows = await list.read(owner, signal, current, async params => {")
    native = once(native, "const response = await fetch(origin + '/api/plan-sync', {",
                  "const response = await qaD1.send(params.p_kind, origin + '/api/plan-sync', {")
    native = once(native, "    }\n  });\n}",
                  "    }\n  });\n"
                  "  if (!signal.aborted && current() && nativePlanSyncV3(owner)) qaD1.accepted();\n"
                  "  return qaRows;\n}")
    if load:
        # Keep Metro's literal imports local to the synthetic build and
        # resolve them after application initialization to avoid a cycle.
        network = once(network, '  return tracked(action, run, init.signal);',
                       """  const request = tracked(action, run, init.signal);
  if (!init.signal?.aborted) {
    try {
      const {queryClient} = require('./queryClient');
      const {queryKeys} = require('./queryKeys');
      refreshActiveLists(queryClient, queryKeys);
      console.info('BT_QA_D1_LOAD');
    } catch { /* Missing pressure cannot be certified. */ }
  }
  return request;""")
    return native, network


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('origin')
    parser.add_argument('--load',action='store_true')
    args=parser.parse_args()
    if (os.getenv('GITHUB_ACTIONS') != 'true' or os.getenv('BUILD') != 'candidate'
            or Path.cwd().name != 'candidate' or os.getenv('EXPO_PUBLIC_SUPABASE_URL') != args.origin
            or not ORG.fullmatch(os.getenv('EXPO_PUBLIC_PLAN_SYNC_V3_ORG',''))):
        raise SystemExit('Not a scoped disposable build')
    src=Path('lib/nativePlanSyncV3.ts')
    lib=Path('lib/v3Network.js')
    if lib.read_bytes() != Path(__file__).with_name('v3-network.mjs').read_bytes():
        raise SystemExit('Wrong network observer')
    native, network = instrument(src.read_text(),lib.read_text(),args.origin,args.load)
    if args.load:
        query = Path('hooks/queries/useChantiers.ts')
        query.write_text(instrument_plan_errors(query.read_text()))
    src.write_text(native)
    if args.load:
        lib.write_text(network)


if __name__ == '__main__':
    main()
