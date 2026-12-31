"""Synthetic furniture paths. No PDF or plan-specific coordinates required."""
from math import cos, sin, pi, dist
import unittest

from detect_dining import detect


class Sheet:
    def __init__(self, round_top=True, angle=0, segments=2):
        self.paths = []
        self.angle = angle
        radius = 24 if round_top else 17
        if round_top:
            self.lines([(radius*cos(i*2*pi/31),radius*sin(i*2*pi/31)) for i in range(32)])
        else:
            corners = [self.place(x,y) for x in (-radius,radius) for y in (-radius,radius)]
            self.stroke([('qu',tuple(corners))]*2)
        self.lines([(3.4*cos(i*pi/6),3.4*sin(i*pi/6)) for i in range(9)])
        self.paths.append(self.paths[-1])  # overprinted centre detail
        rear = radius+16
        for half,offset in ((9,3.2),(8,0),(7.8,-.9)):
            self.lines([(half*(2*i/segments-1),rear+offset+(.5 if 0<i<segments else 0))
                        for i in range(segments+1)])
        self.lines([(-8,rear-5),(-9,rear-12),(-9.6,rear-19),
                    (9.6,rear-19),(9,rear-12),(8,rear-5)])

    def place(self,x,y):
        return 100+x*cos(self.angle)-y*sin(self.angle), 80+x*sin(self.angle)+y*cos(self.angle)

    def lines(self,points):
        line = [self.place(*p) for p in points]
        self.stroke([('l',a,b) for a,b in zip(line,line[1:])])

    def stroke(self,items):
        self.paths.append(dict(items=items, type='s', color=(.67,)*3, width=.24))

    def get_cdrawings(self):
        return reversed(self.paths)


class Refectory(Sheet):
    """Draw independent rounded tops and simplified side/seat/back strokes."""
    def __init__(self, angle):
        self.angle = angle
        self.paths = []

    def top(self, x, half):
        points = []
        radius = .6 if half<12 else 1.2
        for i,(u,v) in enumerate(((1,-1),(1,1),(-1,1),(-1,-1))):
            for step in range(7):
                angle = (i-1+step/6)*pi/2
                points.append((x+u*(half-radius)+radius*cos(angle),
                               v*(half-radius)+radius*sin(angle)))
        self.lines(points+points[:1])
        self.paths[-1]['width'] = .48

    def chair(self, x, edge):
        for curve in ([(-6,j) for j in range(13)], [(6,j) for j in range(13)],
                      [(j,10) for j in range(-3,4)],
                      [(j,13-j*j/25) for j in range(-5,6)]):
            self.lines([(x+u,edge+v) for u,v in curve])
            self.paths[-1]['color'] = (.83,)*3


class DiningTest(unittest.TestCase):
    def test_rotated_distinct_and_joined_tops(self):
        for angle in (0,pi/4,pi/2,1.9):
            page = Refectory(angle)
            page.top(0,12.8)
            page.chair(0,12.8)
            page.top(50,11.4)
            page.top(72.8,11.4)
            page.chair(50,11.4)
            page.chair(72.8,11.4)
            items = detect(page)
            self.assertCountEqual([o['kind'] for o in items],
                                  ['diningSquare','diningRect']+['diningChair']*3)
            for obj in items:
                a,b,c,d = obj['ring']
                if obj['kind']=='diningRect':
                    self.assertAlmostEqual(dist(a,b),45.6,places=3)
                    self.assertAlmostEqual(dist(b,c),22.8,places=3)
                elif obj['kind']=='diningChair':
                    self.assertAlmostEqual(c[0]-b[0],-13*sin(angle),places=3)
                    self.assertAlmostEqual(c[1]-b[1],13*cos(angle),places=3)

    def test_rounded_top_requires_each_seat_feature(self):
        for missing in range(5):
            page = Refectory(pi/4)
            page.top(0,12.8)
            page.chair(0,12.8)
            del page.paths[missing]
            self.assertEqual(detect(page),[])
        page = Refectory(0)
        page.top(0,11.4)
        page.chair(0,11.4)
        page.top(22.8,11.4)
        self.assertEqual(detect(page),[])

    def test_sizes_orientation_and_seat_under_top(self):
        for kind in ('diningRound','diningSquare'):
            for q in range(4):
                for segments in (2,3):
                    with self.subTest(kind=kind, q=q, segments=segments):
                        page = Sheet(kind=='diningRound',q*pi/2+.24,segments)
                        result = detect(page)
                        self.assertEqual([o['kind'] for o in result],[kind,'diningChair'])
                        table,seat = [obj['ring'] for obj in result]
                        for ring in (table,seat):
                            a,b,c,d = ring
                            self.assertGreater((b[0]-a[0])*(d[1]-a[1])-(b[1]-a[1])*(d[0]-a[0]),0)
                        center = page.place(0,0)
                        radius = dist(*table[:2])/2
                        def mid(a,b):
                            return ((a[0]+b[0])/2,(a[1]+b[1])/2)
                        self.assertLess(dist(center,mid(*seat[:2])),radius)
                        self.assertGreater(dist(center,mid(seat[0],seat[2])),radius)
                        self.assertLess(dist(mid(*seat[2:]),page.place(0,radius+19.7)),.001)

    def test_incomplete_or_ambiguous_evidence_is_skipped(self):
        for drop in ([0],[1,2],[3],[4],[5],[6]):
            page = Sheet()
            page.paths = [p for i,p in enumerate(page.paths) if i not in drop]
            self.assertEqual(detect(page),[])
        page = Sheet()
        page.paths.append(page.paths[-1])
        self.assertEqual(detect(page),[])
        page = Sheet()
        page.paths[0]['width'] = .7
        self.assertEqual(detect(page),[])


if __name__ == '__main__':
    unittest.main()
