"""Vector evidence for access to a compact group of sanitary rooms.

Export only the jamb envelope in PDF points. Existing walls, doors and
fittings must be checked separately against the approved room geometry.
"""
from math import dist, hypot

from detect_closet import _frames as _closet_frames
from detect_wet_frames import _dark, _read


def _arc(items):
    if not (8 <= len(items) <= 16 and all(k[0] == 'l' for k in items)):
        return None
    pts = [k[1] for k in items] + [items[-1][2]]
    (x, tip), (end, y) = pts[0], pts[-1]
    dx, dy = end-x, tip-y
    if not (22 < abs(dx) < 60 and .93 < abs(dy/dx) < 1.07):
        return None
    for (_, a, b), following in zip(items, pts[1:]):
        if (dist(b, following) > .02 or (b[0]-a[0])*dx <= 0 or (b[1]-a[1])*dy >= 0
                or abs(hypot((a[0]-x)/dx, (a[1]-y)/dy)-1) > .023
                or not 1.2 < dist(a,b)*len(items)/abs(dx) < 1.9):
            return None
    return tuple(round(v, 2) for v in (x, tip, end, y))


def _strokes(paths):
    arcs, horiz, vert = [], set(), set()
    for path in paths:
        if not _dark(path, .3):
            continue
        pen, items = round(path['width'], 2), path['items']
        if pen < .48 and (arc := _arc(items)):
            arcs.append(arc)
        for k in items:
            if k[0] == 'l':
                (x,y), (u,v) = k[1:3]
                if abs(x-u) < .02:
                    vert.add((round(x,2), round(min(y,v),2), round(max(y,v),2), pen))
                elif abs(y-v) < .02:
                    horiz.add((round(y,2), round(min(x,u),2), round(max(x,u),2), pen))
            elif k[0] in ('re', 'qu'):
                if k[0] == 're':
                    x,y,u,v = (round(n,2) for n in k[1])
                else:
                    corners = {(round(i,2),round(j,2)) for i,j in k[1]}
                    x,y = min(corners)
                    u,v = max(corners)
                    if corners != {(x,y),(x,v),(u,y),(u,v)}:
                        continue
                horiz.update(((y,x,u,pen),(v,x,u,pen)))
                vert.update(((x,y,v,pen),(u,y,v,pen)))
    return arcs, horiz, vert


def _swing(arc, horiz, vert, frames):
    # A true quarter swing has a radial stroke, a thin double line in
    # closed position, and two independent jamb caps outside its ends.
    x, tip, end, y = arc
    l,r = sorted((x,end))
    radius, side = r-l, 1 if tip > y else -1
    if not any(w < .48 and a == x and abs(t-min(y,tip))+abs(b-max(y,tip)) < .6
               for a,t,b,w in vert):
        return
    edges = [s for s,i,j,w in horiz if .48 < w < .72 and i == l and j == r and abs(y-s)<1.2]
    if y not in edges or len(edges) != 2 or not any(.25 < (y-s)*side < 1.2 for s in edges):
        return
    caps = [(i,t,b) for i,t,b,w in vert if w > .72 and .065*radius < b-t < .14*radius
            and abs(y-(t if side > 0 else b)) < .25 and l-1.4 < i < r+1.4]
    if len(caps) != 2:
        return
    (left,top,bottom), (right,a,b) = sorted(caps)
    if not (.15 < l-left and .15 < right-r and (a,b) == (top,bottom)):
        return
    if any(w > .72 and top-.3 <= s <= bottom+.3 and min(r,j)-max(l,i) > 1
           for s,i,j,w in horiz):
        return
    # The complete sanitary tag must be just beyond the swing.
    tags = [shower for (i,t,j,b), shower in frames if abs(i+j-l-r)<.45*radius
            and .96*radius < side*((t+b)/2-y) < 1.45*radius]
    if len(tags) == 1:
        return [2 if side > 0 else 1, left, top, right, bottom], tags[0]


def _pockets(horiz, vert, upper, lower):
    # Require the paired sides of the leaf, its top edge extending into
    # a split jamb, two pocket guides, and the short pin in the catch.
    cx = (upper[1]+upper[3])/2
    radius = upper[3]-upper[1]
    thick = {(s,i,j) for s,i,j,w in horiz if w > .72 and abs((i+j)/2-cx)<1.2*radius
             and upper[4]<s<lower[2] and .06*radius < j-i < .16*radius}
    if len(thick) > 64:
        return
    for top,l,p in thick:
        for t,q,r in thick:
            if not (t == top and .075*radius < q-p < .125*radius and
                    .24*radius < r-l < .34*radius and abs(l+r-p-q)<.15 and
                    .68*radius < abs((p+q)/2-cx) < 1.05*radius):
                continue
            rails = {(x,a,b) for x,a,b,w in vert if w<.48 and p<=x<=q and b<=lower[2]}
            if len(rails)>128:
                continue
            for i,a,b in rails:
                j = round(p+q-i,2)
                if not (.3 < i-p < 1 and (j,a,b) in rails and .1*radius < top-a < .22*radius
                        and 1.02*radius < b-a < 1.23*radius
                        and any(s == a and u == i and v == j and w<.48 for s,u,v,w in horiz)):
                    continue
                if not all(any(x==k and end==top and .24*radius < end-start < .38*radius
                               for x,start,end in rails) for k in (p,q)):
                    continue
                stops = [(z,u,v) for z,left,u in thick for end,v,right in thick if left==l and
                         right==r and z==end and .14*radius<z-b<.25*radius and i<u<v<j
                         and abs(u+v-p-q)<.2 and .025*radius<v-u<.055*radius]
                if len(stops) != 1:
                    continue
                bottom,u,v = stops[0]
                if not any(s>bottom and s-bottom<.04*radius and abs(left-u)+abs(right-v)<.18 and w<.48
                           and (left,bottom,s) in rails and (right,bottom,s) in rails
                           for s,left,right,w in horiz):
                    continue
                if not any(w>.72 and l<=x<=r and min(end,bottom)-max(start,top)>1
                           for x,start,end,w in vert):
                    yield [3,l,top,r,bottom]


