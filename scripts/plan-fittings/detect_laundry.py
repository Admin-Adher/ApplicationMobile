"""Private vector-symbol reader for architectural drawings at 1:100.

All geometry is measured in the unrotated PDF's top-left coordinate system.
Returns only supported plan envelopes. No text, room IDs, absolute positions,
catalogue models, installation heights or clearance assumptions are used.
"""
from collections import defaultdict
from typing import NamedTuple
from math import floor, isfinite


class Stroke(NamedTuple):
    shape: str
    x: float
    y: float
    w: float
    h: float


def _strokes(page):
    paths = []
    for path in page.get_drawings():
        if path['type'] != 's' or len(path['items']) > 96:
            continue
        ink = path.get('color')
        if not ink or min(ink)<.35 or max(ink)>.60 or max(ink)-min(ink)>.04:
            continue
        r = path['rect']
        if not all(map(isfinite, r)) or max(r.width, r.height) > 250:
            continue
        shape = ''.join(item[0] for item in path['items'])
        if shape in ('qu', 're'):
            shape = 'R'
        elif not all(k in 'lc' for k in shape):
            continue
        paths.append(Stroke(shape, (r.x0+r.x1)/2, (r.y0+r.y1)/2, r.width, r.height))
    return paths


def _local(p, origin, q, unit=1):
    """Object frame after undoing q clockwise quarter turns."""
    k, x, y, w, h = p
    x -= origin[0]
    y -= origin[1]
    if q % 2:
        x, y, w, h = y, -x, h, w
    if q % 4 >= 2:
        x, y = -x, -y
    return Stroke(k, x/unit, y/unit, w/unit, h/unit)


def _place(kind, origin, q, offsets):
    ring = []
    for x, y in offsets:
        if q % 2:
            x, y = -y, x
        if q % 4 >= 2:
            x, y = -x, -y
        ring.append([round(origin[0]+x, 4), round(origin[1]+y, 4)])
    return dict(kind=kind, ring=ring)


def _box(kind, origin, q, left, top, right, bottom):
    return _place(kind, origin, q, [(left, top), (right, top), (right, bottom), (left, bottom)])


def _extents(paths):
    return (min(z.x-z.w/2 for z in paths), min(z.y-z.h/2 for z in paths),
            max(z.x+z.w/2 for z in paths), max(z.y+z.h/2 for z in paths))


class _Index:
    def __init__(self, strokes):
        self.strokes = strokes
        self.cells = defaultdict(list)
        for p in strokes:
            self.cells[floor(p.x/32), floor(p.y/32)].append(p)

    def near(self, origin, radius=32):
        x, y = origin
        return [s for u in range(floor((x-radius)/32), floor((x+radius)/32)+1)
                for v in range(floor((y-radius)/32), floor((y+radius)/32)+1)
                for s in self.cells.get((u,v), ())
                if abs(s.x-x) <= radius and abs(s.y-y) <= radius]


