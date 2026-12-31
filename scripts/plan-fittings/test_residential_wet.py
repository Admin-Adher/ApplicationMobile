"""Synthetic linework only. Rotate and rescale every furniture family."""
import json
import math
import unittest

from detect_laundry import _Index, Stroke
from detect_residential_wet import _closed, _interior, _read


def transformed(paths,turn,scale):
    result = []
    for k,x,y,w,h in paths:
        for _ in range(turn):
            x,y,w,h = -y,x,h,w
        result.append(Stroke(k,200+x*scale,200+y*scale,w*scale,h*scale))
    return result


def tub():
    return [
        Stroke('gl17',-.25,0,1.7,1),Stroke('gl12',.85,-.08,.5,.84),
        Stroke('gl15',-.8,0,.4,.82),Stroke('gl8',0,0,.06,.06),
        Stroke('gl1',0,-.41,1.2,0),Stroke('gl1',0,.41,1.2,0),
        Stroke('kl1',.9,.34,.15,.15),Stroke('kl1',.93,.31,.15,.15),
        Stroke('kl11',1.03,.42,.1,.1)
    ]


def hinges():
    return [Stroke('kl1',i/3,-1.2,.27,0) for i in (-1,1)]+[Stroke('kq1',0,-1.56,.7,.04)]


def pan():
    return hinges()+[Stroke('kl18',0,-.79,1,1.58),Stroke('kl55',0,-.65,.96,1.3)]


def segmented():
    return hinges()+[Stroke('kl12',0,-.25,1,.5),Stroke('kl12',0,-.25,.96,.49),
                     Stroke('kl1',-.5,-1.03,0,1.07),Stroke('kl1',.5,-1.03,0,1.07)]


def tapped():
    return [Stroke('kl22',0,-.79,1,1.58),Stroke('kl8',0,-.94,.13,.13),
            Stroke('kl9',0,-.325,.71,.35),Stroke('kl6',0,-1.37,.12,.073),
            Stroke('kl5',-.2,-.95,.31,.35),Stroke('kl5',.2,-.95,.31,.35)]


def cutout(x,y,w):
    return [Stroke('gl4',x,y,w,.54*w),Stroke('kl3',x,y,w,.54*w),
            Stroke('kl1',x-.26*w,y-.27*w,.48*w,0),Stroke('kl1',x+.26*w,y-.27*w,.48*w,0)]


def twin():
    return [Stroke('gl3',0,0,1,.22)]+cutout(-.25,.03,.2)+cutout(.25,.03,.2)


def single():
    return [Stroke('gl2',0,0,1,.30),Stroke('gl1',0,.15,1,0)]+cutout(0,0,.36)


def offset():
    return [Stroke('gl4',0,0,1,.27),Stroke('gl1',0,.135,1,0),
            Stroke('kl22',.23,-.06,.036,.15)]+cutout(.23,0,.33)


FAMILIES = [('bathTub',tub),('wcBowl',pan),('wcBowl',segmented),('bidetBowl',tapped),
            ('vanityDouble',twin),('vanitySingle',single),('vanityRight',offset)]


class ResidentialWetTest(unittest.TestCase):
    def test_quarter_turns_keep_the_plumbing_side_and_do_not_duplicate(self):
        for kind,symbol in FAMILIES:
            for turn in range(4):
                for scale in (35,60):
                    with self.subTest(kind=kind,turn=turn,scale=scale):
                        paths = transformed(symbol(),turn,scale)
                        item, = _read(paths+paths[::-1])
                        self.assertEqual(item['kind'],kind)
                        a,b,c,d = item['ring']
                        self.assertGreater((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]),0)
                        facing = (d[1]-a[1],a[0]-d[0],a[1]-d[1],d[0]-a[0])
                        self.assertGreater(facing[turn],0)
                        if kind=='bathTub':
                            x,y = 1.1,.5
                            for _ in range(turn):
                                x,y = -y,x
                            self.assertEqual(c,[200+scale*x,200+scale*y])

    def test_each_component_must_be_supported(self):
        for kind,symbol in FAMILIES:
            paths = transformed(symbol(),1,50)
            for i in range(len(paths)):
                with self.subTest(kind=kind,missing=i):
                    self.assertEqual(_read(paths[:i]+paths[i+1:]),[])

    def test_one_opening_cannot_form_a_pair(self):
        frame = [Stroke('gl3',0,0,1,.22)]
        paths = frame+cutout(-.25,.03,.2)*2
        self.assertEqual(_read(transformed(paths,0,55)),[])

    def test_distinct_oval_symbols_with_the_same_outer_dimensions(self):
        wc = transformed(pan(),0,30)
        other = [p._replace(x=p.x+50) for p in transformed(tapped(),0,30)]
        items = _read(wc+other)
        self.assertEqual([o['kind'] for o in items],['wcBowl','bidetBowl'])
        self.assertEqual(items[0]['ring'][0][1],items[1]['ring'][0][1])

    def test_only_a_complete_continuous_inner_pan_profile_is_forwarded(self):
        scale = 45
        pan_item, = _read(transformed(pan(),0,scale))
        arc = [(0.47*math.cos(i*math.pi/26),-.47+.47*math.sin(i*math.pi/26)) for i in range(26)]
        left = [(-.47,-.47-.8*i/9) for i in range(9)]
        rear = [(-.47+.94*i/8,-1.27) for i in range(8)]
        right = [(.47,-1.27+.8*i/9) for i in range(9)]
        pts = [(200+scale*x,200+scale*y) for x,y in arc+left+rear+right]
        items = [('l',a,b) for a,b in zip(pts,pts[1:]+pts[:1])]
        profile = _closed(items)
        self.assertIsNone(_closed(items[:-1]))
        self.assertIsNone(_closed(items[:3]+items[4:]))
        p, = transformed([Stroke('kl52',0,-.635,.94,1.27)],0,scale)
        result = _interior(pan_item,_Index([p]),{p:profile})
        self.assertEqual(len(result),52)
        self.assertEqual(json.loads(json.dumps(result,allow_nan=False)),result)
        self.assertIsNone(_interior(pan_item,_Index([p]),{}))

    def test_vanity_void_requires_mask_and_all_four_inner_edges(self):
        rim = [Stroke('mask',0,0,1,.3),Stroke('kl1',0,-.07,.36,0),Stroke('kl1',0,.09,.36,0),
               Stroke('kl1',-.18,0,0,.2),Stroke('kl1',.18,0,0,.2)]
        for turn in range(4):
            item, = _read(transformed(single(),turn,50))
            edges = transformed(rim,turn,50)
            result = _interior(item,_Index(edges),{})
            self.assertEqual(len(result),4)
            self.assertEqual(json.loads(json.dumps(result,allow_nan=False)),result)
            for i in range(len(edges)):
                self.assertIsNone(_interior(item,_Index(edges[:i]+edges[i+1:]),{}))
