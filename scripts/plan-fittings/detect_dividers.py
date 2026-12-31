"""Conservative partition candidates from native PDF strokes. Read-only."""
from math import hypot
from collections import defaultdict

def _dividers(paths):
    black=[p for p in paths if p['type']=='s' and p.get('color') and max(p['color'])<.15 and
           p.get('width') and p['width']>.35 and not (p.get('dashes') or '').strip().strip('[]0 .')]
    singles=[(a,b,p['width']) for p in black for item in p['items'] if item[0]=='l' for a,b in [item[1:3]]]
    # Bound total segment comparisons on very dense pages.
    budget=2000000
    for path in black:
        items=path['items']
        if not (3<=len(items)<=8 and all(e[0]=='l' for e in items)):
            continue
        if any(hypot(a[2].x-b[1].x,a[2].y-b[1].y)>.02 for a,b in zip(items,items[1:])):
            continue
        _,p,a=items[0]
        _,b,z=items[-1]
        width=hypot(a.x-b.x,a.y-b.y)
        length=hypot(p.x-a.x,p.y-a.y)
        weight=path['width']
        if not (weight>=.7 and 2.4*weight<width<8*weight and 15*width<length<150*width):
            continue
        X,Y=(a.x+b.x)/2,(a.y+b.y)/2
        ux,uy=(b.x-a.x)/width,(b.y-a.y)/width
        vx,vy=(p.x-a.x)/length,(p.y-a.y)/length
        if abs(ux*vx+uy*vy)>.0001 or abs(uy)>.0001:
            continue
        def uv(q):
            x,y=q.x-X,q.y-Y
            return x*ux+y*uy,x*vx+y*vy
        h=width/2
        if abs(uv(z)[0]-h)>.02 or abs(uv(z)[1]-length)>.02:
            continue
        if any(abs(uv(q)[1])>.02 or abs(uv(q)[0])>h+.02 for item in items[1:-1] for q in item[1:]):
            continue
        budget-=len(singles)
        if budget<0:
            return
        # Independently drawn interior rim, both full faces and free cap.
        faces=defaultdict(set)
        caps=set()
        foot=set()
        for start,end,pen in singles:
            x,y=uv(start);u,v=uv(end)
            if abs(x-u)<.02 and abs(max(y,v)-length)<.05 and .05*width<h-abs(x)<.23*width:
                inset=h-abs(x)
                if abs(min(y,v)-inset)<.04 and .4*weight<pen<.9*weight:
                    faces[round(inset,2),round(pen,2)].add(x>0)
            if abs(y-v)<.02 and .05*width<y<.23*width and abs(x+u)<.04 and abs(abs(x)-h+y)<.04:
                caps.add((round(y,2),round(pen,2)))
            if abs(y-v)<.02 and length-.1<y<length+width and pen>=weight-.05:
                if abs(min(x,u)-h)<.04 and max(x,u)>8*width:foot.add(1)
                if abs(max(x,u)+h)<.04 and min(x,u)<-8*width:foot.add(-1)
        if len(foot)!=2 or not any(len(faces[key])==2 for key in caps):
            continue
        yield [round(n,3) for n in (X,Y,Y+vy*length,width)]


def find_dividers(page):
    """Vertical double-faced U outlines in unrotated PDF points.

    Return [axis x, free end y, abutting end y, thickness]. The caller must
    separately check the host wall, supported floor, room and obstructions.
    """
    candidates=list(_dividers(page.get_drawings()))
    return candidates if len(candidates)<=24 else []