def _portable(index):
    for p in index.strokes:
        length = max(p.w, p.h)
        q = int(p.h > p.w)
        if p.shape == 'l' and 21 < length < 30 and min(p.w,p.h) < .01:
            nearby = index.near((p.x,p.y))
            for s in nearby:
                k,u,v,d,t = _local(s,(p.x,p.y),q,length)
                if k != 'l' or abs(u) > .008 or abs(d-1) > .01 or t > .001:
                    continue
                if not (abs(v-.8125)<.013 or abs(v-.0526)<.008):
                    continue
                center = ((p.x+s.x)/2,(p.y+s.y)/2)
                pts = [_local(z,center,q,length) for z in nearby]
                if v > .5:
                    # Twin closed rims, four pairs of rounded corners and four ticks.
                    inner = [y for a,x,y,w,h in pts if a=='l' and abs(x)<.01 and
                             abs(abs(y)-.375)<.01 and abs(w-1)<.01 and h<.001]
                    ends = [x for a,x,y,w,h in pts if a=='l' and abs(y)<.01 and
                            min(abs(abs(x)-e) for e in (.53125,.5625))<.01 and w<.001 and abs(h-.6875)<.015]
                    corners = {(x>0,y>0,w>.045) for a,x,y,w,h in pts if a=='ll' and
                               .50<abs(x)<.55 and .345<abs(y)<.392 and abs(w-h)<.009 and
                               min(abs(w-r) for r in (.03125,.0625))<.008}
                    ticks = [(x,y,h) for a,x,y,w,h in pts if a=='l' and .39<abs(x)<.49 and
                             .31<abs(y)<.39 and (abs(w-.125)<.01 and h<.001 or abs(w-.1094)<.012 and abs(h-.0625)<.01)]
                    if len(inner)!=2 or min(inner)*max(inner)>=0 or len(corners)!=8 or len(ticks)!=4:
                        continue
                    if sorted(round(x*32) for x in ends)!=[-18,-17,17,18]:
                        continue
                    flat = [x for x,y,h in ticks if h<.001]
                    if len(flat)!=2 or len({(x>0,y>0) for x,y,h in ticks})!=4 or min(flat)*max(flat)<=0:
                        continue
                    a,b = max(abs(x) for x in ends)*length, v*length/2
                    yield _box('cart',center,q+2*(flat[0]>0),-a,-b,a,b)
                else:
                    # Two uprights, two opposite polyline returns, two braces and four caster groups.
                    frames = {x>0 for a,x,y,w,h in pts if a=='llll' and abs(y)<.025 and
                              abs(abs(x)-.26)<.024 and abs(h-.606)<.018 and abs(w-.533)<.02}
                    braces = {x>0 for a,x,y,w,h in pts if a=='ll' and abs(abs(y)-.122)<.015 and
                              abs(abs(x)-.29)<.022 and abs(w-.366)<.014 and abs(h-.19)<.012}
                    wheels = {(x>0,y>0) for a,x,y,w,h in pts if len(a)>=7 and .46<abs(x)<.56 and
                              .22<abs(y)<.33 and .035<w<.075 and .035<h<.075}
                    if len(frames)!=2 or len(braces)!=2 or len(wheels)!=4:
                        continue
                    casters = [z for z,r in zip(nearby,pts) if 3<=len(r.shape)<=8 and
                               .42<abs(r.x)<.57 and .22<abs(r.y)<.34 and max(r.w,r.h)<.085]
                    if len(casters)!=12:
                        continue
                    # The casters are offset. Read their full extent, with central bar vertical.
                    turn = (q-1)%4
                    bounds = _extents([_local(z,center,turn) for z in casters])
                    if bounds[0]+bounds[2]<0:
                        turn = (turn+2)%4
                        bounds = _extents([_local(z,center,turn) for z in casters])
                    yield _box('stand',center,turn,*bounds)
        elif p.shape=='R' and 30<length<40 and abs(min(p.w,p.h)/length-.5)<.016:
            center = (p.x,p.y)
            nearby = index.near(center)
            for turn in (q,q+2):
                pts = [_local(z,center,turn,length) for z in nearby]
                def match(u,v,W,H):
                    return sum(a=='R' and max(abs(x-u),abs(y-v),abs(w-W),abs(h-H))<.009
                               for a,x,y,w,h in pts)==1
                if not (match(-.057,.156,.365,.156) and match(.241,-.057,.163,.330)
                        and match(-.075,.177,.233,.073)):
                    continue
                screen = [y for a,x,y,w,h in pts if a=='lll' and abs(x+.056)<.009 and
                          -.2<y<.04 and abs(w-.354)<.009 and abs(h-.017)<.008]
                seat = [y+h/2 for a,x,y,w,h in pts if a=='l' and .14<x<.24 and .54<y<.68 and
                        abs(w-.285)<.009 and abs(h-.125)<.009]
                if len(screen)==3 and len(seat)==2:
                    yield _box('desk',center,turn,-length/2,-min(p.w,p.h)/2,length/2,max(seat)*length)


def _groups(paths, gap=.23):
    """Connect nearby paths without assuming that PDF paint order groups symbols."""
    parents = list(range(len(paths)))
    def find(i):
        while parents[i] != i:
            parents[i] = parents[parents[i]]
            i = parents[i]
        return i
    bounds = [(p.x-p.w/2,p.y-p.h/2,p.x+p.w/2,p.y+p.h/2) for p in paths]
    active = []
    for i in sorted(parents, key=lambda k:bounds[k][0]):
        l,t,r,b = bounds[i]
        active = [j for j in active if bounds[j][2]+gap >= l]
        for j in active:
            if bounds[j][1]-gap<=b and bounds[j][3]+gap>=t:
                parents[find(j)] = find(i)
        active.append(i)
    groups = defaultdict(list)
    for i,p in enumerate(paths):
        groups[find(i)].append(p)
    return list(groups.values())


