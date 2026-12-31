"""Printed sanitary reference frames and paired shower jambs in PDF points.

No text, reference number, or project metadata is retained. The consumer must
also check the approved room geometry, existing structure and clearances.
"""
import re
from math import hypot

_SHOWERS = {'DUCHA', 'SHOWER', 'DOUCHE'}
_LABELS = _SHOWERS | {'INODORO', 'TOILET', 'WC'}


def _dark(path, weight):
    return (path['type'] == 's' and path.get('color') and max(path['color']) < .14
            and (path.get('width') or 0) >= weight and path.get('stroke_opacity', 1) > .9)


def _rect(path):
    return tuple(round(n, 2) for n in path['rect'])


def _quad(path, rect):
    x, y, r, b = rect
    items = path['items']
    return (len(items) == 1 and items[0][0] == 'qu' and _rect(path) == rect and
            {(round(u, 2), round(v, 2)) for u, v in items[0][1]} ==
            {(x, y), (x, b), (r, y), (r, b)})


def _overprint(paths, rect):
    # The frame must be isolated. Reject a continuing wall under a tag,
    # including paired rectangles and quads split into separate paths.
    x, y, r, b = rect
    for path in paths:
        u, v, s, t = path['rect']
        if (s < x or u > r or t < y-1.6 or v > b+1.6 or s-u < (b-y)/2 or
                not _dark(path, .6) or _quad(path, rect)):
            continue
        for item in path['items']:
            if item[0] == 'l':
                (l, top), (right, end) = item[1:3]
                if abs(top-end) > .05:
                    continue
                left, right = sorted((l, right))
            elif item[0] in ('qu', 're'):
                left, top, right, end = u, v, s, t
            else:
                continue
            if (min(abs(z-height) for z in (y, b) for height in (top, end)) < 1.6
                    and min(right, r)-max(left, x) > (b-y)/2):
                return True
    return False


def _frames(paths, words):
    # Require stroke / opaque mask / identical stroke, then a short centered
    # room code and a centered sanitary label directly above the mask.
    budget = 12000000
    for i, mask in enumerate(paths[1:-1], 1):
        if (mask['type'] != 'f' or not mask.get('fill') or min(mask['fill']) < .98
                or mask.get('fill_opacity', 1) < .98 or len(mask['items']) != 1
                or mask['items'][0][0] != 're'):
            continue
        rect = _rect(mask)
        x, y, r, b = rect
        h = b-y
        if not (5 < h < 20 and 3.5*h < r-x < 4.5*h):
            continue
        if not all(_dark(p, .68) and _quad(p, rect) for p in (paths[i-1], paths[i+1])):
            continue
        budget -= len(words)*2
        if budget < 0:
            return
        codes = [w for w in words if x < w[0] < w[2] < r and y < w[1] < w[3] < b]
        if len(codes) != 1 or not re.fullmatch(r'[A-Z]*[0-9]{2,5}[A-Z]?', codes[0][4], re.I):
            continue
        if abs(codes[0][0]+codes[0][2]-x-r) > .15*h:
            continue
        names = [w[4].upper() for w in words if y-h < w[1] < w[3] < y+.1*h
                 and abs(w[3]-y) < .28*h and abs(w[0]+w[2]-x-r) < .3*h]
        if len(names) != 1 or names[0] not in _LABELS:
            continue
        budget -= len(paths)
        if budget < 0:
            return
        if not _overprint(paths, rect):
            yield rect, names[0] in _SHOWERS


