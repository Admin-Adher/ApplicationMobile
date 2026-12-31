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


def detect(page):
    return _read(list(_strokes(page)))