def _frames(group):
    l,t,r,b = _extents(group)
    for q,origin in enumerate(((l,t),(r,t),(r,b),(l,b))):
        w,h = (b-t,r-l) if q%2 else (r-l,b-t)
        yield origin,q,w,h,[_local(p,origin,q) for p in group]


def _conveyor(group):
    if len(group)<200:
        return
    for origin,q,w,h,pts in _frames(group):
        if not (85<h<240 and 1.05*h<w<2.1*h):
            continue
        top = [p for p in pts if p.shape=='l' and p.w>w*.2 and p.h<.2 and p.y<.2]
        outer = [p for p in pts if p.shape=='l' and p.h>h*.25 and p.w<.2 and p.x<.2]
        if not top or not outer:
            continue
        # The facing edge of each branch follows its exterior parallel.
        def paired(a,b):
            return abs(a.x-b.x)<.5 and abs(a.w-b.w)<.5
        widths = [p.y for p in pts if p.shape=='l' and p.h<.2 and .18*h<p.y<.42*h
                  and any(paired(p,t) for t in top)]
        if not widths or max(widths)-min(widths)>.5:
            continue
        depth = sum(widths)/len(widths)
        if not any(p.shape=='l' and abs(p.x-depth)<.7 and p.w<.2 and
                   any(abs(p.h-s.h)<1 and abs(p.y-s.y)<1 for s in outer) for p in pts):
            continue
        # The two semicircular returns have perpendicular axes. Require
        # complete polylines, the diagonal corner and both guide-rail pairs.
        horizontal = vertical = elbow = False
        hs, vs = set(), set()
        for p in pts:
            k,x,y,u,v = _local(p,(0,0),0,depth)
            if len(k)>=8:
                if x>(w/depth-.55) and abs(y-.5)<.05 and .23<u<.35 and .5<v<.67:
                    horizontal = True
                if y>(h/depth-.55) and abs(x-.5)<.05 and .23<v<.35 and .5<u<.67:
                    vertical = True
            if len(k)>=3 and .5<x<.8 and .5<y<.8 and .68<u<1 and .68<v<1:
                elbow = True
            if v<.04 and u>.75 and x>1.3 and .14<y<.86:
                hs.add(y>.5)
            if u<.04 and v>.75 and y>1.3 and .14<x<.86:
                vs.add(x>.5)
        if not (horizontal and vertical and elbow and len(hs)==len(vs)==2):
            continue
        if any(p.x>depth*1.25 and p.y>depth*1.25 for p in pts):
            continue
        yield _place('conveyor',origin,q,[(0,0),(w,0),(w,depth),(depth,depth),(depth,h),(0,h)])


def _grille(group):
    if len(group)<120 or sum(p.shape=='R' for p in group)!=1:
        return
    for origin,q,w,h,pts in _frames(group):
        if not (4<h<18 and 5*h<w<14*h):
            continue
        rim = any(p.shape=='R' and abs(p.w-w)<.2 and abs(p.h-h)<.2 for p in pts)
        outlet = [p for p in pts if len(p.shape)>=7 and p.x>w-h and abs(p.y-h/2)<h*.08 and
                  .25*h<p.w<.45*h and abs(p.w-p.h)<.3]
        bars = [p for p in pts if p.shape=='l' and p.w<.1 and p.h>h*.97 and w-h<p.x<w-h*.55]
        perforations = [p for p in pts if p.shape=='l' and 0<p.w<h*.1 and 0<p.h<h*.1 and p.x<w-h*.8]
        if rim and len(outlet)==1 and len(bars)==2 and len(perforations)>100 and \
           len({round(p.x/h*5) for p in perforations})>20 and len({round(p.y/h*5) for p in perforations})>=5:
            yield _box('drain',origin,q,0,0,w,h)


