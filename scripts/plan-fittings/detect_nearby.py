"""Recognize printed equipment symbols on zero-rotation architectural pages.

Coordinates are PDF points in PyMuPDF's top-left frame. The first edge of
a directed fixture faces the wall or work surface. Room attribution and
clipping to accepted floor geometry are left to the caller.
"""

from collections import defaultdict
from math import hypot, isfinite


def _ring(kind, left, top, right, bottom, turn=0):
    corners = [[left, top], [right, top], [right, bottom], [left, bottom]]
    shift = turn % 4
    return {"kind": kind, "ring": corners[shift:] + corners[:shift]}


def _frame(x, y, turn):
    """Project the upright symbol to its quarter-turn orientation."""
    c, s = [(1, 0), (0, 1), (-1, 0), (0, -1)][turn % 4]

    def local(point):
        u, v = point[0] - x, point[1] - y
        return (u * c + v * s, v * c - u * s)

    def global_point(point):
        u, v = point
        return [x + u * c - v * s, y + v * c + u * s]

    def quad(kind, left, top, right, bottom):
        obj = _ring(kind, left, top, right, bottom)
        obj["ring"] = [global_point(p) for p in obj["ring"]]
        return obj

    return local, quad


def _pairs(path):
    for item in path['items']:
        op = item[0]
        if op == 'l':
            yield item[1], item[2]
        elif op in ('re', 'qu'):
            if op == 'qu':
                a, b, d, c = item[1]
            else:
                x, y, r, btm = item[1]
                a, b, c, d = (x, y), (r, y), (r, btm), (x, btm)
            yield from ((a, b), (b, c), (c, d), (d, a))


def _box(points):
    xs, ys = zip(*points)
    return min(xs), min(ys), max(xs), max(ys)


def _paths(page):
    """Use vector strokes only. Exclude revision marks, text and faint underlays."""
    if page.rotation:
        return []
    raw = page.get_cdrawings()
    if len(raw) > 160000 or sum(len(s['items']) for s in raw) > 300000:
        return []
    result = []
    for path in raw:
        rgb = path.get('color')
        if not rgb or path['type'] != 's' or path.get('stroke_opacity', 1) < .8:
            continue
        if max(rgb) - min(rgb) > .04 or min(rgb) < .25 or max(rgb) > .85:
            continue
        if not all(map(isfinite, path['rect'])) or len(path['items']) > 128:
            continue
        segments = list(_pairs(path))
        if segments:
            result.append((path['rect'], segments))
    return result


