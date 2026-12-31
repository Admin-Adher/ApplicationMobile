"""Small synthetic wet-room stack. All dimensions in page points."""
import math
import unittest

from detect_wet_access import detect


class Page:
    rotation = 0

    def __init__(self):
        self.words = [(90,111,110,119,'S.S')]
        self.paths = []
        for y, side, name in [(70,-1,'WC'),(160,1,'SHOWER')]:
            t = y+side*47-5
            rect = (80,t,120,t+10)
            self.words.extend([(90,t-9,110,t-.1,name),(94,t+1,106,t+9,'Q00')])
            self.quad(rect,1)
            self.paths.append({'type':'f', 'rect':rect, 'items':[('re',rect,1)], 'fill':(1,1,1)})
            self.quad(rect,1)
            self.stroke([(81+38*math.sin(i*math.pi/20), y+side*38*math.cos(i*math.pi/20))
                         for i in range(11)])
            self.line(81,y,81,y+side*38)
            if side < 0:
                self.quad((81,y,119,y+.5),.6)
            else:
                self.line(81,y,119,y,.6)
                self.line(81,y-.5,119,y-.5,.6)
            for x in (80.5,119.5):
                self.line(x,y,x,y+side*4,1)
        self.start = len(self.paths)
        for y,gap in [(92,2),(137,.7)]:
            self.line(60.5,y,66-gap,y,1)
            self.line(66+gap,y,71.5,y,1)
        for x in (64,68):
            self.line(x,80,x,92)
        self.stroke([(64.6,129),(64.6,85),(67.4,85),(67.4,129)])
        self.stroke([(65.3,137),(65.3,138),(66.7,138),(66.7,137)])

    def stroke(self, pt, pen=.36):
        xx,yy = zip(*pt)
        self.paths.append({'type':'s','color':(0,0,0),'width':pen,
                           'items':[('l',p,q) for p,q in zip(pt,pt[1:])],
                           'rect':(min(xx),min(yy),max(xx),max(yy))})

    def line(self,x,y,r,b,pen=.36):
        self.stroke([(x,y),(r,b)],pen)

    def quad(self,rect,pen):
        x,y,r,b = rect
        self.paths.append({'type':'s','color':(0,0,0),'width':pen,'rect':rect,
                           'items':[('qu',((x,y),(r,y),(x,b),(r,b)))]})

    def get_cdrawings(self):
        return self.paths

    def get_text(self,mode):
        assert mode == 'words'
        return self.words


def entrances():
    page = Page()
    page.words.append((264,20,296,28,'CORRIDOR'))
    page.begin = len(page.paths)
    for l,sign in [(200,1),(320,-1)]:
        page.words.extend([(l+3,130,l+37,138.9,'CLOSET'),(l+12,141,l+28,148,'W08')])
        rect = (l,139,l+40,149)
        page.quad(rect,1)
        page.paths.append({'type':'f', 'rect':rect, 'items':[('re',rect,1)],
                           'fill':(1,1,1), 'fill_opacity':1})
        page.quad(rect,1)
        x = l if sign==1 else l+40
        page.stroke([(x+sign*40*math.sin(i*math.pi/20),90+40*math.cos(i*math.pi/20))
                     for i in range(11)])
        page.line(x,90,x,130)
        page.line(l,90,l+40,90,.6)
        page.line(l+.5,87.6,l+39.5,87.6,.6)
        for side in (-1,1):
            page.line(l+20+21*side,90,l+20+21*side,94.4,1)
            page.line(l+20+22*side,90,l+20+22*side,93.2,1)
    for y in (88,89):
        page.line(241,y,319,y,1)
    return page


class AccessTest(unittest.TestCase):
    def test_jambs(self):
        self.assertEqual(detect(Page()), [[1,80.5,66,119.5,70],[2,80.5,160,119.5,164],
                                         [3,60.5,92,71.5,137]])

    def test_requires_full_evidence_for_each_group_and_slider(self):
        for i in range(len(Page().paths)):
            page = Page()
            page.paths.pop(i)
            with self.subTest(path=i):
                self.assertEqual(len(detect(page)), 0 if i<page.start else 2)

    def test_crossing_actual_walls(self):
        page = Page()
        page.line(65,64,65,161,1)
        self.assertEqual(len(detect(page)),2)
        page.line(65,68,124,68,1)
        self.assertEqual(detect(page),[])

    def test_requires_both_entrances_and_all_reveals(self):
        page = entrances()
        baseline = detect(Page())
        self.assertEqual(detect(page),baseline+[[4,200,87.6,240,94.4],[4,320,87.6,360,94.4]])
        for i in range(page.begin,len(page.paths)):
            partial = entrances()
            partial.paths.pop(i)
            with self.subTest(path=i):
                self.assertEqual(detect(partial),baseline)
        for i in range(len(page.words)-5,len(page.words)):
            partial = entrances()
            partial.words.pop(i)
            self.assertEqual(detect(partial),baseline)
        page.line(320,90,360,90,1)
        self.assertEqual(detect(page),baseline)

    def test_ambiguous_evidence(self):
        page = Page()
        page.words.append(page.words[0])
        self.assertEqual(detect(page),[])
        page.words = page.words[1:-1]
        self.assertEqual(detect(page),[])
        page = Page()
        page.paths.append(page.paths[3])
        self.assertEqual(detect(page),[])
        page = Page()
        page.paths[3]['items'][4] = ('l',(81,70),(82,71))
        self.assertEqual(detect(page),[])
        page = Page()
        page.rotation = 90
        self.assertEqual(detect(page),[])


if __name__ == '__main__':
    unittest.main()
