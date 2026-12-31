"""Bathroom symbols measured from visible strokes. AB faces the plumbing."""
from math import isfinite

from detect_laundry import _Index, _box, _local, Stroke


def _strokes(page):
    for path in page.get_drawings():
        ink,items = path.get('color'),path['items']
        if path['type']!='s' or not ink or min(ink)<.61 or max(ink)>.73 or max(ink)-min(ink)>.04:
            continue
        if not 1<=len(items)<=18 or any(k[0]!='l' for k in items):
            continue
        r = path['rect']
        if not all(map(isfinite,r)) or not .35<=max(r.width,r.height)<=65:
            continue
        yield Stroke('l'*len(items),(r.x0+r.x1)/2,(r.y0+r.y1)/2,r.width,r.height)


def _bowl(parts):
    # Outer curved nose, inset U, parallel cheeks and paired flush lines.
    if not any(15<=len(k)<=17 and abs(x)<.03 and -.54<y<-.37 and
               .92<w<1.01 and 1.26<h<1.42 for k,x,y,w,h in parts):
        return
    cheeks = {x>0 for k,x,y,w,h in parts if k=='l' and .46<abs(x)<.53 and
              -.78<y<-.63 and w<.02 and .79<h<.92}
    flush = {round(y,3) for k,x,y,w,h in parts if k=='l' and abs(x)<.03 and
             -1.32<y<-1.08 and .92<w<1.04 and h<.02}
    if len(cheeks)==2 and len(flush)>=2:
        return 'wcBowl',.5,-1.45,.21


def _basin(parts):
    # Both returns, paired faucet stem strokes and a drain or a nested,
    # continuous basin outline. Neither a cabinet nor a hatch alone passes.
    sides = {x>0 for k,x,y,w,h in parts if k=='l' and .49<abs(x)<.58 and
             -.39<y<-.26 and .54<h<.68 and w<.02}
    taps = {x>0 for k,x,y,w,h in parts if k=='l' and .012<abs(x)<.04 and
            -.82<y<-.43 and .125<h<.27 and w<.01}
    if len(sides)!=2 or len(taps)!=2:
        return
    if any(6<=len(k)<=8 and abs(x)<.025 and -.58<y<-.48 and
           .11<w<.17 and .11<h<.17 for k,x,y,w,h in parts):
        return 'washBasin',.535,-.89,0
    for k,x,y,w,h in parts:
        if len(k)==15 and abs(x)<.025 and abs(y+h/2)<.01 and 1.09<w<1.17 and .6<h<.72:
            # The outer return sometimes includes the wall line. Use the
            # shorter measured side and stay inside its rounded corners.
            return 'washBasin',.56,-.64,0


def _read(paths):
    index = _Index(paths)
    found = {}
    for p in paths:
        d = max(p.w,p.h)
        if not 7<d<40:
            continue
        ratio = min(p.w,p.h)/d
        if len(p.shape)==13 and .36<ratio<.5:
            check = _bowl
        elif p.shape=='l' and ratio<.001:
            check = _basin
        else:
            continue
        origin = p.x,p.y
        q = int(p.h>p.w)
        nearby = index.near(origin,1.6*d)
        for turn in (q,q+2):
            symbol = check([_local(z,origin,turn,d) for z in nearby])
            if not symbol:
                continue
            kind,half,back,front = symbol
            key = kind,round(p.x,2),round(p.y,2)
            found[key] = _box(kind,origin,turn,-half*d,back*d,half*d,front*d)
    return list(found.values())


def _fragments(page):
    # Some exports explode each curved outline into separate black strokes.
    # Work from the same PDF coordinates, without treating solid fills as ink.
    for path in page.get_cdrawings():
        ink, items = path.get('color'), path['items']
        if (path['type']!='s' or not ink or max(ink)>.05 or
                not .16<path.get('width',0)<.31 or len(items)!=1 or items[0][0]!='l'):
            continue
        l,t,r,b = path['rect']
        if all(map(isfinite,(l,t,r,b))) and .25<max(r-l,b-t)<48:
            yield Stroke('l',(l+r)/2,(t+b)/2,r-l,b-t)


def _fragmented(paths):
    if len(paths)>120000:
        return []
    index = _Index(paths)
    found = {}
    budget = 2200000
    for p in paths:
        d = max(p.w,p.h)
        if not 14<d<43 or min(p.w,p.h)>.01:
            continue
        origin = p.x,p.y
        near = index.near(origin,1.52*d)
        budget -= len(near)
        if budget<0:
            return []
        for turn in (int(p.h>p.w),int(p.h>p.w)+2):
            parts = [_local(z,origin,turn,d) for z in near]
            # Require a parallel rear edge before evaluating both side
            # returns and the tangential line segments of the rounded nose.
            if any(abs(x)<.012 and .018<y<.045 and .96<w<1.01 and h<.01
                   for _,x,y,w,h in parts):
                sides = {x>0 for _,x,y,w,h in parts if .48<abs(x)<.54 and
                         .42<y<.52 and .81<h<.93 and w<.012}
                arc = {(round(x,2),round(y,2)) for _,x,y,w,h in parts
                       if .05<max(w,h)<.155 and y>.97 and
                       .46<(x*x+(y-.92)**2)**.5<.56}
                if (len(sides)==2 and len(arc)>=10 and
                        all(any(abs(x-u)<.086 for x,y in arc) for u in (-.46,-.27,0,.27,.46))):
                    found['wcBowl',round(p.x),round(p.y)] = _box(
                        'wcBowl',origin,turn,-.515*d,0,.515*d,d*(max(y for x,y in arc)+.006))
            # The counter front is continuous, the opposite end of the
            # internal basin is split symmetrically around the tap.
            if not any(abs(x)<.025 and -.76<y<-.68 and 1.05<w<1.14 and h<.012
                       for _,x,y,w,h in parts):
                continue
            outer = {x>0 for _,x,y,w,h in parts if .52<abs(x)<.6 and -.4<y<-.3 and .62<h<.71 and w<.01}
            inner = {x>0 for _,x,y,w,h in parts if .36<abs(x)<.42 and -.34<y<-.26 and .35<h<.43 and w<.01}
            split = {x>0 for _,x,y,w,h in parts if .155<abs(x)<.22 and -.57<y<-.5 and .30<w<.37 and h<.01}
            if len(outer)==len(inner)==len(split)==2:
                found['washBasin',round(p.x),round(p.y)] = _box(
                    'washBasin',origin,turn,-.56*d,-.72*d,.56*d,0)
    return list(found.values())


def detect(page):
    return _read(list(_strokes(page))) + _fragmented(list(_fragments(page)))