class _Index:
    def __init__(self, paths):
        self.by_midpoint = defaultdict(list)
        self.horizontal = defaultdict(list)
        self.vertical = defaultdict(list)
        self.crosses = defaultdict(set)
        self.paths = paths
        for rect, lines in paths:
            x, y, r, b = rect
            self.by_midpoint[int((x+r)//40), int((y+b)//40)].append((rect, lines))
            for (u, v), (s, t) in lines:
                if abs(t-v) < .03:
                    self.horizontal[round(v, 2)].append((min(u, s), max(u, s)))
                elif abs(s-u) < .03:
                    self.vertical[round(u, 2)].append((min(v, t), max(v, t)))
                elif min(abs(t-v),abs(s-u)) > 6:
                    bounds = tuple(round(n, 2) for n in (min(u,s),min(v,t),max(u,s),max(v,t)))
                    self.crosses[bounds].add((u-s)*(v-t) > 0)

    def near(self, cx, cy, radius):
        for i in range(int((cx-radius)//20), int((cx+radius)//20)+1):
            for j in range(int((cy-radius)//20), int((cy+radius)//20)+1):
                for rect, lines in self.by_midpoint.get((i, j), ()):
                    x,y,r,b = rect
                    if abs((x+r)/2-cx) < radius and abs((y+b)/2-cy) < radius:
                        yield rect, lines

    def sides(self, box):
        x,y,r,b = box
        def spans(table, pos, a, end):
            return any(lo <= a+.1 and hi >= end-.1
                       for lo,hi in table.get(round(pos,2), ()))
        return sum([spans(self.horizontal,v,x,r) for v in (y,b)] +
                   [spans(self.vertical,u,y,b) for u in (x,r)])


def _racks(idx):
    # A row often shares its closing edge with the adjacent unit. Still
    # require the complete crossed diagonals and three independent sides.
    for rect, directions in idx.crosses.items():
        x,y,r,b = rect
        small, large = sorted((r-x, b-y))
        if (len(directions)==2 and 7 < small < 28 and 1.15 < large/small < 4.5
                and idx.sides(rect) >= 3):
            yield _ring('rack', *rect)


def _drains(idx):
    # A complete grille is a perforated central disc inside a square frame,
    # with four short diagonal slopes, unlike a generic crossed rectangle.
    for rect, paths in idx.paths:
        x,y,r,b = rect
        d = r-x
        if not (6 < d < 18 and abs(b-y-d)<d*.04 and idx.sides(rect)==4):
            continue
        corners = set()
        slats = set()
        disc = False
        for (u,v,s,t), segments in idx.near((x+r)/2, (y+b)/2, d*.52):
            if len(segments)>12 and .35*d<s-u<.5*d and .35*d<t-v<.5*d:
                if abs(u+s-x-r)+abs(v+t-y-b)<d*.1:
                    disc = True
            if (max(s-u,t-v) < d*.37 and min(s-u,t-v)<d*.05
                    and max(s-u,t-v)>d*.22 and len(segments)==4
                    and abs(u+s-x-r)+abs(v+t-y-b)<d*.42):
                slats.add((round(u,2),round(v,2)))
            for a,k in segments:
                for p,q in ((a,k),(k,a)):
                    if (min(abs(p[0]-x),abs(p[0]-r)) < .1 and min(abs(p[1]-y),abs(p[1]-b))<.1
                          and .27*d<abs(q[0]-p[0])<.41*d and .27*d<abs(q[1]-p[1])<.41*d):
                        corners.add((p[0]>(x+r)/2, p[1]>(y+b)/2))
        if len(corners)==4 and disc and len(slats)>=4:
            yield _ring('drain', *rect)


def _wash(idx):
    for rect, _ in idx.paths:
        x,y,r,b = rect
        w,h = r-x,b-y
        if not (11<h<30 and 1.25<w/h<2.8 and idx.sides(rect)==4):
            continue
        cx,cy = (x+r)/2, (y+b)/2
        corners = set()
        strainer = False
        for (u,v,s,t), segments in idx.near(cx,cy,w*.54):
            if (len(segments)>=6 and .09*h<s-u<.28*h and abs(s-u-t+v)<.28
                    and abs(u+s-2*cx)+abs(v+t-2*cy)<.12*h):
                strainer = True
            for a,k in segments:
                for p,q in ((a,k),(k,a)):
                    if (min(abs(p[0]-x),abs(p[0]-r))<.1 and min(abs(p[1]-y),abs(p[1]-b))<.1
                          and .025<hypot(q[0]-cx,q[1]-cy)/w<.12):
                        corners.add((p[0]>cx, p[1]>cy))
        if not strainer or len(corners)!=4:
            continue
        yield _ring('sink', *rect)
        # Match the actual upper and lower long counter strokes crossing
        # the bowl. Separate the wings from the bowl, leaving it visible.
        edges = [(i,l,end) for i in idx.horizontal if y-h*.25<i<b+h*.25
                 for l,end in idx.horizontal[i] if l<x-3 and end>r+3]
        pairs = [(a,d) for a in edges for d in edges if a[0]<y< b <d[0] and
                 abs(a[1]-d[1])+abs(a[2]-d[2])<h*.18]
        if len(pairs)==1:
            (v,l,end),(t,l2,end2)=pairs[0]
            yield _ring('worktop',max(l,l2),v,x,t)
            yield _ring('worktop',r,v,min(end,end2),t)


def _screens(idx, origin, turn, length, depth):
    """Match the two edges of a screen, the shorter keyboard and a seat."""
    local, quad = _frame(*origin, turn)
    mid = quad('worktop', 0, 0, length, depth*2)['ring']
    cx,cy = [(a+b)/2 for a,b in zip(mid[0],mid[2])]
    strokes = set()
    curves = []
    details=[]
    pedestals=[]
    for _, segments in idx.near(cx,cy,max(length/2+depth,depth*2)):
        lines = [(local(a),local(b)) for a,b in segments]
        for (x,y),(r,b) in lines:
            if abs(y-b)<.04 and 0<y<depth and .145*depth<abs(x-r)<.26*depth:
                pedestals.append(((x+r)/2,y))
            if abs(y-b)<.04 and min(x,r)>0 and max(x,r)<length and .56*depth<abs(x-r)<depth:
                if 0<y<depth:
                    strokes.add((round((x+r)/2,2),round(y,2),round(abs(x-r),2)))
        l,t,r,b = _box(p for segment in lines for p in segment)
        if l>0 and r<length and depth-.02<t<b<depth*2.35 and max(r-l,b-t)<depth:
            details.append((l,t,r,b))
        if len(lines)>3:
            if (l>0 and r<length and depth<t<b<depth*2.35 and .48*depth<r-l<.85*depth
                    and .02*depth < b-t < depth*.12):
                curves.append(((l+r)/2,t,b,r-l,len(lines)))
    recent = []
    for center, top, size in sorted(strokes):
        if (top>.44*depth or size<.7*depth or
                any(abs(center-k)<.3*depth for k in recent)):
            continue
        def aligns(scale_min, scale_max, offset_min, offset_max):
            return any(abs(x-center)<size*.04 and size*scale_min<w<size*scale_max and
                       size*offset_min<y-top<size*offset_max for x,y,w in strokes)
        if not (aligns(.98,1.02,.056,.095) and aligns(.68,.85,.23,.31)
                and aligns(.68,.85,.41,.5)):
            continue
        # The chair is measured separately. An empty gap in front of a
        # computer is insufficient evidence, even on a continuous bench.
        fronts = [(x,y) for x,y,b,d,n in curves if n>=10 and y<depth*1.35 and
                  abs(x-center)<size*.42 and .65*size<d<.8*size]
        if len(fronts)!=1:
            continue
        x,y = fronts[0]
        backs = [bottom for c,t,bottom,d,n in curves if abs(c-x)<.06*size and
                 .68*size<d<size and .55*size<t-y<size and n<=8]
        if len(backs)<2:
            continue
        stand=[t for u,t in pedestals if abs(u-center)<.04*size and -.22*size<t-top<.17*size]
        if not stand or min(stand)>top-.12*size or max(stand)<top+.08*size:
            continue
        bottom=max(backs)
        outline=[(l,t,r,b) for l,t,r,b in details if
                 max(abs(l-x),abs(r-x))<.64*size and b<=bottom+.1]
        left=min(p[0] for p in outline)
        right=max(p[2] for p in outline)
        if not (.48*size<x-left and .48*size<right-x):
            continue
        recent.append(center)
        yield quad('monitor',center-size/2,min(stand),center+size/2,max(stand))
        yield quad('chair',left,y,right,bottom)


def _corner_worktops(idx):
    # Recover the two arms from a closed re-entrant polyline. Shared or
    # retraced segments are deduplicated before checking the six edges.
    for rect, segments in idx.paths:
        if not 6<=len(segments)<=12:
            continue
        x,y,r,b=rect
        if not (36<min(r-x,b-y) and max(r-x,b-y)<300):
            continue
        for turn,origin in enumerate(((x,y),(r,y),(r,b),(x,b))):
            local,quad=_frame(*origin,turn)
            points=[tuple(round(v,2) for v in local(p)) for line in segments for p in line]
            xs,ys=map(lambda seq:sorted(set(seq)),zip(*points))
            if len(xs)!=3 or len(ys)!=3:
                continue
            _,dx,width=xs
            _,dy,height=ys
            if (not 10<dx<42 or abs(dx-dy)>.08*dx or width<dx*2.2 or height<dy*2.2):
                continue
            shape=[(0,0),(width,0),(width,dy),(dx,dy),(dx,height),(0,height)]
            if {frozenset(points[j:j+2]) for j in range(0,len(points),2)} != {
                    frozenset((a,k)) for a,k in zip(shape,shape[1:]+shape[:1])}:
                continue
            top=list(_screens(idx,origin,turn,width,dy))
            base=quad('worktop',0,dy,dx,height)['ring'][3]
            side=list(_screens(idx,base,turn-1,height-dy,dx))
            if top and side:
                yield quad('worktop',0,0,width,dy)
                yield quad('worktop',0,dy,dx,height)
                yield from top
                yield from side
            break


def _oval_basins(idx):
    # Four curved shoulders, outlet and twin tap stems all inside the rim.
    for rect, segments in idx.paths:
        x,y,r,b=rect
        if not (6<=len(segments)<=12 and 1.3<r-x<4.2 and abs(r-x-b+y)<.24):
            continue
        cx,cy=(x+r)/2,(y+b)/2
        scale=r-x
        shoulders=set()
        stems=[]
        for (u,v,s,t),parts in idx.near(cx,cy,scale*2.35):
            if (len(parts)==3 and 1.25*scale<s-u<1.92*scale and
                    1.25*scale<t-v<1.92*scale and min(abs(v-cy),abs(t-cy))<.2 and
                    1.95*scale<max(abs(u-cx),abs(s-cx))<2.6*scale):
                shoulders.add(((u+s)/2>cx,(v+t)/2>cy))
            if (abs(s-u)<.05 and abs(u-cx)<scale*.24 and .84*scale<t-v<1.3*scale
                    and abs(t-y)<.2*scale):
                stems.append(u)
        if len(shoulders)!=4 or not stems or max(stems)-min(stems)<.1*scale:
            continue
        for top, runs in idx.horizontal.items():
            if not 1.8*scale < cy-top < 2.6*scale:
                continue
            for l,end in runs:
                if abs(l+end-2*cx)>.12*scale or not 5.5*scale < end-l < 7*scale:
                    continue
                choices=[s for a,s in idx.vertical.get(round(l,2),()) if a<=top and
                         1.8*scale<s-cy<2.6*scale and idx.sides((l,top,end,s))==4]
                if choices:
                    yield _ring('sink',l,top,end,choices[0])


def _isolated_desks(idx):
    # A standalone workstation has one closed top, a keyboard rectangle
    # inside it, a deep monitor casing and a tilted chair outside its front.
    for rect,segments in idx.paths:
        x,y,r,b=rect
        if len(segments)!=4 or idx.sides(rect)!=4:
            continue
        depth,width=sorted((r-x,b-y))
        if not (9<depth<32 and 1.7*depth<width<2.35*depth):
            continue
        for turn,origin in enumerate(((x,y),(r,y),(r,b),(x,b))):
            if ((turn%2==0) != (r-x>b-y)):
                continue
            local,quad=_frame(*origin,turn)
            keyboards=[]
            screens=[]
            chair=[]
            for _,parts in idx.near((x+r)/2,(y+b)/2,depth*2):
                paths=[(local(a),local(k)) for a,k in parts]
                l,t,u,v=_box(p for path in paths for p in path)
                if (len(parts)==4 and .18*width<u-l<.28*width and .1*depth<v-t<.18*depth
                        and .7*depth<t<v<depth and .24*width<l<u<.74*width):
                    keyboards.append((l+u)/2)
                if len(parts)==3 and .31*width<u-l<.4*width and 0<v-t<depth*.06 and 0<t<v<depth*.63:
                    screens.append(((l+u)/2,t))
                if (0<l<u<width and depth*1.35<t<v<depth*2.1 and len(parts)==1 and
                        depth*.49<u-l<depth*.64 and depth*.19<v-t<depth*.31):
                    chair.append((l,t,u,v))
            if len(keyboards)!=1 or len(chair)<2:
                continue
            offsets=[t for center,t in screens if abs(center-keyboards[0])<depth*.12]
            if not offsets or max(offsets)-min(offsets)<depth*.29:
                continue
            rear=max(s[3] for s in chair)
            if not any(.06*depth<rear-s[3]<.16*depth for s in chair):
                continue
            yield quad('desk',0,0,width,rear)
            break


def detect(page):
    """Emit measured candidates. Apply room and clearance checks before use."""
    idx = _Index(_paths(page))
    seen=set()
    out=[]
    for scan in (_racks, _drains, _wash, _oval_basins, _corner_worktops, _isolated_desks):
        for obj in scan(idx):
            key = (obj['kind'], *(round(v,1) for v in _box(obj['ring'])))
            if key not in seen:
                seen.add(key)
                out.append(obj)
    return out
