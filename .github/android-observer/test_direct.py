"""Offline-only checks with fixture screens and a monotonic fake clock."""
import unittest
from unittest.mock import patch
from xml.sax.saxutils import quoteattr
from PIL import Image,ImageDraw
import device_reader as dr

SITE='Essai'
A=dr.Sheet.parse(dict(name='A   titre',building='Tour',level='RDC',revision='R2'),3)
B=dr.Sheet.parse(dict(name='B'),1)
CLASSIC=A.picker+', 2 réserves ouvertes'
DIRECT=dr.joined(dr.OPEN,A.picker)

def node(name,button=False,box=(40,100,650,195),disabled=False):
    l,t,r,b=box
    return (f'<node package="{dr.PKG}" content-desc={quoteattr(name)} enabled="{str(not disabled).lower()}" '
            f'clickable="{str(button).lower()}" bounds="[{l},{t}][{r},{b}]"/>')
def ui(*nodes):
    return dr.UI('<hierarchy rotation="0">'+''.join(nodes)+'</hierarchy>',(720,1612))
def pbuttons(action=DIRECT,regular=CLASSIC,loc=(515,310,674,418),off=False,extra='',x=40):
    return ui(node(dr.PICK),node(dr.PSEARCH),node('Fermer',True),
              node(regular,True,(x,300,510,430)),node(action,True,loc,disabled=off),extra)
def reader(*nodes,site=SITE):
    return ui(node(dr.OPEN),node('Fermer',True),node(dr.joined(site,A.label,A.detail)),*nodes)

class Drive:
    fast=True
    size=(720,1612)
    scale=2
    observed_s=peak_dump=last_dump=dumps=0
    def __init__(self):
        self.clicks=[]
        self.page='nav'
        self.now=5
        self.closed=False
        self.unknown=False
        self.return_to_picker=True
        self.wrongsite=False
        self.empty=False
        self.picker=pbuttons()
        self.tap_total=.7
    def track(self,dt):
        self.now+=dt
    def ui(self):
        self.track(.02)
        self.observed_s+=.02
        self.last_dump=.02
        self.peak_dump=max(.02,self.peak_dump)
        self.dumps+=1
        tag=node('Chantier actif : '+SITE,True)
        if self.page=='nav':
            return ui(tag,node(dr.PICK,True))
        if self.page=='picker':
            return self.picker
        if self.page=='viewer':
            return ui(tag,node(dr.joined(dr.PICK,'Plan '+A.name,'1/4'),True),node(dr.joined(dr.OPEN,A.name),True))
        if self.page=='reader':
            return reader(node('Page 1'),node(dr.EXPLAIN,True,disabled=True),node(dr.EXPLORE,True),site='Inconnu' if self.wrongsite else SITE)
        if self.page=='explore':
            return reader(node('Éléments · 4 · Page 1'),node(dr.COMPARE,True))
        if self.page=='selectB':
            return reader(node(dr.COMPARE),node(dr.BSEARCH),node(B.label,True))
        if self.page=='result':
            return reader(node(dr.COMPARE),node(dr.joined('A',A.label,'Page 1'),box=(32,220,688,260)),
                          node(dr.joined('B',B.label,'Page 1'),box=(32,730,688,775)),node('En commun · 3'))
        raise AssertionError('unexpected screen')
    def click(self,n):
        label=n.labels[0]
        self.clicks.append((label,round(self.now*1000)))
        self.track(self.tap_total if label==DIRECT else .03)
        if label=='Fermer':
            if self.page in ('reader','explore','selectB','result'):
                self.page='picker' if self.return_to_picker and dr.DIRECT_READER else 'nav'
            elif self.page=='picker':
                self.page='nav'
            else:
                raise AssertionError('duplicate close')
        else:
            self.page={dr.PICK:'picker',CLASSIC:'viewer',dr.joined(dr.OPEN,A.name):'reader',DIRECT:'reader',
                       dr.EXPLORE:'explore',dr.COMPARE:'selectB',B.label:'result'}[label]
    def frame(self):
        self.track(.11)
        image=Image.new('L',self.size,255)
        if not self.empty:
            p=ImageDraw.Draw(image)
            for x in range(0,720,30):
                p.line((x,0,x,1611),fill=0,width=2)
        return image
    def hide_keyboard(self):
        pass
    def scroll(self,*_):
        self.track(.05)

