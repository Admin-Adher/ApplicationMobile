"""Read paired bedside furniture and small seating groups in PDF points.

No catalogue codes or room names. Relative proportions refer to the symbols
themselves. Hand-off to the room, obstacle and slab checks in the viewer.
"""
from math import dist, hypot, isfinite
from typing import NamedTuple


class Path(NamedTuple):
    shape: str
    x: float
    y: float
    w: float
    h: float
    pts: tuple = ()


def _paths(page):
    for p in page.get_drawings():
        items, rect = p['items'], p['rect']
        if not 1 <= len(items) <= 24 or not all(map(isfinite, rect)) or max(rect.width, rect.height)>190:
            continue
        rgb = p.get('color') or p.get('fill')
        if not rgb or max(rgb)-min(rgb)>.04:
            continue
        kind = items[0][0]
        pts = ()
        if kind == 're' and p['type']=='f' and min(rgb)>.96:
            shape = 'white'
        elif p['type']!='s':
            continue
        elif kind in ('qu','re') and len(items)==1 and .61<rgb[0]<.73:
            # Mirrored CAD blocks can reverse Quad's expected vertex order.
            if kind=='qu' and any(not any(dist((x,y),p)<.05 for p in items[0][1])
                                  for x in (rect.x0,rect.x1) for y in (rect.y0,rect.y1)):
                continue
            shape = 'frame'
        elif kind=='l' and all(v[0]=='l' for v in items):
            if any(dist(a[2],b[1])>.05 for a,b in zip(items,items[1:])):
                continue
            pts = (tuple(items[0][1]),)+tuple(tuple(v[2]) for v in items)
            if .61<rgb[0]<.73:
                shape = 'l'*len(items)
            elif len(items)==1 and .43<rgb[0]<.55:
                shape = 'hatch'
            elif len(items)==1 and rgb[0]<.1:
                shape = 'line'
            else:
                continue
        else:
            continue
        yield Path(shape,(rect.x0+rect.x1)/2,(rect.y0+rect.y1)/2,rect.width,rect.height,pts)


def _ring(kind, points):
    return {'kind':kind,'ring':[[round(x,4),round(y,4)] for x,y in points]}


def _box(kind, p, back=0):
    a,b,w,h = p.x,p.y,p.w/2,p.h/2
    pts = [(a-w,b-h),(a+w,b-h),(a+w,b+h),(a-w,b+h)]
    return _ring(kind,pts[back:]+pts[:back])


def _bedside(paths):
    # A matched pair of hatched tops flanks a double pillow outline. A
    # closed white rectangle or a hatch on its own is never a bedside unit.
    lines = [p for p in paths if p.shape=='line' and p.h<.05]
    hatch = [p for p in paths if p.shape=='hatch' and abs(p.w-p.h)<.2]
    candidates = []
    for p in paths:
        d = p.h
        if p.shape!='white' or not (9<d<43 and 1.8*d<p.w<3.6*d):
            continue
        marks = {round(s.x,1) for s in hatch if s.h>.65*d and
                 abs(s.x-p.x)+s.w/2<=p.w/2+.2 and abs(s.y-p.y)+s.h/2<=d/2+.2}
        if len(marks)<4:
            continue
        for sign in (-1,1):
            y = p.y+sign*d/2
            if any(abs(s.x-p.x)<.2 and abs(s.w-p.w)<.25 and abs(s.y-y)<.2 for s in lines):
                candidates.append((p,sign))
    for p,sign in candidates:
        d = p.h
        for q,b in candidates:
            left,right = p.x+p.w/2,q.x-q.w/2
            if b!=sign or abs(q.y-p.y)>.03*d or abs(q.h-d)>.03*d or not 4.7*d<right-left<5.5*d:
                continue
            mid = (left+right)/2
            edges = set()
            for s in lines:
                if not 1.75*d<s.w<2.2*d or not .95*d<abs(s.x-mid)<1.32*d:
                    continue
                offset = (p.y+sign*d/2-s.y)*sign/d
                if .14<offset<.34 or 1.11<offset<1.42:
                    edges.add((s.x>mid,offset>1))
            if len(edges)==4:
                for top in (p,q):
                    yield _box('bedStand',top,0 if sign>0 else 2)


