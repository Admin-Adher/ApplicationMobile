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
    src.write_text(native)
    if args.load:
        lib.write_text(network)


if __name__ == '__main__':
    main()