def _swings(paths):
    # A thin rectangular leaf with a quarter arc, a matching front stroke,
    # dark caps at both jambs and two black lines along the lower return.
    lines, leaves, arcs = [], [], []
    for path in paths:
        if not _dark(path, .24):
            continue
        x, y, r, b = _rect(path)
        items = path['items']
        if .25 < r-x < 1.2 and 20 < b-y < 62 and _quad(path, (x, y, r, b)):
            leaves.append((x, y, r, b))
        if (7 <= len(items) <= 20 and 20 < b-y < 62 and .9 < (r-x)/(b-y) < 1.1 and
                all(k[0] == 'l' and k[1][0] > k[2][0] and k[1][1] < k[2][1] for k in items)
                and all(hypot(a[2][0]-z[1][0], a[2][1]-z[1][1]) < .02
                        for a, z in zip(items, items[1:]))):
            pts = [k[1] for k in items]+[items[-1][2]]
            radii = [hypot(u-x, v-y) for u, v in pts]
            if max(radii)-min(radii) < .055*(b-y):
                arcs.append((x, y, r, b))
        if len(items) <= 6 and max(b-y, r-x) > 4:
            if (len(items) > 1 and r-x < .02 and all(k[0] == 'l' for k in items)
                    and all(abs(a[2][1]-z[1][1]) < .02 for a, z in zip(items, items[1:]))):
                lines.append((x, y, r, b, path['width']))
                continue
            for k in items:
                if k[0] == 'l':
                    (u, v), (s, t) = k[1:3]
                    lines.append((min(u, s), min(v, t), max(u, s), max(v, t), path['width']))
    if len(leaves) > 256 or len(arcs) > 256 or len(lines) > 18000:
        return
    for x, y, r, b in leaves:
        radius = b-y
        matches = [s for u, v, s, t in arcs if abs(u-r)+abs(v-y)+abs(t-b) < .1]
        if len(matches) != 1:
            continue
        local = [l for l in lines if x-radius*.5 < l[0] < x+2 and y-2 < l[1] < b+2]
        if not any(abs(e-y)+abs(f-y)+abs(l-r)+abs(a-matches[0]) < 1
                   for l, e, a, f, _ in local):
            continue
        caps = [(l, e, a) for l, e, a, f, w in local if w > .72 and abs(e-f) < .05
                and l < x < r < a and .12*radius < a-l < .4*radius]
        if len(caps) != 2:
            continue
        (left, top, right), (lo, end, hi) = sorted(caps, key=lambda cap: cap[1])
        if (not 0 < y-top < 1.5 or not 0 < end-b < 1.5 or
                abs(lo-left)+abs(hi-right) > .1):
            continue
        if any(w > .72 and abs(l-a) < .05 and left <= l <= right and
               min(f, b)-max(e, y) > radius*.5 for l, e, a, f, w in lines):
            continue
        returns = [(l, f) for l, e, a, f, w in local if w > .72 and abs(l-a) < .05
                   and abs(e-end) < .05 and .35*radius < f-end < radius]
        for l, f in returns:
            if abs(l-left) < .05 and any(.4 < z-l < 1.5 and abs(last-f) < .1 for z, last in returns):
                yield tuple(round(n, 2) for n in (left, right, top, end, f))


def _read(page):
    if page.rotation:
        return [], []
    words = page.get_text('words')
    if len(words) > 8000 or not any(w[4].upper() in _LABELS for w in words):
        return [], []
    paths = page.get_cdrawings()
    if len(paths) > 120000 or sum(len(s['items']) for s in paths) > 280000:
        return [], []
    frames = list(_frames(paths, words))
    if len(frames) > 48:
        return [], []
    return paths, frames


def _ring(x, y, r, b):
    return [[x, y], [r, y], [r, b], [x, b]]


def detect(page):
    """Return only the full reference frames, not inferred wall lines."""
    _, frames = _read(page)
    return [{'kind': 'wetFrame', 'ring': _ring(*rect)} for rect, _ in frames]


def openings(page):
    """Return verified left-hand shower jambs with the lower wall endpoint."""
    paths, frames = _read(page)
    showers = [rect for rect, shower in frames if shower]
    if not showers:
        return []
    out = []
    for left, right, top, end, foot in _swings(paths):
        if sum(.6*(end-top) < x-left < 2*(end-top) and abs(y-top) < (b-y)*.5
               for x, y, _, b in showers) != 1:
            continue
        out.append({'kind': 'wetOpening', 'ring': _ring(left, top, right, end),
                    'returnTo': [left, foot]})
    return out if len(out) <= 48 else []


def niches(page):
    """Two parallel returns and a hatched reveal above a tagged shower."""
    paths, frames = _read(page)
    found = []
    for (x, y, r, b), shower in frames:
        if not shower:
            continue
        h = b-y
        lines = set()
        for p in paths:
            u, v, s, t = p['rect']
            if (s < x-2*h or u > r+2*h or t < y-3*h or v > y or
                    not (_dark(p,.72) or (p['type']=='s' and p.get('color') and
                    .77<min(p['color'])<=max(p['color'])<.88 and .4<=p.get('width',0)<.65))):
                continue
            for item in p['items']:
                if item[0] != 'l':
                    continue
                (i, j), (k, m) = item[1:3]
                if max(j, m) > y or min(j, m) < y-3*h:
                    continue
                lines.add(tuple(round(n, 2) for n in
                                (min(i,k), min(j,m), max(i,k), max(j,m), p['width'])))
        if len(lines)>480:
            continue
        tops = [(l,t,a) for l,t,a,f,w in lines if w>.72 and f==t and 3*h<a-l<4*h
                and 1.4*h<y-t<1.8*h and abs(l-x)<h and abs(a-r)<h]
        for l, t, a in tops:
            inner = [(i,j,k) for i,j,k,m,w in lines if w>.72 and m==j and
                     .09*h<i-l<.2*h and .09*h<a-k<.2*h and .115*h<j-t<.2*h]
            if len(inner)!=1:
                continue
            i,j,k = inner[0]
            if not all(any(w>.72 and u==s and abs(u-pos)<.12 and
                           abs(v-j)<.18 and .8*h<end-j<1.2*h
                           for u,v,s,end,w in lines) for pos in (i,k)):
                continue
            hashes = {u for u,v,s,end,w in lines if .4<=w<.65 and i-.1<=u<s<=k+.1
                      and abs(v-j)<.1 and .85*h<end-v<1.12*h and abs(s-u-end+v)<.2}
            if len(hashes)>=4:
                found.append([l, t, a, round(y,2)])
    return found if len(found)<=32 else []
