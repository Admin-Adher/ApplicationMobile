"""Synthetic shower evidence with independently removable fixture parts."""
from math import cos, sin, pi
import unittest

from detect_shower import detect


class Plan:
    def __init__(self, rotation=0):
        self.rotation = rotation
        self.labels = [(90,75,110,85,'DUCHA')]
        self.parts = []
        # Two opposite arcs, plus a small central arc.
        for start in (-80,100):
            self.arc(0,0,5.8,start,90,4)
        self.arc(0,0,1.5,0,170,5)
        for x in (-5.75,5.75):
            points = [self.place(x+i,-31+j) for j in (-.15,.15) for i in (-1.7,1.7)]
            self.add([('qu',tuple(points))])
        for n in (5,7):
            self.line([(10*i/n-5,-30+n/4+2.4*sin(i*pi/n)) for i in range(n+1)])
        self.arc(6,-24,.75,0,360,36)

    def place(self,x,y):
        for _ in range(self.rotation):
            x,y = -y,x
        return 100+x,80+y

    def add(self,items):
        self.parts.append(dict(items=items,type='s',color=(0,0,0),width=.24))

    def line(self,points):
        p = [self.place(x,y) for x,y in points]
        self.add([('l',a,b) for a,b in zip(p,p[1:])])

    def arc(self,x,y,r,start,span,n):
        angles = [(start+span*i/n)*pi/180 for i in range(n+1)]
        self.line([(x+r*cos(a),y+r*sin(a)) for a in angles])

    def get_text(self,mode):
        return self.labels

    def get_cdrawings(self):
        return reversed(self.parts)


class ShowerTest(unittest.TestCase):
    def test_control_side_and_mark_in_four_orientations(self):
        for turn in range(4):
            p = Plan(turn)
            # Unrelated door, partition and tracks must not enlarge the fitting.
            p.arc(30,0,30,0,90,11)
            for x in (20,22,25):
                p.line([(x,-50),(x,50)])
            result = detect(p)
            self.assertEqual(len(result),1)
            self.assertEqual(result[0]['kind'],'shower')
            a,b,c,d = result[0]['ring']
            self.assertGreater((b[0]-a[0])*(d[1]-a[1])-(b[1]-a[1])*(d[0]-a[0]),0)
            for i in range(2):
                self.assertAlmostEqual((a[i]+b[i])/2,p.place(0,-30.61)[i])
                self.assertAlmostEqual((a[i]+c[i])/2,p.place(0,0)[i])

    def test_missing_stroke_or_label_is_rejected(self):
        for i in range(len(Plan().parts)):
            p = Plan()
            del p.parts[i]
            self.assertEqual(detect(p),[])
        p = Plan()
        p.labels = [(90,75,110,85,'TERRACE')]
        self.assertEqual(detect(p),[])
        p = Plan()
        p.parts.clear()
        p.arc(0,0,30,0,90,11)
        self.assertEqual(detect(p),[])

    def test_ambiguous_evidence_is_rejected(self):
        p = Plan()
        p.parts.append(p.parts[-1])
        self.assertEqual(detect(p),[])
        p = Plan()
        p.labels.append((110,90,120,100,'SHOWER'))
        self.assertEqual(detect(p),[])


if __name__ == '__main__':
    unittest.main()
