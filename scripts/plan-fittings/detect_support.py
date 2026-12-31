"""Measure the partition and floor evidence near printed service fixtures.

All lengths are in PDF points. Neither names nor the raster wall estimates
are inputs. A strip is [direction, axis, from, to, thickness], with direction
0 for a horizontal edge and 1 for a vertical edge. Openings interrupt strips.
"""
from collections import defaultdict
from math import isfinite
import detect_nearby as symbols


def _evidence(paths):
    masks = []
    hatch = defaultdict(list)
    dark = [[], []]
    for path in paths:
        x, y, r, b = [round(v, 2) for v in path['rect']]
        if not all(map(isfinite, (x, y, r, b))):
            return
        if path['type'] == 'f':
            if (path.get('fill') and min(path['fill']) > .97 and
                    path.get('fill_opacity', 1) > .95 and
                    len(path['items']) == 1 and path['items'][0][0] == 're' and
                    2 <= min(b-y, r-x) <= 6 and 9 <= max(b-y, r-x) <= 480):
                masks.append((1, x, r, y, b) if b-y > r-x else (0, y, b, x, r))
            continue
        rgb, pen = path.get('color'), path.get('width')
        if (path['type'] != 's' or not rgb or not pen or max(rgb)-min(rgb) > .04
                or path.get('stroke_opacity', 1) < .9 or len(path['items']) > 48
                or (path.get('dashes') or '').strip().strip('[]0 .')):
            continue
        if (.3 < min(rgb) < .75 and .1 < pen < .4 and len(path['items']) == 1
                and path['items'][0][0] == 'l' and 1.8 < b-y < 6.2
                and abs(r-x-b+y) < .18):
            # The hatch must actually span both faces of its mask.
            hatch[1, x, round(r, 1)].append((y+b)/2)
            hatch[0, y, round(b, 1)].append((x+r)/2)
        if max(rgb) < .16 and .4 <= pen <= 1.7:
            for (u, v), (s, t) in symbols._pairs(path):
                if abs(t-v) < .03 and abs(s-u) >= 12:
                    dark[0].append((v, min(u, s), max(u, s), pen))
                if abs(s-u) < .03 and abs(t-v) >= 12:
                    dark[1].append((u, min(v, t), max(v, t), pen))
    if len(masks) > 1024 or sum(map(len, dark)) > 4800:
        return
    return masks, hatch, dark


def _hatched(masks, marks):
    # Split the band at every missing run of diagonal strokes. A second
    # white mask at the gap identifies the exact jamb, not a solid wall.
    for direction, low, high, start, end in masks:
        width = high-low
        axis = (high+low)/2
        strokes = sorted(set(k for k in marks[direction, low, round(high, 1)]
                             if start < k < end))
        groups = []
        for mark in strokes:
            if not groups or mark-groups[-1][-1] > width*1.35:
                groups.append([])
            groups[-1].append(mark)
        # A continuous mask through a perpendicular partition can lose a
        # few strokes at the intersection. Only join if that narrow gap
        # is occupied by a transverse mask of the same gauge with its
        # own adjacent hatch. Never join across an unmarked opening.
        runs = []
        for group in groups:
            if (runs and len(group) >= 6 and len(runs[-1]) >= 6 and
                    group[0]-runs[-1][-1] <= 3*width and any(
                        d != direction and abs(hi-lo-width) < .15 and
                        first < low < high < last and
                        runs[-1][-1] < lo < hi < group[0] and
                        sum(abs(n-axis) < 5*width for n in marks[d, lo, round(hi, 1)]) >= 5
                        for d, lo, hi, first, last in masks)):
                runs[-1].extend(group)
            else:
                runs.append(group)
        for group in runs:
            a, b = group[0], group[-1]
            if len(group) < 6 or b-a < 3*width or len(group)*width < b-a:
                continue
            left = start if a-start < width else a
            right = end if end-b < width else b
            for d, lo, hi, first, last in masks:
                if d == direction and abs(lo-low)+abs(hi-high) < .35:
                    if 0 < a-last < width:
                        left = last
                    if 0 < first-b < width:
                        right = first
            if right-left > 10:
                yield [direction, axis, left, right, width]


def _pairs(dark):
    # Two equal heavy outlines and two fainter, independently drawn inner
    # faces. Single leaders, dimensions, and swinging leaves do not qualify.
    budget = 2500000
    for direction, lines in enumerate(dark):
        heavy = sorted(q for q in lines if q[3] > .72)
        light = sorted(q for q in lines if q[3] <= .72)
        for i, (low, a, b, weight) in enumerate(heavy):
            for high, c, d, ink in heavy[i+1:]:
                width = high-low
                if width > 6:
                    break
                left, right = max(a, c), min(b, d)
                if width < 2 or abs(ink-weight) > .06 or right-left < 3*width:
                    continue
                budget -= len(light)
                if budget < 0:
                    return
                rims = defaultdict(set)
                for pos, u, v, pen in light:
                    inset = min(pos-low, high-pos)
                    if (.06*width <= inset <= .2*width and .42*ink < pen < .85*ink
                            and u <= left+1 and v >= right-1):
                        rims[round(inset, 2)].add(pos-low < high-pos)
                if any(len(sides) == 2 for sides in rims.values()):
                    yield [direction, (low+high)/2, left, right, width]


def _swings(dark):
    # Two thin, parallel, equal leaves, one at each jamb along a horizontal
    # threshold. Only the side of the door supported by ink is represented.
    leaves = defaultdict(list)
    for x, y, bottom, pen in dark[1]:
        if .4 <= pen < .58 and 15 <= bottom-y <= 48:
            leaves[round(y, 2), round(bottom, 2)].append(x)
    for (y, bottom), values in leaves.items():
        edges = sorted(set(values))
        for a, b, c, d in zip(edges, edges[1:], edges[2:], edges[3:]):
            if (.8 < b-a < 2 and abs(d-c-b+a) < .1 and
                    abs(c-b-2*(bottom-y)) < .2*(bottom-y)):
                yield [a, y, d, bottom]


def support(page):
    """Bounded, optional evidence packet for a single verified sheet."""
    if page.rotation:
        return {}
    paths = page.get_cdrawings()
    if len(paths) > 160000 or sum(len(s['items']) for s in paths) > 300000:
        return {}
    evidence = _evidence(paths)
    if not evidence:
        return {}
    masks, hatch, dark = evidence
    walls = sorted({tuple(round(v, 3) for v in strip)
                    for scan in (_hatched(masks, hatch), _pairs(dark)) for strip in scan})
    swings = [list(map(lambda v: round(v, 3), q)) for q in _swings(dark)]
    if not walls or len(walls) > 512 or len(swings) > 48:
        return {}
    return {'version': 1, 'walls': [list(q) for q in walls], 'swings': swings}