def _entrances(paths, words, arcs, horiz, vert):
    """Two mirrored leaves, both facing the same labelled corridor."""
    halls = [((l+r)/2,(t+b)/2) for l,t,r,b,label,*_ in words
             if label.upper() in ('PASILLO','CORRIDOR','COULOIR')]
    if not halls:
        return []
    frames = list(_closet_frames(paths, words))
    if not 2 <= len(frames) <= 24:
        return []
    found = []
    for x,tip,end,y in arcs:
        l,r = sorted((x,end))
        radius = r-l
        if not (32<radius<65 and abs(tip-y-radius)<.25 and
                sum(abs(a+c-l-r)<.55*radius and 1.1*radius<t-y<1.45*radius
                    for a,t,c,_ in frames)==1):
            continue
        if not any(w<.48 and i==x and t==y and b==tip for i,t,b,w in vert):
            continue
        # A stepped reveal outside each end. The inner return is
        # shorter than the outer one, and neither crosses the swing.
        caps = [(i,b) for i,t,b,w in vert if w>.72 and t==y and .09*radius<b-y<.13*radius
                and (.3<l-i<1.5 or .3<i-r<1.5)]
        if len(caps)!=2:
            continue
        (a,bottom),(c,b) = sorted(caps)
        if not (a<l<r<c and b==bottom and all(any(w>.72 and t==y and
                .06*radius<b-y<.09*radius and .5<sign*(i-edge)<2.4
                for i,t,b,w in vert) for edge,sign in ((a,-1),(c,1)))):
            continue
        back = [s for s,i,j,w in horiz if .5<w<.72 and .04*radius<y-s<.08*radius
                and .3<i-l<1.2 and .3<r-j<1.2]
        front = sorted((i,j) for s,i,j,w in horiz if .5<w<.72 and s==y and l<=i<j<=r)
        if (len(back)!=1 or not 1<=len(front)<=2 or front[0][0]!=l or front[-1][1]!=r or
                len(front)==2 and not 0<front[1][0]-front[0][1]<.1*radius):
            continue
        if any(w>.72 and back[0]<=s<=bottom and min(r,j)-max(l,i)>1 for s,i,j,w in horiz):
            continue
        found.append(([4,l,back[0],r,bottom],x==l,a,c))
    pairs = []
    for left,hinge,_,u in found:
        for right,other,v,_ in found:
            radius = left[3]-left[1]
            if not (hinge and not other and left[2::2]==right[2::2] and
                    abs(right[3]-right[1]-radius)<.25 and 1.4*radius<v-u<2.1*radius):
                continue
            if (sum(abs(i-(u+v)/2)<.3*radius and .8*radius<left[2]-s<2*radius
                    for i,s in halls)==1 and
                    sum(w>.72 and i==u and j==v and left[2]<s<left[4]
                        for s,i,j,w in horiz)>=2):
                pairs.append([left,right])
    return pairs[0] if len(pairs)==1 else []


def detect(page):
    """[type, left, top, right, bottom] in PDF points, with the origin at top left.

    1 = swings up, 2 = swings down, 3 = slides into a pocket above,
    4 = paired closet entrances at the end of the list.
    Require two opposite, separately marked doors around a bathroom label.
    """
    paths, frames = _read(page)
    if len(frames) < 2:
        return []
    arcs, horiz, vert = _strokes(paths)
    if len(arcs)>64 or len(horiz)+len(vert)>45000:
        return []
    swings = [s for a in arcs if (s := _swing(a,horiz,vert,frames))]
    result = []
    words = page.get_text('words')
    for l,t,r,b,label,*_ in words:
        if label.upper().rstrip('.') not in ('S.S', 'BATHROOM', 'BAÑO'):
            continue
        matches = [(s,shower) for s,shower in swings if
                   abs(s[1]+s[3]-l-r) < .9*(s[3]-s[1]) and
                   .65*(s[3]-s[1]) < (t+b-s[2]-s[4])*(1.5-s[0]) < 1.65*(s[3]-s[1])]
        if len(matches) != 2:
            continue
        (up,first), (down,second) = sorted(matches)
        if (up[0]!=1 or down[0]!=2 or first==second or
                abs(up[1]-down[1])+abs(up[3]-down[3]) > .6):
            continue
        result.extend((up,down))
        pockets = list(_pockets(horiz,vert,up,down))
        if len(pockets)==1:
            result.extend(pockets)
        if len(result)>32:
            return []
    if result and len(result)<=30:
        result.extend(_entrances(paths,words,arcs,horiz,vert))
    return result if len(set(map(tuple,result)))==len(result) else []
