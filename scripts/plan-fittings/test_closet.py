"""Generated cabinet strips and reference frames. No drawing files needed."""
import unittest

from detect_closet import _frames, _read, _along_front
from detect_laundry import Stroke


def row():
    # Two square end stops, three sides, two thin back panels,
    # offset sliding fronts and their respective pulls.
    return [
        Stroke('darkStop',0,0,1,1),Stroke('darkStop',64,0,1,1),
        Stroke('dark',.85,-9.6,.7,21.5),Stroke('dark',32,-9.6,.7,21.5),
        Stroke('dark',63.15,-9.6,.7,21.5),
        Stroke('dark',16.425,-19.5,30.45,.32),Stroke('dark',47.575,-19.5,30.45,.32),
        Stroke('dark',16.425,1.5,31.85,.7),Stroke('dark',47.575,2.5,31.85,.7),
        Stroke('pull',.85,2,.7,1.4),Stroke('pull',63.15,3,.7,1.4),
    ]


def placed(parts,q,scale=1.5,offset=0):
    out = []
    for k,x,y,w,h in parts:
        for _ in range(q):
            x,y,w,h = -y,x,h,w
        out.append(Stroke(k,x*scale+250+offset,y*scale+250,w*scale,h*scale))
    return out


class ClosetTest(unittest.TestCase):
    def test_backs_and_shared_sides_rotate_together(self):
        for turn in range(4):
            for size in (1,1.7,2.5):
                parts = placed(row(),turn,size)
                first,second = _read(parts+parts[::-1])
                self.assertEqual(first['bank'],second['bank'])
                self.assertEqual(first['ring'][1],second['ring'][0])
                for item in (first,second):
                    self.assertEqual(item['kind'],'closetBay')
                    a,b,_,d = item['ring']
                    x,y = d[0]-a[0],d[1]-a[1]
                    self.assertGreater((b[0]-a[0])*y-(b[1]-a[1])*x,0)
                    self.assertGreater([y,-x,-y,x][turn],0)

    def test_missing_part_rejects_the_entire_row(self):
        for i in range(len(row())):
            with self.subTest(missing=i):
                self.assertEqual(_read(row()[:i]+row()[i+1:]),[])

    def test_independent_rows_do_not_supply_each_other_with_evidence(self):
        a,b = placed(row(),1),placed(row(),3,offset=130)
        self.assertEqual(len({p['bank'] for p in _read(a+b)}),2)
        self.assertEqual(len(_read(a+b[:-1])),2)
        flat = row()
        flat[8] = flat[8]._replace(y=1.5)
        self.assertEqual(_read(flat),[])
        repeated = row()
        repeated[-1] = repeated[-2]
        self.assertEqual(_read(repeated),[])

    def test_title_requires_an_isolated_mask_and_is_only_near_a_front(self):
        rect = (100,110,140,120)
        edges = [(100,110),(140,110),(100,120),(140,120)]
        line = dict(type='s',rect=rect,color=(0,0,0),width=.9,items=[('qu',edges)])
        mask = dict(type='f',rect=rect,fill=(1,1,1),fill_opacity=1,items=[('re',rect)])
        words = [(102,101,138,109,'DRESSING'),(113,111,127,119,'B42')]
        paths = [line,mask,line]
        self.assertEqual(list(_frames(paths,words)),[list(rect)])
        self.assertEqual(list(_frames(paths,words[1:])),[])
        self.assertEqual(list(_frames([line,mask],words)),[])
        wall = dict(line,rect=(70,110,185,110),items=[('l',(70,110),(185,110))])
        self.assertEqual(list(_frames(paths+[wall],words)),[])
        self.assertTrue(_along_front(rect,[[105,75],[135,75],[135,110],[105,110]]))
        self.assertFalse(_along_front(rect,[[105,110],[135,110],[135,145],[105,145]]))