def _door_machine(group):
    if not 12<=len(group)<=28:
        return
    for origin,q,w,h,pts in _frames(group):
        if not (15<w<34 and 2.15*w<h<2.75*w):
            continue
        body = [p for p in pts if p.shape=='R' and abs(p.w-w)<.2 and 1.3*w<p.h<1.8*w and abs(p.y+p.h/2-h)<.2]
        if len(body)!=1:
            continue
        start = h-body[0].h
        # Two door strokes meeting a complete segmented quadrant, two
        # seams, a round rear fitting and a handle attached to the front.
        panel = [p for p in pts if p.shape=='l' and p.w<.1 and abs(p.h-start)<.15 and p.x<.05*w]
        arc = sorted((p for p in pts if p.shape=='l' and p.w>.3 and p.h>.3 and p.y<start),key=lambda p:p.x)
        seams = [p for p in pts if p.shape=='l' and p.w>w*.98 and p.h<.1 and p.y>start]
        fitting = [p for p in pts if len(p.shape)>=8 and .12*w<p.w<.25*w and
                   abs(p.w-p.h)<.2 and p.y>start and p.x<.25*w]
        handle = any(p.shape=='lll' and abs(p.x-w/2)<.3 and .2*w<p.w<.35*w and abs(p.y+p.h/2-start)<.2 for p in pts)
        if len(panel)!=2 or len(arc)<5 or len(seams)!=2 or not handle or len(fitting)!=1:
            continue
        if not min(p.y for p in seams)<fitting[0].y<max(p.y for p in seams):
            continue
        if any(abs(a.x+a.w/2-b.x+b.w/2)>.15 or abs(a.y+a.h/2-b.y+b.h/2)>.15
               for a,b in zip(arc,arc[1:])):
            continue
        hinge = max(p.x for p in panel)
        radius = arc[-1].x+arc[-1].w/2-hinge
        if not (.65*w < radius < .95*w and abs(arc[0].x-arc[0].w/2-hinge)<.2
                and abs(arc[-1].y+arc[-1].h/2-start)<.2):
            continue
        if all(abs((p.x+p.w/2-hinge)**2 + (p.y+p.h/2-start)**2 - radius**2)
               < .05*radius**2 for p in arc):
            # The opening is at the top in this working frame. Return
            # the closed body, with the working face on edge 2 -> 3.
            yield _box('frontUnit',origin,q+2,-w,-h,0,-start)


def _finishers(group):
    """Classify articulated stations in their own frame, operator at the bottom."""
    for origin,q,w,h,pts in _frames(group):
        def features(test):
            return [p for p in pts if test(len(p.shape),p.x/w,p.y/h,p.w/w,p.h/h)]

        def paired(parts):
            if len(parts)!=2:
                return False
            a,b = parts
            return (a.x-w/2)*(b.x-w/2)<0 and abs(a.x+b.x-w)<.06*w and \
                abs(a.y-b.y)<.04*h and abs(a.w-b.w)<.04*w and abs(a.h-b.h)<.04*h

        if 1.7*h<w<2.3*h:
            # Two bed profiles at the same depth, a central shaped buck
            # and an offset, overhanging sleeve assembly at the front.
            beds = features(lambda n,x,y,u,v: .31<u<.46 and .30<v<.46)
            buck = features(lambda n,x,y,u,v: n>=5 and .29<x<.5 and .35<y<.56
                            and .1<u<.21 and .16<v<.3)
            wing = features(lambda n,x,y,u,v: n>=4 and x>.6 and y+v/2>.98
                            and .18<u<.3 and .04<v<.15)
            if len(beds)==2 and abs(beds[0].y-beds[1].y)<.10*h and len(buck)==len(wing)==1:
                left,_,right,_ = _extents(beds)
                if right-left>.7*w:
                    yield _box('shirtPress',origin,q,left,0,right,h)
        elif 1.2*w<h<1.7*w:
            # Collar head between two tall lateral holders, above a
            # full-width foot. The trouser station instead has a long
            # central mast flanked by two short transverse grips.
            head = features(lambda n,x,y,u,v: n>=8 and abs(x-.5)<.05 and y<.38
                            and .2<u<.36 and .33<v<.5)
            holders = features(lambda n,x,y,u,v: n>=6 and abs(x-.5)>.35 and .5<y<.75
                               and .05<u<.14 and .2<v<.32)
            foot = features(lambda n,x,y,u,v: n>=3 and u>.9 and y>.9 and .04<v<.15)
            if len(head)==len(foot)==1 and paired(holders):
                yield _box('collarPress',origin,q,0,0,w,h)
            mast = features(lambda n,x,y,u,v: n>=3 and .08<abs(x-.5)<.2 and y<.5
                            and u<.05 and .55<v<.75)
            grips = features(lambda n,x,y,u,v: n>=10 and .2<abs(x-.5)<.4 and .39<y<.61
                             and .18<u<.31 and .05<v<.15)
            if paired(mast) and paired(grips):
                yield _box('trouserFinisher',origin,q,0,0,w,h)
        elif .85*h<w<1.15*h:
            # Mannequin. Opposing curved pads around an oval neck,
            # asymmetric right housing and a projecting front plinth.
            pads = features(lambda n,x,y,u,v: n>=7 and .29<x<.56 and .11<abs(y-.5)<.23
                            and .17<u<.31 and .02<v<.09)
            neck = features(lambda n,x,y,u,v: n>=20 and .25<x<.55 and .35<y<.65
                            and .12<u<.22 and .16<v<.29)
            case = features(lambda n,x,y,u,v: n>=5 and x>.7 and .28<u<.45 and .5<v<.72)
            foot = features(lambda n,x,y,u,v: n>=5 and y>.82 and .45<u<.65 and .1<v<.26)
            if (len(pads)==2 and abs(pads[0].x-pads[1].x)<.05*w and
                    abs(pads[0].y+pads[1].y-h)<.05*h and len(neck)==len(case)==len(foot)==1):
                yield _box('formFinisher',origin,q,0,0,w,h)


