"""Recognize dining sets from vector strokes on 1:100 architectural sheets."""
from math import dist, hypot, isfinite


def _item(kind, ring):
    return dict(kind=kind, ring=[[round(x, 4), round(y, 4)] for x, y in ring])


def _extract(page):
    # Use the thin furniture pen only. A path's painting order is irrelevant.
    outlines, curves, marks = [], [], []
    rounded, rails = [], []
    for path in page.get_cdrawings():
        ink, items = path.get('color'), path['items']
        n = len(items)
        if path['type']!='s' or not ink or max(ink)-min(ink)>.03:
            continue
        width = path.get('width') or 0
        if .81<min(ink) and max(ink)<.85 and .20<width<.28 and 1<=n<=32:
            if all(s[0]=='l' and dist(s[1],s[2])<2.6 for s in items):
                rails.append([items[0][1]]+[s[2] for s in items])
            continue
        if min(ink)<.64 or max(ink)>.70:
            continue
        if .44<width<.52 and 28<=n<=64:
            # Some exporters retrace part of the same top after closing it.
            if all(s[0]=='l' for s in items[:28]):
                top = _rounded_top(items[:28])
                if top:
                    rounded.append(top)
            continue
        if not .20<width<.28 or n not in (2,3,4,5,6,7,8,31,33):
            continue
        if n==2 and items[0][0]=='qu' and items[0]==items[1]:
            a,b,c,d = items[0][1]
            lengths = [dist(p,q) for p,q in ((a,b),(b,d),(d,c),(c,a))]
            if (32<min(lengths) and max(lengths)<36 and max(lengths)-min(lengths)<.35
                    and abs(dist(a,d)-dist(b,c))<.35):
                ring = [a,b,d,c]
                if (b[0]-a[0])*(c[1]-a[1]) < (b[1]-a[1])*(c[0]-a[0]):
                    ring = [a,c,d,b]
                outlines.append(('diningSquare',ring))
            continue
        if not all(s[0]=='l' for s in items):
            continue
        pts = [items[0][1]]+[s[2] for s in items]
        if (not all(isfinite(x) and isfinite(y) for x,y in pts) or
                any(dist(p,s[1])>.05 for p,s in zip(pts,items))):
            continue
        if n in (31,33) and dist(pts[0],pts[-1])<.15:
            x,y = (sum(axis)/n for axis in zip(*pts[:-1]))
            radii = [hypot(a-x,b-y) for a,b in pts[:-1]]
            r = sum(radii)/n
            if (21<r<28 and max(radii)-min(radii)<.45 and
                    all(5.9*r/n<dist(a,b)<6.65*r/n for a,b in zip(pts,pts[1:]))):
                outlines.append(('diningRound',[(x-r,y-r),(x+r,y-r),(x+r,y+r),(x-r,y+r)]))
        elif n==8 and 5.3<dist(pts[0],pts[-1])<6.5 and all(
                1.4<dist(a,b)<2.05 for a,b in zip(pts,pts[1:])):
            marks.append(pts)
        elif n<=7 and dist(pts[0],pts[1])<24:
            curves.append(pts)
    return outlines,marks,curves,rounded,rails


def _rounded_top(lines):
    """Four equal straight sides connected by four small rounded corners."""
    if any(dist(p[2],q[1])>.05 for p,q in zip(lines,lines[1:]+lines[:1])):
        return
    spans = [i for i,(_,a,b) in enumerate(lines) if dist(a,b)>1]
    if len(spans)!=4 or any(i-j!=7 for i,j in zip(spans[1:],spans)):
        return
    lengths = [dist(*lines[i][1:]) for i in spans]
    if max(lengths)-min(lengths)>.35 or min(lengths)<21 or max(lengths)>24:
        return
    mids = [tuple((a+b)/2 for a,b in zip(*lines[i][1:])) for i in spans]
    center = tuple(sum(axis)/4 for axis in zip(*mids))
    radius = sum(dist(p,center) for p in mids)/4
    if not (11<radius<13.2 and all(abs(dist(p,center)-radius)<.2 for p in mids)):
        return
    for i,m,n in zip(spans,mids,mids[1:]+mids[:1]):
        a,b = lines[i][1:]
        if abs(dist(a,center)-dist(b,center))>.25:
            return
        # Verify the line of each adjacent edge, not just its length.
        if abs(dist(m,n)-radius*2**.5)>.25:
            return
    return center,radius,mids


def _canteen_seat(center,edge,rails):
    # Work in the frame normal to a single table edge. Look independently
    # for the two seat sides, the inside crossbar and the bowed backrest.
    r = dist(center,edge)
    dx,dy = (edge[0]-center[0])/r,(edge[1]-center[1])/r
    def local(p):
        x,y = p[0]-edge[0],p[1]-edge[1]
        return x*dy-y*dx,x*dx+y*dy
    pts = [local(p) for line in rails if dist(line[0],edge)<16 for p in line]
    pts = [(x,y) for x,y in pts if abs(x)<7.2 and -.5<y<15]
    sides = []
    for sign in (-1,1):
        flank = [(x*sign,y) for x,y in pts if 5.3<x*sign<7.2]
        if not all(any(abs(y-level)<1 for x,y in flank) for level in (0,3,6,11.8)):
            return
        sides.append(max(x for x,y in flank))
    spine = [y for x,y in pts if abs(x)<2 and y>11]
    ends = [y for x,y in pts if 4.6<abs(x)<5.4 and y>11]
    if not spine or not ends or not .3<max(spine)-min(ends)<2:
        return
    if not all(any(abs(x-level)<1.1 and 9.2<y<10.7 for x,y in pts)
               for level in (-2.5,0,2.5)):
        return
    depth = max(spine)
    a,b = -sides[0],sides[1]
    return _item('diningChair',[(edge[0]+x*dy+y*dx,edge[1]-x*dx+y*dy)
                 for x,y in ((a,0),(b,0),(b,depth),(a,depth))])