def _seats(paths):
    # Inset U: two armrests and the back have equal thickness. The free ends
    # coincide with the open front. Indices 2 and 3 always mark the back.
    insets = [p for p in paths if p.shape=='lll']
    for p in paths:
        if p.shape!='frame' or not 45<max(p.w,p.h)<180:
            continue
        for q in insets:
            if abs(q.x-p.x)+abs(q.y-p.y)>.12*max(p.w,p.h):
                continue
            for i,(dx,dy) in enumerate(((0,1),(-1,0),(0,-1),(1,0))):
                w,h = (p.w,p.h) if dy else (p.h,p.w)
                if not 2.05*h<w<2.35*h:
                    continue
                pts = [((x-p.x)*dy-(y-p.y)*dx,(x-p.x)*dx+(y-p.y)*dy) for x,y in q.pts]
                t = w/2-abs(pts[0][0])
                if not .13*h<t<.18*h:
                    continue
                target = [(-w/2+t,-h/2),(-w/2+t,h/2-t),(w/2-t,h/2-t),(w/2-t,-h/2)]
                if any(all(dist(a,b)<.012*h for a,b in zip(seq,target)) for seq in (pts,pts[::-1])):
                    yield p,(dx,dy),_box('deckSeat',p,i)


def _slatted(lines, p, back):
    # Group paired parallel slats across the opening of a measured seat.
    # Require five evenly spaced courses, avoiding isolated hatches.
    size = max(p.w,p.h)
    group = []
    for s in lines:
        dx,dy = s.x-p.x,s.y-p.y
        if not (.72*size<-(dx*back[0]+dy*back[1])<1.15*size and
                abs(dx*back[1]-dy*back[0])<.48*size and .245*size<hypot(s.w,s.h)<.295*size):
            continue
        (x,y),(u,v) = s.pts
        a,b = u-x,v-y
        k = hypot(a,b)
        if (a*back[0]+b*back[1])>0:
            a,b = -a,-b
        if .6<-(a*back[0]+b*back[1])/k<.94:
            group.append((s.x,s.y,a/k,b/k,k))
    if not 8<=len(group)<=12:
        return
    x,y,a,b,d = [sum(z)/len(z) for z in zip(*group)]
    k = hypot(a,b)
    if k<.998:
        return
    a,b = a/k,b/k
    courses = []
    for u,v,_,_,_ in group:
        if abs((u-x)*a+(v-y)*b)>.035*d:
            return
        courses.append(((u-x)*b-(v-y)*a)/d)
    centers = []
    for t in sorted(courses):
        if not centers or t-centers[-1]>.04:
            centers.append(t)
    if len(centers)!=5 or not all(.115<t-s<.19 for s,t in zip(centers,centers[1:])):
        return
    # Keep a conservative envelope around the slat ends and side frames.
    corners = [(-.48,-.5),(.48,-.5),(.48,.5),(-.48,.5)]
    return _ring('deckChair',[(x+(b*u+a*v)*d,y+(b*v-a*u)*d) for u,v in corners])


