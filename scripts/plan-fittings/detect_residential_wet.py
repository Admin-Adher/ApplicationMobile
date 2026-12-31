"""Vector fixtures for residential bathrooms, in unrotated PDF points.

All local frames are clockwise. AB is the wall-side edge, except for the
oval bath where AB is the long side opposite the diagonal mixer at C.
Dimensions in the matchers below are fractions of a measured symbol, not
room dimensions. No text, addresses or reference marks are required.
"""
from math import dist, isfinite

from detect_laundry import _Index, _local, _box, Stroke


def _closed(items):
    if any(dist(a[2],b[1])>.001 for a,b in zip(items,items[1:]+items[:1])):
        return
    points = [[round(float(v),4) for v in edge[1]] for edge in items]
    if len(set(map(tuple,points)))==len(points):
        return points


def _strokes(page,profiles):
    for p in page.get_drawings():
        ink,items,r = p.get('color'),p['items'],p['rect']
        if not all(map(isfinite,r)) or not .5<max(r.width,r.height)<190:
            continue
        fill = p.get('fill')
        if (p['type']=='f' and fill and min(fill)>.98 and p.get('fill_opacity',0)>.98
                and len(items)==1 and items[0][0]=='re'):
            yield Stroke('mask',(r.x0+r.x1)/2,(r.y0+r.y1)/2,r.width,r.height)
            continue
        if (p['type']!='s' or not ink or max(ink)-min(ink)>.04 or not 1<=len(items)<=60
                or p.get('stroke_opacity',1)<.9 or (p.get('dashes') or '').strip('[]0 .')):
            continue
        if max(ink)<.09:
            layer = 'k'
        elif .61<min(ink)<.73:
            layer = 'g'
        else:
            continue
        if items[0][0]=='qu':
            shape = 'q'
        elif all(it[0]=='l' for it in items):
            shape = 'l'
        else:
            continue
        path = Stroke(layer+shape+str(len(items)),(r.x0+r.x1)/2,(r.y0+r.y1)/2,r.width,r.height)
        if path.shape in ('kl52','kl53','kl55'):
            points = _closed(items)
            if points:
                profiles[path] = points
        yield path


def _matches(paths,kinds,x,y,w,h,tolerance=.023):
    return any(s in kinds and max(abs(i-x),abs(j-y),abs(a-w),abs(b-h))<tolerance
               for s,i,j,a,b in paths)


def _tub(parts):
    # Outer obround: half-round end + straight span of ~1.2 diameters.
    # Require the nested rim, drain, far arc and both mixer strokes.
    edge = next((p for p in parts if p.shape=='gl12' and .82<p.x<.88 and
                 -.12<p.y<-.05 and .47<p.w<.53 and .79<p.h<.88),None)
    if not edge or not _matches(parts,('gl15',),-.806,0,.41,.82,.04):
        return
    if not _matches(parts,('gl8',),0,0,.064,.064,.012):
        return
    rails = {s.y>0 for s in parts if s.shape=='gl1' and abs(s.x)<.015 and
             abs(abs(s.y)-.41)<.02 and 1.16<s.w<1.25 and s.h<.01}
    spout = {(round(s.x,3),round(s.y,3)) for s in parts if s.shape=='kl1' and
             .88<s.x<.95 and .29<s.y<.37 and .14<s.w<.18 and abs(s.w-s.h)<.01}
    if len(rails)!=2 or len(spout)!=2 or not _matches(parts,('kl11',),1.03,.42,.107,.107,.03):
        return
    return edge.x+edge.w/2