def _platen(group):
    """Recognize long tapered beds by the side profiles, nose, base and arm."""
    if not 45 <= len(group) < 225:
        return
    for origin,q,w,h,pts in _frames(group):
        if not (32<h<83 and 1.3*w<h<3.2*w):
            continue
        def match(test):
            return [p for p in pts if test(p)]
        def nested(p):
            return p.h>.56*h and p.w>.44*w and p.w<.9*w and len(p.shape)>=7
        # A pressing head travels across the bed. The long sloping side
        # meets the short curved tip; the arm crosses the guiding edge.
        base = match(nested)
        taper = match(lambda p: .34*h<p.h<.65*h and .02<p.w/p.h<.11 and p.x<.42*w and len(p.shape)<=2)
        nose = match(lambda p: .16*w<p.w<.4*w and .04*h<p.h<.18*h and
                     .64*h<p.y<.85*h and len(p.shape)>=6)
        arm = match(lambda p: .36*w<p.w<.65*w and .06*h<p.h<.26*h and
                    .43*w<p.x<.73*w and .29*h<p.y<.58*h and len(p.shape)>=3)
        if len(base)==1 and taper and nose and arm:
            # Pedals and operator symbols project past the working case.
            # Do not extrude them as an extension of the pressing bed.
            top = base[0].y-base[0].h/2
            bottom = top+base[0].h
            if all(p.y>top and p.y<bottom for p in taper+nose):
                yield _box('press',origin,q,0,top,w,bottom)
            continue
        # Free-standing narrow ironing table. Nose opposite the wider
        # foot, four straight guide edges with a separate side fitting.
        frame = match(lambda p: p.shape=='R' and .78*w<p.w<.93*w and abs(p.h-h)<.3)
        rails = match(lambda p: p.shape=='l' and p.w<.1 and .57*h<p.h<.72*h)
        neck = match(lambda p: len(p.shape)>=4 and .21*w<p.w<.36*w and
                     .80*h<p.y<.93*h and p.h<.1*h)
        if len(frame)==1 and len(rails)==4 and neck and any(
            p.shape=='lll' and p.h>.74*h and p.w>.55*w for p in pts
        ) and any(p.shape=='ll' and .30*h<p.h<.55*h and .06*w<p.w<.16*w for p in pts):
            yield _box('press',origin,q,0,0,w,h)
            continue
        # Broad press. Two nested sloping edges parallel to its long
        # axis meet a transverse arm, within an enclosing profiled frame.
        shell = match(lambda p: len(p.shape)>12 and abs(p.h-h)<.2 and .62*w<p.w<.8*w)
        slants = match(lambda p: .51*h<p.h<.65*h and .04<p.w/p.h<.1 and
                       p.y>.62*h and .08*w<p.x<.22*w)
        cross = match(lambda p: p.w>.56*w and .10*h<p.h<.21*h and len(p.shape)>=3
                      and p.x+p.w/2>w-.3)
        if len(shell)==1 and len(slants)>=2 and len(cross)>=2:
            yield _box('press',origin,q,0,0,w,h)