def _loungers(p, lines, returns):
    # Opposite parallel sides (one segmented) and a perpendicular foot end.
    d = p.w
    for s in lines:
        length = hypot(s.w,s.h)
        if not 3.35*d<length<3.92*d or not .82*d<hypot(s.x-p.x,s.y-p.y)<1.3*d:
            continue
        (x,y),(u,v) = s.pts
        a,b = (u-x)/length,(v-y)/length
        for q in returns:
            dx,dy = q.x-s.x,q.y-s.y
            if not (abs(hypot(q.w,q.h)-length)<.02*length and abs(a*dx+b*dy)<.04*d
                    and 1.9*d<abs(a*dy-b*dx)<2.18*d):
                continue
            width = b*dx-a*dy
            if any(abs(b*(i-x)-a*(j-y)-width)>.02*d for i,j in q.pts):
                continue
            for foot,head in (s.pts,s.pts[::-1]):
                other = (foot[0]+b*width,foot[1]-a*width)
                if not any(dist(end,foot)<.22*d and dist(last,other)<.22*d
                           for edge in lines if 1.7*d<hypot(edge.w,edge.h)<1.94*d
                           for end,last in (edge.pts,edge.pts[::-1])):
                    continue
                far = (head[0]+b*width,head[1]-a*width)
                ring = (foot,other,far,head)
                yield ring if width*(1 if foot==s.pts[0] else -1)>0 else (other,foot,head,far)


def _padded(ring, lines, contours):
    # In the seat frame, the raised end requires both short, inset side
    # strokes, their transverse seam and the outline of a cushion in between.
    (x,y),right,_,back = ring
    w,h = dist((x,y),right),dist((x,y),back)
    a,b = (right[0]-x)/w,(right[1]-y)/w

    def local(point):
        i,j = point[0]-x,point[1]-y
        return (a*i+b*j)/w,(a*j-b*i)/h

    marks = set()
    for s in lines:
        if hypot(s.x-x,s.y-y)>1.3*h:
            continue
        (u,v),(r,t) = map(local,s.pts)
        if (abs(u-r)<.015 and .13<min(u,1-u)<.20 and
                .65<min(v,t)<.72 and .88<max(v,t)<.93):
            marks.add('left' if u<.5 else 'right')
        if (abs(v-t)<.015 and .91<v<.97 and .18<min(u,r)<.26 and .74<max(u,r)<.82):
            marks.add('seam')
    if len(marks)!=3:
        return False
    for shape in contours:
        if hypot(shape.x-x,shape.y-y)>h:
            continue
        us,vs = zip(*map(local,shape.pts))
        if (.18<min(us)<.35 and .65<max(us)<.82 and
                .58<min(vs)<.71 and .79<max(vs)<.9):
            return True
    return False


def _read(paths):
    lines = [p for p in paths if p.shape=='l']
    returns = [p for p in paths if p.shape=='lll']
    contours = [p for p in paths if 16<=len(p.shape)<=24]
    seats = list(_seats(paths))
    yield from _bedside(paths)
    locations = []
    for seat,back,obj in seats:
        yield obj
        chair = _slatted(lines,seat,back)
        if chair:
            yield chair
            locations.append(tuple(sum(z)/4 for z in zip(*chair['ring'])))
    for p in paths:
        if p.shape!='l'*24 or not 10<p.w<52 or abs(p.h-p.w)>.02*p.w or dist(p.pts[0],p.pts[-1])>.1:
            continue
        if any(abs(hypot(x-p.x,y-p.y)-p.w/2)>.015*p.w for x,y in p.pts):
            continue
        near_seat = any(.19<p.w/max(s.w,s.h)<.25 and
                        .3*p.w<((s.x-p.x)*dx+(s.y-p.y)*dy)-min(s.w,s.h)/2<1.05*p.w and
                        abs((s.x-p.x)*dy-(s.y-p.y)*dx)<1.25*p.w for s,(dx,dy),_ in seats)
        near_chair = any(1.25*p.w<hypot(x-p.x,y-p.y)<1.6*p.w for x,y in locations)
        lounges = list(_loungers(p,lines,returns))
        if near_seat or near_chair or lounges:
            yield _box('roundStand',p)
        if len(lounges)==1 and _padded(lounges[0],lines,contours):
            yield _ring('paddedSeat',lounges[0])


def detect(page):
    out = {}
    for item in _read(list(_paths(page))):
        key = (item['kind'],tuple((round(x,2),round(y,2)) for x,y in item['ring']))
        out[key] = item
    return list(out.values())
