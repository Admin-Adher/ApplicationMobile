"""Private sheet data is unnecessary for these vector symbol checks."""
import unittest

from detect_laundry import Stroke
from detect_wetroom import _read, _fragmented


def orient(p,turn):
    k,x,y,w,h = p
    for _ in range(turn):
        x,y,w,h = -y,x,h,w
    return Stroke(k,100+20*x,100+20*y,20*w,20*h)


def bowl():
    return [Stroke('l'*13,0,0,1,.42),Stroke('l'*16,0,-.47,.96,1.33),
            Stroke('l',-.5,-.7,0,.84),Stroke('l',.5,-.7,0,.84),
            Stroke('l',0,-1.23,1,0),Stroke('l',0,-1.26,1,0)]


def basin():
    return [Stroke('l',0,0,1,0),Stroke('l',-.53,-.32,0,.62),Stroke('l',.53,-.32,0,.62),
            Stroke('l',-.025,-.67,0,.19),Stroke('l',.025,-.67,0,.19),
            Stroke('l'*6,0,-.54,.14,.13)]


class WetRoomTest(unittest.TestCase):
    def test_plumbing_is_at_the_first_edge_in_all_views(self):
        for kind,symbol in [('wcBowl',bowl()),('washBasin',basin())]:
            for turn in range(4):
                paths = [orient(p,turn) for p in symbol]
                item, = _read(paths+paths)
                self.assertEqual(item['kind'],kind)
                (x,y),(u,v),_,(r,s) = item['ring']
                self.assertGreater((u-x)*(s-y)-(v-y)*(r-x),0)
                self.assertGreater([s-y,x-r,y-s,r-x][turn],0)

    def test_missing_strokes_do_not_create_fixtures(self):
        for paths in (bowl(),basin()):
            for i in range(len(paths)):
                self.assertEqual(_read([orient(p,1) for p in paths[:i]+paths[i+1:]]),[])

    def test_accessible_basin_requires_inset_profile_and_tap(self):
        paths = basin()[:-1]+[Stroke('l'*15,0,-.32,1.13,.64)]
        self.assertEqual(_read([orient(p,2) for p in paths])[0]['kind'],'washBasin')
        self.assertEqual(_read([orient(p,2) for p in paths[:3]+paths[-1:]]),[])

    def test_fragmented_curves_need_both_sides_and_rear_edge(self):
        from math import pi,cos,sin
        rim = [Stroke('l',.5*cos(j*pi/12),.92+.5*sin(j*pi/12),.08,.08) for j in range(13)]
        frame = [Stroke('l',0,0,1,0),Stroke('l',0,.03,.99,0),
                 Stroke('l',.51,.45,0,.85),Stroke('l',-.51,.45,0,.85)]
        for turn in range(4):
            strokes = [orient(p,turn) for p in frame+rim]
            self.assertEqual([x['kind'] for x in _fragmented(strokes)],['wcBowl'])
            for incomplete in [strokes[:4],strokes[1:],strokes[:3]+strokes[4:]]:
                self.assertEqual(_fragmented(incomplete),[])

    def test_fragmented_basin_needs_inner_and_outer_sides_with_split(self):
        paths = [Stroke('l',0,0,1,0),Stroke('l',0,-.72,1.1,0)]
        for sign in (-1,1):
            paths.extend([Stroke('l',sign*.55,-.35,0,.65),Stroke('l',sign*.39,-.3,0,.4),
                          Stroke('l',sign*.18,-.54,.33,0)])
        for turn in range(4):
            strokes = [orient(p,turn) for p in paths]
            self.assertEqual([x['kind'] for x in _fragmented(strokes)],['washBasin'])
            for j in range(len(paths)):
                self.assertEqual(_fragmented(strokes[:j]+strokes[j+1:]),[])
