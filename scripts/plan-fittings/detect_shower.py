"""Conservative shower fitting envelopes for 1:100 architecture PDFs.

The ring locates the equipment, not a room, tray, drain or glass enclosure.
Its centre is the circular symbol. AB is the side carrying the wall controls.
"""
from itertools import combinations
from math import dist, isfinite
from typing import NamedTuple


class Stroke(NamedTuple):
    count: int
    center: tuple
    w: float
    h: float
    points: list


def _stroke(n, pts):
    xx,yy = zip(*pts)
    l,r,t,b = min(xx),max(xx),min(yy),max(yy)
    return Stroke(n,((l+r)/2,(t+b)/2),r-l,b-t,pts)


def _paths(page):
    for path in page.get_cdrawings():
        ink,items = path.get('color'),path['items']
        if (path['type']!='s' or not ink or max(ink)>.05 or
                not .20<(path.get('width') or 0)<.28 or not items):
            continue
        n = len(items)
        if n==1 and items[0][0]=='qu':
            pts = list(items[0][1])
        elif n in (4,5,7) or 34<=n<=40:
            if not all(s[0]=='l' for s in items):
                continue
            pts = [items[0][1]]+[s[2] for s in items]
            if any(dist(p,s[1])>.05 for p,s in zip(pts,items)):
                continue
            # A valve circle can be preceded by the short handle stem.
            if n>30 and dist(pts[0],pts[1])>2:
                pts = pts[1:]
        else:
            continue
        if all(isfinite(x) and isfinite(y) for x,y in pts):
            yield _stroke(n,pts)


def _marks(paths):
    # A small central semicircle and two opposite arcs on the same axis.
    tips = [p for p in paths if p.count==5 and 2.7<max(p.w,p.h)<3.3 and
            1.3<min(p.w,p.h)<1.9]
    arcs = [p for p in paths if p.count in (4,5) and
            4.4<min(p.w,p.h)<5.2 and 6.3<max(p.w,p.h)<7.1]
    for a,b in combinations(arcs,2):
        if not (7.9<dist(a.center,b.center)<8.7 and abs(a.w-b.w)<.25):
            continue
        points = a.points+b.points
        c = _stroke(0,points).center
        if not all(5.5<dist(p,c)<6.1 for p in points):
            continue
        if sum(dist(t.center,c)<1 and all(1.15<dist(p,c)<1.8 for p in t.points)
               for t in tips)==1:
            yield c


def _controls(paths,c):
    anchors = [p for p in paths if p.count==1 and
               3.1<max(p.w,p.h)<3.7 and .15<min(p.w,p.h)<.5]
    for a,b in combinations(anchors,2):
        if abs(a.w-b.w)>.2 or not 11.1<dist(a.center,b.center)<11.9:
            continue
        # The two mounting plates determine the wall tangent. Its normal
        # points to the circular mark, independently of page orientation.
        x,y = c
        horizontal = a.w>a.h
        nx,ny = ((0,1 if y>a.center[1] else -1) if horizontal else
                 (1 if x>a.center[0] else -1,0))
        def local(point):
            dx,dy = point[0]-x,point[1]-y
            return dx*ny-dy*nx,-dx*nx-dy*ny

        u,d = local(a.center)
        v,e = local(b.center)
        if abs(d-e)>.15 or not 24<d<40 or u*v>=0 or max(abs(u),abs(v))>10.5:
            continue
        mount = [local(z) for z in a.points+b.points]
        # Leave one half-plate at each end for the mounting hardware.
        half = max(abs(t) for t,h in mount)+max(a.w,a.h,b.w,b.h)/2
        reach = min(h for t,h in mount)-.24
        # Require both parallel hose outlines and a round valve end.
        hose,knob = [],[]
        for p in paths:
            t,h = local(p.center)
            length,depth = (p.w,p.h) if horizontal else (p.h,p.w)
            if (p.count in (5,7) and 9.5<length<10.7 and 1.8<depth<2.8 and
                    abs(t-(u+v)/2)<1.6 and 2<d-h<4.4):
                hose.append(p.count)
            if (p.count>30 and 1.3<length<1.75 and 1.3<depth<1.75 and
                    min(abs(t-u),abs(t-v))<3 and 6.4<d-h<7.7 and
                    dist(p.points[0],p.points[-1])<.2):
                knob.append(t)
        if sorted(hose)!=[5,7] or len(knob)!=1:
            continue
        # Bound only the equipment about its observed centre. Never add
        # a threshold or extrude a swing arc, slider or room boundary.
        ring = [[round(x+ny*t-nx*h,4),round(y-nx*t-ny*h,4)]
                for t,h in ((-half,reach),(half,reach),(half,-reach),(-half,-reach))]
        yield dict(kind='shower',ring=ring)


def detect(page):
    """Return one clockwise equipment ring per independently supported mark."""
    labels = [((a+c)/2,(b+d)/2) for a,b,c,d,word,*_ in page.get_text('words')
              if word.upper().strip('.,:') in ('DUCHA','SHOWER','DOUCHE')]
    if not labels or len(labels)>400:
        return []
    paths = list(_paths(page))
    result = []
    for label in labels:
        nearby = [p for p in paths if dist(p.center,label)<94]
        if len(nearby)>4000:
            continue
        marks = [c for c in _marks(nearby) if dist(c,label)<54]
        if len(marks)!=1:
            continue
        c = marks[0]
        if sum(dist(c,l)<54 for l in labels)!=1:
            continue
        controls = list(_controls([p for p in nearby if dist(p.center,c)<44],c))
        if len(controls)==1:
            result.extend(controls)
    return result
