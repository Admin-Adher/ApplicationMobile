"""Synthetic furniture paths. Tests run without a PDF or a drawing library."""
import math
import unittest

from detect_suite import Path, _read


def segment(a,b,shape='l'):
    return Path(shape,(a[0]+b[0])/2,(a[1]+b[1])/2,abs(a[0]-b[0]),abs(a[1]-b[1]),(a,b))


def circle(x,y,d):
    points = tuple((x+d/2*math.cos(i*math.pi/12),y+d/2*math.sin(i*math.pi/12)) for i in range(25))
    return Path('l'*24,x,y,d,d,points)


def terrace():
    outer = Path('frame',0,0,110,50)
    inner = Path('lll',0,-4,94,42,((-47,-25),(-47,17),(47,17),(47,-25)))
    slats = []
    for u in (-8.4,-4.2,0,4.2,8.4):
        for delta in (-.2,.2):
            x,y = 25+.8*(u+delta),-99+.6*(u+delta)
            slats.append(segment((x-8.4,y+11.2),(x+8.4,y-11.2)))
    return [outer,inner,*slats,circle(-20,-45,24),circle(-7,-117,26)]


def rotated(p):
    return Path(p.shape,-p.y,p.x,p.h,p.w,tuple((-y,x) for x,y in p.pts))


def bedside():
    paths = []
    for sign in (-1,1):
        x = sign*74
        paths.append(Path('white',x,0,48,20))
        paths.append(Path('line',x,10,48,0))
        for dx in (-12,-6,0,6,12):
            paths.append(Path('hatch',x+dx,0,20,20))
        for y in (5,-15):
            paths.append(Path('line',sign*23,y,40,0))
    return paths


def kinds(paths):
    return sorted(item['kind'] for item in _read(paths))


class SuiteTest(unittest.TestCase):
    def test_open_edges_and_slats_are_rotated_together(self):
        paths = terrace()
        initial = list(_read(paths))
        self.assertEqual(kinds(paths),['deckChair','deckSeat','roundStand','roundStand'])
        self.assertEqual(initial[0]['ring'][2:],[[55,25],[-55,25]])
        for _ in range(4):
            expected = [dict(kind=q['kind'],ring=[[-y,x] for x,y in q['ring']]) for q in initial]
            paths = [rotated(p) for p in paths]
            initial = list(_read(paths))
            self.assertEqual(initial[:2],expected[:2])
            for a,b in zip(initial[2:],expected[2:]):
                self.assertEqual(sorted(a['ring']),sorted(b['ring']))

    def test_circles_and_hatches_without_the_open_seat_are_rejected(self):
        paths = terrace()
        self.assertEqual(kinds(paths[1:]),[])
        self.assertEqual(kinds(paths[:1]+paths[2:]),[])
        self.assertEqual(kinds(paths[:2]+paths[6:]),['deckSeat','roundStand'])

    def test_non_circular_24_segment_symbol(self):
        paths = terrace()
        p = paths[-1]
        paths[-1] = p._replace(pts=p.pts[:4]+((p.x,p.y),)+p.pts[5:])
        self.assertEqual(kinds(paths),['deckChair','deckSeat','roundStand'])

    def test_pair_requires_hatching_two_tops_and_pillow_edges(self):
        paths = bedside()
        self.assertEqual(kinds(paths),['bedStand','bedStand'])
        self.assertEqual(kinds(paths[1:]),[])
        self.assertEqual(kinds(paths[:-1]),[])
        self.assertEqual(kinds([p for p in paths if p.shape!='hatch']),[])

    def test_round_table_next_to_two_connected_lounge_rails(self):
        paths = [circle(-20,30,20),segment((0,0),(0,72)),
                 Path('lll',40,36,0,72,((40,0),(40,12),(40,34),(40,72))),
                 segment((2,0),(38,0))]
        self.assertEqual(kinds(paths),['roundStand'])
        self.assertEqual(kinds(paths[:-1]),[])

    def test_padded_seat_requires_both_arms_seam_and_cushion_at_the_back(self):
        cushion = tuple((20+9*math.cos(i*math.pi/10),53+7*math.sin(i*math.pi/10))
                        for i in range(21))
        paths = [circle(-20,30,20),segment((0,0),(0,72)),
                 Path('lll',40,36,0,72,((40,72),(40,43),(40,12),(40,0))),
                 segment((2,0),(38,0)),segment((6,49),(6,65)),segment((34,49),(34,65)),
                 segment((9,68),(31,68)),Path('l'*20,20,53,18,14,cushion)]
        for i in range(4,8):
            self.assertEqual(kinds(paths[:i]+paths[i+1:]),['roundStand'])
        for sign in (-1,1):
            mirrored = [Path(p.shape,p.x,sign*p.y,p.w,p.h,tuple((x,sign*y) for x,y in p.pts))
                        for p in paths]
            stand,seat = list(_read(mirrored))
            self.assertEqual(stand['kind'],'roundStand')
            self.assertEqual(seat['kind'],'paddedSeat')
            a,b,c,d = seat['ring']
            self.assertEqual([a[1],b[1],c[1],d[1]],[0,0,72*sign,72*sign])
            self.assertGreater((b[0]-a[0])*(c[1]-b[1]),0)


if __name__ == '__main__':
    unittest.main()
