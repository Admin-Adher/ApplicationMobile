"""Private, offline assessment of one process. Emit only booleans and durations."""
import math
import re

SPAN = re.compile(rb'BT_V3_(open|compare|sync|d1reserves|d1plans)_(\d{1,15})_(\d{1,15})_(\d{1,13})_(\d{1,13})_(-?\d{1,7})(?:_(\d{1,7})_(\d{1,7}))?')
CLOCK = re.compile(rb'BT_TEST_CLOCK_(draw|decoded|elements|second|panel|summary)_(\d{13})')
ACTIONS = ('open', 'compare')


def overlap(a, b):
    # Both intervals must overlap at the actual outbound requests in the
    # relay and at fetch dispatch on the device. Never mix the two clocks.
    return max(0, min(a[1], b[1]) - max(a[0], b[0]))


def valid(span):
    t0, t1, s0, s1, projection = span
    return (t0 < t1 and 10**12 <= s0 < s1 and 0 <= projection <= s1-s0
            and s1-s0 <= t1-t0+5)


def inspect(raw, *, require_d1=False, require_load=False):
    require_d1 = require_d1 or require_load
    spans = {}
    phases = {}
    sync = []
    order = []
    invalid = False
    for line in raw.splitlines():
        line = line.strip()
        clock = CLOCK.fullmatch(line)
        if clock:
            order.append(clock[1].decode())
            continue
        if line == b'BT_QA_D1_LOAD':
            order.append('active')
            continue
        if not line.startswith(b'BT_V3_'):
            continue
        token = line[6:]
        if token in (b'start_open', b'start_compare', b'used_open', b'used_compare'):
            order.append(token.decode())
            continue
        match = SPAN.fullmatch(line)
        if not match:
            invalid = True
            continue
        mode = match[1].decode()
        span = tuple(map(int, match.groups()[1:6]))
        if match[7] is not None:
            auth, sign = int(match[7]), int(match[8])
            # All three server durations are sequential. No absolute
            # timestamps are compared across the device, server and relay.
            if mode not in ACTIONS or auth + sign + span[4] > span[3] - span[2] + 5:
                invalid = True
                continue
            phases[mode] = (auth, sign)
        if mode not in ACTIONS:
            if valid(span) and span[4] == 0:
                sync.append((mode,span))
            elif mode != 'sync':
                invalid = True
        else:
            if mode in spans:
                invalid = True
            order.append(mode)
            spans[mode] = span
    # The file fetch may begin in the picker before the reader is mounted.
    # Require exactly one transport and one prepared result for each action.
    track = [s for s in order if s in ACTIONS or s.startswith(('start_', 'used_'))]
    expected = [item for name in ACTIONS for item in ('start_'+name, name, 'used_'+name)]
    clean = not invalid and track == expected
    pressure = [s for s in order if s in ACTIONS or s.startswith('start_') or s == 'active']
    load_pair = pressure == [item for name in ACTIONS for item in ('start_'+name, 'active', name)]
    proof = {'unique_reads':clean, 'rendered':False,
             'd1_required':require_d1, 'load_required':require_load, 'active_load':load_pair}
    if clean:
        before = order[order.index('used_open')+1:order.index('start_compare')]
        after = order[order.index('used_compare')+1:]
        # React Native can decode a raster before the geometry is ready.
        # The validated UI must also have actually measured the panels.
        proof['rendered'] = (all(k in before for k in ('draw','decoded','elements'))
                             and all(k in after for k in ('second','summary'))
                             and after.count('panel') >= 2)
        clean = spans['open'][1] <= spans['compare'][0] and spans['open'][3] <= spans['compare'][2]
        proof['unique_reads'] = clean
    for name in ACTIONS:
        span = spans.get(name)
        source = span is not None and valid(span)
        matched = {'sync':[], 'd1reserves':[], 'd1plans':[]}
        if source:
            for mode,other in sync:
                device = overlap(span, other)
                server = overlap(span[2:], other[2:])
                if min(device,server) > 0:
                    matched[mode].append(min(device,server))
        d1 = matched['d1reserves'] + matched['d1plans']
        eligible = d1 if require_d1 else d1 + matched['sync']
        proof[name] = {
            'cf_binary':source,
            'cf_ms':span[4] if source else None,
            'sync_reads':len(eligible),
            'overlap_ms':max(eligible,default=0),
            'legacy_reads':len(matched['sync']),
            'd1_reserves':len(matched['d1reserves']),
            'd1_plans':len(matched['d1plans']),
            'd1_overlap_ms':max(d1,default=0),
        }
        if source and not invalid and name in phases:
            proof[name].update(auth_ms=phases[name][0], sign_ms=phases[name][1],
                               relay_ms=span[3]-span[2], fetch_ms=span[1]-span[0])
    return proof


def certify(row, proof, *, require_d1=False, require_load=False):
    # Raw UI observations deliberately leave cold/sync unverified. Only the
    # isolated build with verified cache bypasses may use the paired proof.
    def fast(key):
        value = row.get(key)
        return type(value) in (float,int) and math.isfinite(value) and 0 < value < 5000
    if require_load or proof.get('load_required'):
        if not proof.get('active_load'): return False
    if require_load or require_d1 or proof.get('d1_required'):
        if not all(proof.get(k,{}).get('d1_overlap_ms',0) > 0 for k in ACTIONS): return False
    return bool(row.get('direct') and row.get('returned') and row.get('ui_complete')
                and row.get('ui_valid') and row.get('timings_within_budget')
                and row.get('result') == 'common' and not row.get('error')
                and row.get('open_partial') is False and row.get('compare_partial') is False
                and row.get('capture_checks',0) > 0 and fast('both_nonblank_ms')
                and fast('open_total_ms') and fast('compare_ms')
                and proof.get('unique_reads') and proof.get('rendered')
                and all(proof[k]['cf_binary'] and proof[k]['overlap_ms'] > 0 for k in ACTIONS))


def full_coverage(order, passed):
    return len(order) == len(passed) == 35 and set(order) == set(passed) == set(range(1,36))