def _canteen(rounded,rails):
    if len(rounded)>400 or len(rails)>50000:
        return
    stations = []
    for center,radius,mids in rounded:
        local = [p for p in rails if dist(p[0],center)<30]
        seats = [_canteen_seat(center,m,local) for m in mids]
        stations.append((center,radius,mids,[s for s in seats if s]))
    # Joined tops share an edge. Require independent seating evidence on
    # both halves and reject a non-unique match at either end of the join.
    joins = [[j for j,(b,s,n,_) in enumerate(stations) if i!=j and
              abs(r-s)<.2 and abs(dist(a,b)-r-s)<.4 and
              any(dist(p,q)<.4 for p in m for q in n)]
             for i,(a,r,m,_) in enumerate(stations)]
    for i,(a,r,m,seats) in enumerate(stations):
        if not seats:
            continue
        if joins[i]:
            j = joins[i][0]
            if j<i or len(joins[i])!=1 or joins[j]!=[i]:
                continue
            b,s,_,other = stations[j]
            if not other:
                continue
            seats = seats+other
            kind = 'diningRect'
            x,y = (a[0]+b[0])/2,(a[1]+b[1])/2
            length = (dist(a,b)+r+s)/2
        else:
            kind = 'diningSquare'
            x,y = a
            b,length = m[0],r
        dx,dy = (b[0]-a[0])/dist(a,b),(b[1]-a[1])/dist(a,b)
        yield _item(kind,[(x+dx*u-dy*v,y+dy*u+dx*v) for u,v in
                    ((-length,-r),(length,-r),(length,r),(-length,r))])
        yield from seats


def _chair(back, paths, center, radius):
    # Middle arc of the backrest. Orient the tangent so the bow points
    # towards local +y, independent of how the polyline was traversed.
    a,b = back[0],back[-1]
    w = dist(a,b)
    if len(back) not in (3,4) or not 13<w<18:
        return
    x,y = (a[0]+b[0])/2,(a[1]+b[1])/2
    ux,uy = (b[0]-a[0])/w,(b[1]-a[1])/w
    def local(p):
        dx,dy = p[0]-x,p[1]-y
        return (ux*dx+uy*dy)/w, (ux*dy-uy*dx)/w
    if local(back[1])[1]<0:
        ux,uy = -ux,-uy
    lateral,offset = local(center)
    if abs(lateral)>.32 or not .62 < -offset-radius/w < 1.4:
        return
    if not all(.012<local(p)[1]<.053 for p in back[1:-1]):
        return
    # Two more concentric backrest arcs plus a transverse seat front.
    # An outer arc can continue into a short side return.
    outer,inner,front = [],[],[]
    for pts in paths:
        if len(pts)>=len(back) and len(pts)<=len(back)+2:
            arc = [local(p) for p in pts[:len(back)]]
            (l,t),(r,d) = sorted((arc[0],arc[-1]))
            bow = max(v for u,v in arc[1:-1])-(t+d)/2
            if abs(l+r)<.045 and abs(t-d)<.025 and .01<bow<.1:
                if .95<r-l<1 and -.08<t<-.035:
                    inner.append(arc)
                if 1.06<r-l<1.17 and .16<t<.24:
                    outer.append(max(v for u,v in arc))
        if 6<=len(pts)<=8:
            for p,q in zip(pts,pts[1:]):
                (l,t),(r,d) = sorted((local(p),local(q)))
                if abs(l+r)<.07 and 1.14<r-l<1.28 and -1.32<t<-1 and abs(t-d)<.15:
                    front.append(((r-l)/2,(t+d)/2))
    if len(inner)!=1 or len(outer)!=1 or len(front)!=1:
        return
    side,edge = front[0]
    rear = outer[0]
    # The seat may extend under the top. Its centre and back may not.
    if (edge+rear)/2-offset <= radius/w:
        return
    return _item('diningChair',[(x+w*(ux*u-uy*v),y+w*(uy*u+ux*v))
                 for u,v in ((-side,edge),(side,edge),(side,rear),(-side,rear))])


def detect(page):
    """Return each table followed by its chairs. Edge 2 -> 3 is the back."""
    outlines,marks,curves,rounded,rails = _extract(page)
    if len(outlines)>400 or len(curves)>50000:
        return []
    sets, owners = [], {}
    for kind,ring in outlines:
        center = tuple((a+b)/2 for a,b in zip(ring[0],ring[2]))
        radius = dist(ring[0],ring[1])/2
        # The C-shaped centre detail can be overprinted on joined tables.
        if not any(all(3<dist(center,p)<3.8 for p in mark) for mark in marks):
            continue
        local = [p for p in curves if dist(p[0],center)<radius+32]
        seats = []
        for back in local:
            seat = _chair(back,local,center,radius)
            if seat:
                key = tuple(map(tuple,seat['ring']))
                owners[key] = owners.get(key,0)+1
                seats.append((key,seat))
        sets.append((_item(kind,ring),seats))
    result = []
    for table,seats in sets:
        accepted = [s for key,s in seats if owners[key]==1]
        if accepted:
            result.extend([table,*accepted])
    return result + list(_canteen(rounded,rails))