def _fixture(parts,shape,length):
    # Origin is the foremost point. One unit is the outer bowl width.
    if shape=='kl22':
        # A tapped bowl has a drain, curved inner shoulders and rounded
        # inner nose. A toilet has a pair of hinges instead.
        if (1.51<length<1.65 and _matches(parts,('kl8',),0,-.94,.13,.13,.035)
                and _matches(parts,('kl9',),0,-.325,.71,.35,.035)
                and all(_matches(parts,('kl5',),sign*.2,-.955,.31,.35,.04) for sign in (-1,1))
                and _matches(parts,('kl6',),0,-1.37,.12,.073,.04)):
            return 'bidetBowl',length
        return
    if not all(_matches(parts,('kl1',),sign*.333,-1.2,.27,0,.025) for sign in (-1,1)):
        return
    cap = next((s for s in parts if s.shape in ('kq1','kq4') and abs(s.x)<.025 and
                -1.6<s.y<-1.34 and .68<s.w<.73 and .025<s.h<.055),None)
    if not cap:
        return
    if shape=='kl12':
        # Split export: two arcs with separate straight side pieces.
        if not (.48<length<.52 and _matches(parts,('kl12',),0,-.25,.964,.49,.018)
                and all(_matches(parts,('kl1',),sign*.5,-1.03,0,1.07,.03) for sign in (-1,1))):
            return
        length = -cap.y+cap.h/2
    elif (abs(length+cap.y-cap.h/2)>.035 or
          not _matches(parts,('kl52','kl53','kl55'),0,-.65,.96,1.29,.035)):
        return
    return 'wcBowl',length


def _inset_basin(parts,s):
    # Rectangular white opening, matching dark inner rim and two half-width
    # rear lines separated by the feed. Their side determines orientation.
    if not .52<s.h/s.w<.57 or not _matches(parts,('kl3','kl4'),s.x,s.y,s.w,s.h,.01):
        return False
    return all(_matches(parts,('kl1',),s.x+i*.263*s.w,s.y-s.h/2,.475*s.w,0,.012) for i in (-1,1))


def _vanity(parts,shape,depth):
    # Unit = measured countertop length. The two inset basins are about
    # one fifth of its length wide, with centres half a length apart.
    # A single centred basin is wider. The offset variant sits at 73%.
    if shape=='gl3' and .20<depth<.23:
        pair = [s for s in parts if s.shape=='gl4' and abs(abs(s.x)-.25)<.04 and
                .012<s.y<.044 and .185<s.w<.21 and _inset_basin(parts,s)]
        if (len(pair)==2 and abs(abs(pair[0].x-pair[1].x)-.5)<.018
                and abs(pair[0].y-pair[1].y)<.01 and abs(pair[0].w-pair[1].w)<.01):
            return 'vanityDouble',-depth/2
    if not _matches(parts,('gl1',),0,depth/2,1,0,.012):
        return
    if shape=='gl4' and .25<depth<.29:
        if (any(s.shape=='gl4' and .20<s.x<.25 and abs(s.y)<.02 and
                .32<s.w<.35 and _inset_basin(parts,s) for s in parts)
                and _matches(parts,('kl22',),.23,-.06,.036,.15,.018)):
            return 'vanityRight',-depth/2
        return
    if shape not in ('gl2','gl3') or not .28<depth<.41:
        return
    if not any(s.shape=='gl4' and abs(s.x)<.025 and abs(s.y)<.06 and
               .34<s.w<.39 and _inset_basin(parts,s) for s in parts):
        return
    # A full-length back strip can be shown separately from the top.
    # Retain the shorter observed depth when that strip runs into a wall.
    if depth>.35:
        back = next((s.y for s in parts if s.shape=='gl1' and abs(s.x)<.01 and
                     -.13<s.y<-.08 and abs(s.w-1)<.01 and s.h<.01),None)
        if back is None:
            return
        return 'vanitySingle',back
    return 'vanitySingle',-depth/2