def _distance(a,b):
    def ext(q):
        x,y = zip(*q['ring'])
        return min(x),min(y),max(x),max(y)
    l,t,r,d = ext(a)
    x,y,u,v = ext(b)
    return max(0,l-u,x-r)**2 + max(0,t-v,y-d)**2


def _unique(values):
    seq = list(values)
    return seq[0] if len(seq)==1 else None


def _read(paths):
    if not paths or len(paths)>120000:
        return []
    objects = list(_portable(_Index(paths)))
    groups = _groups(paths)
    loops, doors, irons, devices = [], [], [], []
    for group in groups:
        if len(group)<12:
            continue
        loop = _unique(_conveyor(group))
        if loop:
            loops.append(loop)
            continue
        drain = _unique(_grille(group))
        if drain:
            objects.append(drain)
            continue
        machine = _unique(_door_machine(group))
        if machine:
            doors.append(machine)
            continue
        plate = _unique(_platen(group))
        if plate:
            irons.append(plate)
            continue
        # Dense assemblies may be finishing equipment without an identifiable
        # working surface. Never fabricate a plate. Keep a generic volume only
        # with multiple articulated outlines and independent nearby stations.
        l,t,r,b = _extents(group)
        if not (125<=len(group)<=450 and 17<min(r-l,b-t) and max(r-l,b-t)<74):
            continue
        if sum(len(p.shape)>=5 for p in group)<9 or max(len(p.shape) for p in group)<20:
            continue
        if any(p.shape=='R' and p.w*p.h>.5*(r-l)*(b-t) for p in group):
            continue
        station = _unique(_finishers(group))
        if station or max(r-l,b-t)<=min(r-l,b-t)*1.7:
            devices.append((station,l,t,r,b))
    objects.extend(loops)
    # A pair of independently measured, adjacent door machines. The two
    # bodies must present their openings to the same side.
    for a in doors:
        q = a['ring']
        if _unique(b for b in doors if a is not b and any(
            max(abs(q[i][k]-b['ring'][j][k]) for i,j in pairs for k in (0,1))<1.2
            for pairs in (((0,1),(3,2)),((1,0),(2,3))))):
            objects.append(a)
    for loop in loops:
        a,b = loop['ring'][:2]
        q = int(abs(b[1]-a[1])>abs(b[0]-a[0])) + 2*int(b[0]<a[0] or b[1]<a[1])
        reach = max(abs(b[0]-a[0]),abs(b[1]-a[1]))
        local_irons = [p for p in irons if _distance(p,loop)<reach**2*1.35]
        if len(local_irons)<2 or not any(p['kind']=='stand' and _distance(p,loop)<reach**2*.25 for p in objects):
            continue
        objects.extend(local_irons)
        for station,l,t,r,d in devices:
            ring = [[l,t],[r,t],[r,d],[l,d]]
            dev = station or dict(kind='machine',ring=[[round(v,4) for v in p] for p in ring[q:]+ring[:q]])
            side = loop['ring'][2]
            gauge = max(abs(side[0]-b[0]),abs(side[1]-b[1]))
            distance = sorted(_distance(dev,p) for p in local_irons)
            if distance[0]<gauge**2 and distance[1]<(2*gauge)**2 and _distance(dev,loop)<reach**2*1.35:
                objects.append(dev)
    # Different readings of the same symbol are a veto, not two objects.
    centers = [(sum(p[0] for p in hit['ring'])/len(hit['ring']),
                sum(p[1] for p in hit['ring'])/len(hit['ring'])) for hit in objects]
    return [hit for i,hit in enumerate(objects)
            if not any(j!=i and abs(x-centers[i][0])<1 and abs(y-centers[i][1])<1
                       for j,(x,y) in enumerate(centers))]


def detect(page):
    """Return clockwise, oriented symbol rings in the fitz page's PDF points."""
    return _read(_strokes(page))
