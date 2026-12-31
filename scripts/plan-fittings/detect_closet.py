"""Conservative vector reader for complete rows of built-in closet bays.

AB follows the measured thin back, CD follows the outer door face. Consecutive
units share the centreline of their divider. All coordinates are unrotated PDF
points. Do not copy bays across a shared wall, infer them from dimension strings
or complete a run whose returns are missing.
"""
import re
from math import dist, isfinite
from detect_laundry import _Index, _local, _box, Stroke
from detect_wet_frames import _dark, _overprint, _quad, _rect


def _panel(items, rect):
    if len(items)==1 and items[0][0]=='re':
        return True
    if len(items)==1 and items[0][0]=='qu':
        points = items[0][1]
    elif len(items)==3 and all(kind[0]=='l' for kind in items):
        # A three-sided export can share the last edge with the host wall.
        if (any(dist(a[2],b[1])>.02 for a,b in zip(items,items[1:]))
                or any(min(abs(a[0]-b[0]),abs(a[1]-b[1]))>.02 for _,a,b in items)):
            return False
        points = [items[0][1]]+[item[2] for item in items]
    else:
        return False
    x,y,r,b = rect
    # CAD end cuts can slope slightly within the width of the printed pen.
    tolerance = min(.2,.13*min(r-x,b-y))
    return all(any(dist((u,v),p)<tolerance for p in points) for u in (x,r) for v in (y,b))


def _strokes(paths):
    for p in paths:
        rgb,items = p.get('color'),p['items']
        pen = p.get('width') or 0
        if (p['type']!='s' or not rgb or max(rgb)-min(rgb)>.04 or
                p.get('stroke_opacity',1)<.9 or (p.get('dashes') or '').strip('[]0 .')):
            continue
        x,y,r,b = p['rect']
        small,large = sorted((r-x,b-y))
        if not all(map(isfinite,(x,y,r,b))) or not .18<small<5 or large>150:
            continue
        if (len(items) in (7,8) and .59<min(rgb)<.84 and 1.6*small<large<2.24*small
                and .6*small<pen<.97*small and all(k[0]=='l' for k in items)
                and all(min(abs(a[0]-z[0]),abs(a[1]-z[1]))<.02 for _,a,z in items)):
            shape = 'pull'
        elif (max(rgb)<.1 or .59<min(rgb)<.75) and _panel(items,p['rect']):
            # Two square end stops on the outer face bound every accepted run.
            shape = 'dark' if max(rgb)<.1 else 'gray'
            if len(items)==1 and large<1.15*small and .4*small<pen<.7*small:
                shape += 'Stop'
            elif large<14*small:
                continue
        else:
            continue
        yield Stroke(shape,(x+r)/2,(y+b)/2,r-x,b-y)


def _low(p):
    return p.x-p.w/2


def _high(p):
    return p.x+p.w/2


def _rear(p):
    return p.y-p.h/2


def _face(p):
    return p.y+p.h/2


def _run(strokes,span):
    # Local x runs along the row. The length unit is the transverse width
    # of the two measured square stops, not a physical or sheet-specific size.
    sides = sorted((s for s in strokes if .53<s.w<.85 and 14<s.h<24 and
                    -22<_rear(s)<-12 and .7<_face(s)<2.9 and 0<s.x<span),key=_low)
    if not 3<=len(sides)<=10 or abs(_low(sides[0])-.5)>.14 or abs(span-_high(sides[-1])-.5)>.14:
        return []
    pulls = [p for p in strokes if p.shape=='pull' and .54<p.w<.9 and 1.2<p.h<1.6
             and 1.7<p.y<3.4 and 0<p.x<span]
    bays,options = [],[]
    for i,(left,right) in enumerate(zip(sides,sides[1:])):
        if not 23<right.x-left.x<38:
            return []
        # A back sheet stops at the inside face of each divider. A change
        # of recess depth is allowed only where both full edges are drawn.
        backs = [s for s in strokes if .24<s.h<.42 and
                 abs(_low(s)-_high(left))<.1 and abs(_high(s)-_low(right))<.1 and
                 -.2<_rear(s)-max(_rear(left),_rear(right))<1.08]
        fronts = [s for s in strokes if .54<s.h<.84 and .96<_rear(s)<2.75 and
                  _low(left)-.3<_low(s)<_high(left)+.3 and
                  _low(right)-.3<_high(s)<_high(right)+.3]
        if len(backs)!=1 or len(fronts)!=1:
            return []
        front = fronts[0]
        options.append([p for p in pulls if min(abs(p.x-left.x),abs(p.x-right.x))<.55 and
                        abs(p.y-_face(front))<1.05])
        if not options[-1]:
            return []
        start = left.x if i else _low(left)
        end = right.x if i+2<len(sides) else _high(right)
        bays.append((start,_rear(backs[0]),end,_face(front)))
    # Sliding leaves occupy two slightly different tracks. Simple grid lines
    # or open shelves have no such stagger and no matching pull profiles.
    faces = [z[3] for z in bays]
    if not len(bays)<=len(pulls)<=2*len(bays) or not .78<max(faces)-min(faces)<1.32:
        return []
    if any(min(u-min(faces),max(faces)-u)>.17 for u in faces):
        return []
    # A shared panel can have a pull on either side. Require a distinct
    # pull for each bay; one mark must not complete two adjacent leaves.
    assigned = {}
    def assign(i,seen):
        for p in options[i]:
            if p in seen:
                continue
            seen.add(p)
            if p not in assigned or assign(assigned[p],seen):
                assigned[p] = i
                return True
        return False
    return bays if all(assign(i,set()) for i in range(len(bays))) else []