def _read(paths):
    # Exporters sometimes draw the same edge twice. Repeated paths cannot
    # supply a second bowl, tap, cabinet or independent stroke.
    paths = list(dict.fromkeys(paths))
    index = _Index(paths)
    found = {}
    for p in paths:
        a,b = max(p.w,p.h),min(p.w,p.h)
        if not 6<b<=a<=190:
            continue
        if p.shape=='gl17' and 1.66<a/b<1.75:
            # One closed half-round plus a straight side. The missing
            # half-round shifts the overall centre by a quarter diameter.
            family,unit,shift,rot = 'tub',b,b/4,int(p.h>p.w)
        elif p.shape in ('kl14','kl18','kl19','kl22') and 1.34<a/b<1.66:
            family,unit,shift,rot = 'fixture',b,a/2,int(p.w>p.h)
        elif p.shape=='kl12' and .48<b/a<.52:
            family,unit,shift,rot = 'fixture',a,b/2,int(p.h>p.w)
        elif p.shape in ('gl2','gl3','gl4') and .19<b/a<.42:
            family,unit,shift,rot = 'vanity',a,0,int(p.h>p.w)
        else:
            continue
        for turn in (rot,rot+2):
            dx,dy = [(1,0),(0,1),(-1,0),(0,-1)][turn]
            if family=='fixture':
                dx,dy = -dy,dx
            origin = p.x+dx*shift,p.y+dy*shift
            near = index.near(origin,unit*(.7 if family=='vanity' else 1.8))
            parts = [_local(z,origin,turn,unit) for z in near]
            if family=='tub':
                end = _tub(parts)
                if not end:
                    continue
                obj = _box('bathTub',origin,turn,-a/2-shift,-b/2,end*unit,b/2)
            elif family=='fixture':
                bowl = _fixture(parts,p.shape,shift*2/unit)
                if not bowl:
                    continue
                kind,length = bowl
                obj = _box(kind,origin,turn,-unit/2,-length*unit,unit/2,0)
            else:
                vanity = _vanity(parts,p.shape,b/a)
                if not vanity:
                    continue
                kind,back = vanity
                obj = _box(kind,origin,turn,-a/2,back*unit,a/2,b/2)
            identity = obj['kind'],tuple((round(x,2),round(y,2)) for x,y in obj['ring'])
            found[identity] = obj
    return list(found.values())


def _interior(obj,index,profiles):
    """Optional independent evidence for a raster void INSIDE the fixture.

    Never use a fixture's outer rectangle as a floor repair. Emit only a
    traced inner contour. The viewer must check that the entire raster
    hole and the surrounding slab, room and wall geometry agree with it.
    """
    a,b,c,_ = obj['ring']
    length = dist(a,b)
    if not length:
        return
    turn = (0 if b[0]>a[0] else 2) if a[1]==b[1] else (1 if b[1]>a[1] else 3)
    mid = ((a[0]+b[0])/2,(a[1]+b[1])/2)
    if obj['kind']=='wcBowl':
        nose = tuple((x+y)/2 for x,y in zip(c,obj['ring'][3]))
        matches = []
        for path in index.near(nose,1.35*length):
            if path not in profiles:
                continue
            k,x,y,w,h = _local(path,nose,turn,length)
            if max(abs(x),abs(y+.65),abs(w-.96),abs(h-1.29))>.035:
                continue
            pts = profiles[path]
            area = sum(u*t-v*s for (u,v),(s,t) in zip(pts,pts[1:]+pts[:1]))/2
            if 1.02<abs(area)/length**2<1.12:
                matches.append(pts if area>0 else pts[::-1])
        if len(matches)==1:
            return matches[0]
    if obj['kind']!='vanitySingle':
        return
    parts = [_local(z,mid,turn,length) for z in index.near(mid,.6*length)]
    depth = dist(b,c)/length
    # Opaque white mask aligned with the full worktop, four dark edges of
    # the central cutout and a matching span on both sides of that opening.
    if not any(k=='mask' and abs(x)<.003 and abs(w-1)<.003 and
               abs(y+h/2-depth)<.004 and -.12<y-h/2<.004 for k,x,y,w,h in parts):
        return
    rails = [s for s in parts if s.shape=='kl1' and abs(s.x)<.004 and
             .34<s.w<.38 and s.h<.001 and .04<s.y<depth]
    if len(rails)!=2:
        return
    first,last = sorted(rails,key=lambda r:r.y)
    if abs(first.w-last.w)>.002 or not .144<last.y-first.y<.17:
        return
    for sign in (-1,1):
        if not any(k=='kl1' and abs(x-sign*first.w/2)<.003 and w<.001 and
                   y-h/2<=first.y+.001 and y+h/2>=last.y-.001 for k,x,y,w,h in parts):
            return
    half = first.w*length/2
    return _box('vanitySingle',mid,turn,-half,first.y*length,half,last.y*length)['ring']


def detect(page):
    profiles = {}
    paths = list(dict.fromkeys(_strokes(page,profiles)))
    objects = _read(paths)
    if objects:
        index = _Index(paths)
        for obj in objects:
            interior = _interior(obj,index,profiles)
            if interior:
                obj['interior'] = interior
    return objects