class TestDirect(unittest.TestCase):
    def run_person(self,device,direct=True):
        with patch.object(dr,'DIRECT_READER',direct),patch.object(dr,'CLOCK',lambda:device.now), \
             patch.object(dr,'epoch',lambda:round(device.now*1000)),patch.object(dr.time,'sleep',device.track):
            return dr.run_one(device,SITE,A,B,1,7)
    def test_exact_name(self):
        self.assertEqual(DIRECT,'Comprendre le plan · A titre, Tour · RDC · R2')
        self.assertEqual(dr.joined(dr.OPEN,B.picker),'Comprendre le plan · B')
    def test_full_passage(self):
        d=Drive()
        row=self.run_person(d)
        self.assertTrue(row['ui_valid'],row)
        self.assertEqual([x[0] for x in d.clicks],[dr.PICK,DIRECT,dr.EXPLORE,dr.COMPARE,B.label,'Fermer','Fermer'])
        self.assertEqual(d.page,'nav')
        self.assertTrue(row['direct'])
        self.assertEqual(d.clicks[1][1],row['open_start_epoch_ms'])
        self.assertEqual(row['reader_start_epoch_ms'],row['open_start_epoch_ms'])
        self.assertEqual(row['selection_ms'],0)
        self.assertEqual(row['open_total_ms'],row['reader_to_explore_ms'])
        self.assertGreaterEqual(row['open_ms'],720)
        self.assertEqual(row['capture_ms'],110)
        self.assertEqual(row['explanation_enabled'],False)
        self.assertFalse(row['under_5s']) # device alone is not consent/cold/sync proof
    def test_slow_direct_click(self):
        d=Drive();d.tap_total=5.1
        row=self.run_person(d)
        self.assertTrue(row['ui_valid'])
        self.assertGreater(row['open_total_ms'],5100)
        self.assertFalse(row['timings_within_budget'])
    def test_classic(self):
        d=Drive()
        row=self.run_person(d,False)
        self.assertTrue(row['ui_valid'],row)
        self.assertNotIn('direct',row)
        self.assertGreater(row['selection_ms'],160)
        self.assertEqual([x[0] for x in d.clicks],[dr.PICK,CLASSIC,dr.joined(dr.OPEN,A.name),dr.EXPLORE,dr.COMPARE,B.label,'Fermer'])
    def test_reject_unsafe(self):
        for kwargs in [dict(action=dr.joined(dr.OPEN,A.name)),dict(regular=A.picker),
                        dict(regular=A.picker+', 1 réserves ouvertes'),dict(regular=CLASSIC+' ' + 'X'),
                        dict(off=True),dict(extra=node(DIRECT,True)),dict(extra=node(CLASSIC,True)),
                        dict(loc=(500,320,680,416)),dict(loc=(520,438,670,550)),dict(loc=(520,315,618,322))]:
            with self.subTest(kwargs=kwargs):
                d=Drive();d.picker=pbuttons(**kwargs)
                row=self.run_person(d)
                self.assertEqual([x[0] for x in d.clicks],[dr.PICK])
                self.assertNotIn('open_start_epoch_ms',row)
                self.assertFalse(row['ui_valid'])
    def test_moving(self):
        for moving in (pbuttons(x=58),pbuttons(loc=(520,310,686,418))):
            d=Drive();orig=d.ui
            def changing():
                u=orig()
                return moving if d.page=='picker' and d.dumps%2 else u
            d.ui=changing
            row=self.run_person(d)
            self.assertEqual(row['error'],'missing_a_row')
            self.assertEqual([x[0] for x in d.clicks],[dr.PICK])
    def test_no_return_to_picker(self):
        d=Drive();d.return_to_picker=False
        row=self.run_person(d)
        self.assertFalse(row['returned'])
        self.assertFalse(row['ui_valid'])
        self.assertEqual([x[0] for x in d.clicks].count('Fermer'),1)
    def test_wrong_site(self):
        d=Drive();d.wrongsite=True
        row=self.run_person(d)
        self.assertEqual(row['error'],'open_timeout')
        self.assertFalse(row['ui_valid'])
        self.assertNotIn(dr.EXPLORE,[x[0] for x in d.clicks])
    def test_missing_ink(self):
        d=Drive();d.empty=True
        row=self.run_person(d)
        self.assertEqual(row['error'],'missing_drawing')
        self.assertFalse(row['ui_valid'])
        self.assertNotIn('both_nonblank_ms',row)

if __name__=='__main__':unittest.main()