def _read(paths):
    paths = list(dict.fromkeys(paths))
    stops = [s for s in paths if s.shape.endswith('Stop')]
    if len(stops)<2 or len(stops)>384:
        return []
    index = _Index(paths)
    groups = []
    for a in stops:
        for b in stops:
            if a==b or a.shape!=b.shape:
                continue
            dx,dy = b.x-a.x,b.y-a.y
            turn = (0 if dx>0 else 2) if abs(dx)>abs(dy) else (1 if dy>0 else 3)
            unit = (a.w+b.w)/2 if turn%2 else (a.h+b.h)/2
            span = max(abs(dx),abs(dy))/unit
            if (not 47<span<330 or min(abs(dx),abs(dy))>.12*unit
                    or max(a.w,a.h,b.w,b.h)>1.16*min(a.w,a.h,b.w,b.h)):
                continue
            nearby = index.near(((a.x+b.x)/2,(a.y+b.y)/2),unit*(span/2+2))
            parts = [_local(s,(a.x,a.y),turn,unit) for s in nearby
                     if s.shape in (a.shape[:-4],'pull')]
            bays = _run(parts,span)
            if bays:
                groups.append((a,b,[_box('closetBay',(a.x,a.y),turn,*(n*unit for n in values))
                                    for values in bays]))
    out = []
    for bank,(a,b,group) in enumerate(groups,1):
        if sum(a in (p,q) or b in (p,q) for p,q,_ in groups)==1:
            for item in group:
                item['bank'] = bank
            out.extend(group)
    return out


def _frames(paths,words):
    # A title is never evidence for a bay. Only forward an isolated room-code
    # overprint, with an opaque white mask between two matching black frames.
    for i,mask in enumerate(paths[1:-1],1):
        if (mask['type']!='f' or not mask.get('fill') or min(mask['fill'])<.98
                or mask.get('fill_opacity',0)<.98 or len(mask['items'])!=1 or mask['items'][0][0]!='re'):
            continue
        x,y,r,b = rect = _rect(mask)
        h = b-y
        if not (5<h<20 and 3.5*h<r-x<4.5*h and
                all(_dark(p,.68) and _quad(p,rect) for p in (paths[i-1],paths[i+1]))):
            continue
        labels = [w[4].upper() for w in words if y-h<w[1]<w[3]<y+.1*h and
                  abs(w[3]-y)<.28*h and abs(w[0]+w[2]-x-r)<.3*h]
        if len(labels)!=1 or labels[0] not in ('CLOSET','DRESSING','PLACARD','ARMARIO','WARDROBE'):
            continue
        codes = [w for w in words if x<w[0]<w[2]<r and y<w[1]<w[3]<b]
        if (len(codes)==1 and re.fullmatch(r'[A-Z]*[0-9]{2,5}[A-Z]?',codes[0][4],re.I)
                and abs(codes[0][0]+codes[0][2]-x-r)<.15*h and not _overprint(paths,rect)):
            yield list(rect)


def _along_front(frame,ring):
    x,y,r,b = frame
    a,z,c,d = ring
    width,depth = dist(a,z),dist(z,c)
    u,v = (z[0]-a[0])/width,(z[1]-a[1])/width
    dx,dy = (x+r)/2-a[0],(y+b)/2-a[1]
    half = (abs(u)*(b-y)+abs(v)*(r-x))/2
    return (0<=dx*u+dy*v<=width and abs(dy*u-dx*v-depth-half)<.25*half)


def detect(page):
    if page.rotation:
        return []
    paths = page.get_drawings()
    items = _read(_strokes(paths))
    if items:
        frames = list(_frames(paths,page.get_text('words')))
        for bank in {p['bank'] for p in items}:
            group = [p for p in items if p['bank']==bank]
            matches = [f for f in frames if any(_along_front(f,p['ring']) for p in group)]
            if len(matches)==1:
                for p in group:
                    p['frame'] = matches[0]
    return items
