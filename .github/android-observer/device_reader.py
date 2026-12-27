#!/usr/bin/env python3
"""Read-only navigation checks on an already authenticated, French Android UI.
Never opens the AI prompt, modifies a record or exports a screen. Run locally.
Input: site, plans:[{name,building,level,revision,label,detail}]. Nulls allowed
for optional fields. Optional row 'against' selects B by one-based index.
The default pairs successive rows, wrapping at the end. See --help for switches.
NDJSON is a raw observation stream. The production UI cannot attest cache
misses or simultaneous background sync. The CLI never certifies either.
Keep stdout even on nonzero exit. Durations use the monotonic host clock,
timestamps use wall-clock Unix ms on the same host for later trace correlation.
"""
import argparse, contextlib, io, json, os, re, subprocess, sys, time, unicodedata
import struct
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from PIL import Image

DIRECT_READER = os.environ.get('PLAN_DIRECT_READER') == '1'
PKG = 'com.buildtrack.app'
OPEN = 'Comprendre le plan'
EXPLORE = 'Explorer et comparer'
COMPARE = 'Comparer'
EXPLAIN = 'Expliquer cette page'
PICK = 'Choisir un plan'
PSEARCH = 'Plan, bâtiment, niveau…'
BSEARCH = 'Rechercher…'
EMPTY = 'Aucun élément repéré automatiquement sur cette page.'
PARTIAL = 'Lecture partielle de la page.'
COMMON = re.compile(r'En commun · \d+')
ELEMENTS = re.compile(r'Éléments · \d+ · Page 1')
LOCAL = (
    'Aperçu local', 'Aperçu du plan ouvert.', 'La synchronisation du plan a échoué.',
    'Synchronisation en cours.', 'Réserves de cet aperçu', 'Hors connexion.',
    'Lecture des cloisons en cours…', 'Ouverture du plan…', 'Chargement arrêté.',
    'Arrêter le chargement', 'Le serveur met du temps à répondre.',
)
CLOCK = time.monotonic
def epoch():
    return time.time_ns() // 1_000_000
def ms(t):
    return round(t * 1000, 1)
class Stop(Exception):
    pass
class SessionLost(Stop):
    """Keep the original stop code, never retain a UI label in the exception."""
    def __init__(self,trigger):
        super().__init__('session_lost')
        self.trigger=trigger if type(trigger) is str and trigger in (
            'reconnect_exact','reconnect_suffix','reconnect_prefix','login_pair','login_form'
        ) else None
def session_diagnostic(exc):
    if isinstance(exc,SessionLost) and exc.trigger:
        return {'session_trigger':exc.trigger}
    return {}
AMBIGUOUS = frozenset(('ambiguous_control','ambiguous_title','ambiguous_result'))
SECURITY_STOP = frozenset(('wrong_site','session_lost','session_expired','forbidden',
                           'SESSION','FORBIDDEN','wrong_device','wrong_package',
                           'wrong_process','process_restarted','isolated_avd_only'))
def check(ok, code):
    if not ok:
        raise Stop(code)
def norm(s):
    # React Native folds adjacent text and decorative icon fonts into content-desc.
    s = str(s or '')
    s = ''.join(' ' if unicodedata.category(x) in ('Co','Cf') else x for x in s)
    return ' '.join(unicodedata.normalize("NFC",s).split()).strip(' ,')
def joined(*parts):
    return ' · '.join(v for v in map(norm,parts) if v)
def quote16(v,limit=160):
    return norm(v).encode("utf-16-le")[:2*limit].decode('utf-16-le','ignore')
@dataclass
class Sheet:
    name:str
    label:str
    detail:str
    picker:str
    against:int
    @classmethod
    def parse(cls,obj,b):
        name=norm(obj.get('name'))
        check(bool(name),'input_name_required')
        level = obj.get('level')
        building=obj.get('building')
        rev=obj.get('revision') or obj.get('revision_code') or obj.get('revisionCode')
        sub = joined(building,level,rev)
        picker = norm(obj.get('picker')) or ', '.join(filter(None,[name,sub]))
        number=obj.get('plan_number')
        label=norm(obj.get('label')) or joined('#'+str(number) if number is not None else '',
                                               quote16(obj.get('title') or name))
        detail=norm(obj.get('detail')) if 'detail' in obj else quote16(joined(quote16(building),
            quote16(level),quote16(obj.get('zone')),rev or obj.get('revision_number')),540)
        against=obj.get('against',b)
        check(type(against) is int,'input_pair')
        return cls(name,label,detail,picker,against)
def read_spec(raw):
    data=json.loads(raw)
    seq=data['plans']
    check(isinstance(seq,list) and 2<=len(seq)<=500,'input_plan_count')
    sheets=[Sheet.parse(row,(i+1)%len(seq)+1) for i,row in enumerate(seq)]
    check(all(0<s.against<=len(seq) and s.against!=i+1 for i,s in enumerate(sheets)),'input_pair')
    check(len({s.picker for s in sheets})==len(sheets),'ambiguous_picker_input')
    check(len({(s.label,s.detail) for s in sheets})==len(sheets),'ambiguous_compare_input')
    check(len({joined(s.label,s.detail) for s in sheets})==len(sheets),'ambiguous_reader_input')
    check(all(s.label!=sheets[s.against-1].label for s in sheets),'ambiguous_pair_titles')
    ids=[norm(row['id']) for row in seq if row.get('id')]
    check(len(ids)==len(set(ids)),'duplicate_id')
    site=norm(data.get('site'))
    check(site,'input_site_required')
    return site,sheets

def bounds(s):
    m=re.fullmatch(r'\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]',s)
    return tuple(map(int,m.groups())) if m else (0,0,0,0)
def valid(box):
    l,t,r,b=box
    return r>l and b>t
def on_screen(box,size):
    l,t,r,b=box
    return valid(box) and 0<=l<r<=size[0] and 0<=t<b<=size[1]
def viewport(raw):
    sizes=re.findall(r'(?:Physical|Override) size:\s*(\d+)x(\d+)',raw)
    check(sizes,'missing_viewport')
    w,h=map(int,sizes[-1])
    check(0<w<h,'portrait_required')
    return w,h
@dataclass
class Node:
    box:tuple
    labels:tuple
    enabled:bool
    button:bool
    kind:str
    scroll:bool
    def center(self):
        l,t,r,b=self.box
        return ((l+r)//2,(t+b)//2)
    def istext(self,value):
        return value in self.labels

class UI:
    def __init__(self,src,size=None):
        start=src.find('<hierarchy')
        end=src.rfind('</hierarchy>')
        check(start>=0 and end>start,'missing_ui_tree')
        root=ET.fromstring(src[start:end+len('</hierarchy>')])
        check(root.get('rotation','0')=='0','portrait_required')
        self.nodes=[]
        for el in root.iter('node'):
            a=el.attrib
            box=bounds(a.get('bounds',''))
            if a.get('package')!=PKG or not valid(box) or a.get('visible-to-user')=='false':
                continue
            if size and not on_screen(box,size):
                continue
            btn=a.get('clickable')=='true'
            names=[norm(a.get(k)) for k in ('text','content-desc','hint')]
            if btn:
                children=[norm(c.get('text')) for c in el.iter('node') if c is not el
                    and c.get('package')==PKG and c.get('visible-to-user')!='false']
                names.extend([', '.join(filter(None,children)), ' '.join(filter(None,children))])
            self.nodes.append(Node(box,tuple(dict.fromkeys(filter(None,names))),
                a.get('enabled')=='true',btn,a.get('class',''),a.get('scrollable')=='true'))
        self.alltexts={v for n in self.nodes for v in n.labels}
    def matching(self,matcher,act=False):
        if isinstance(matcher,str):
            test=lambda value: value==matcher
        else:
            test=matcher.fullmatch
        return [n for n in self.nodes if (not act or n.button and n.enabled)
                and any(test(t) for t in n.labels)]
    def one(self,matcher,act=False):
        hits=self.matching(matcher)
        if act:
            hits=[n for n in hits if n.button]
        if act and len(hits)>1:
            raise Stop('ambiguous_control')
        return hits[0] if hits and (not act or hits[0].enabled) else None
    def title(self,matcher):
        hits=[n for n in self.matching(matcher) if not n.button and not n.kind.endswith('EditText')]
        check(len(hits)<=1,'ambiguous_title')
        return hits[0] if hits else None
    def has(self,s):
        return bool(self.one(s))
    def reader(self):
        return self.title(OPEN) and self.one('Fermer',True)
    def reader_for(self,s,site):
        return self.reader() and self.title(joined(quote16(site),s.label,s.detail))
    def local(self):
        return any(t.startswith(LOCAL) for t in self.alltexts)
    def waiting(self):
        return (self.local() or self.has('Réessayer') or
                any(n.kind.endswith('ProgressBar') for n in self.nodes))
    def page_button(self,s):
        return self.one(joined(OPEN,s.name),True)
    def can_open(self,s,site):
        if not self.reader_for(s,site) or not self.has(re.compile(r'Page 1(?: / [1-9]\d*)?')):
            return None
        # Exploration needs the authorized and decoded page. Model availability
        # is independent. A real catalogue is required by explored() below,
        # since the one-plan placeholder cannot supply a comparison target.
        if self.waiting() or not self.has(EXPLAIN):
            return None
        return self.one(EXPLORE,True)
    def explored(self,a,site):
        if not self.reader_for(a,site) or not self.title(ELEMENTS) or self.waiting():
            return None
        # With editing rights, this adjacent button follows the indexer's
        # ready/busy state directly. The compare button by itself does not.
        if self.has('Ajouter') and not self.one('Ajouter',True):
            return None
        return self.one(COMPARE,True)
    def comparison(self,a,site):
        return (self.reader_for(a,site) and self.title(COMPARE) and
                not self.has(BSEARCH) and not self.waiting())
    def result(self):
        common=self.title(COMMON)
        empty=self.title(EMPTY)
        check(not (common and empty),'ambiguous_result')
        return 'common' if common else 'empty' if empty else 'pending'
    def compared(self,a,b,site):
        if not self.comparison(a,site):
            return None
        left=self.title(joined('A',a.label,'Page 1'))
        right=self.title(joined('B',b.label,'Page 1'))
        if not left or not right or a.label==b.label:
            return None
        if not (left.box[2]<=right.box[0] or left.box[3]<=right.box[1]):
            return None
        return left,right,self.result()

class Device:
    def __init__(self,serial,backend):
        self.adb=['adb']+(['-s',serial] if serial else [])
        self.fast=None
        if backend!='adb':
            try:
                import uiautomator2 as u2
            except ImportError:
                check(backend!='u2','u2_missing')
            else:
                self.fast=u2.connect(serial) if serial else u2.connect()
                if not serial:
                    self.adb=['adb','-s',self.fast.serial]
                self.fast.jsonrpc.setConfigurator({'waitForIdleTimeout':0,'waitForSelectorTimeout':0})
        if not self.fast:
            check(self.call('get-state').strip()==b'device','device_unavailable')
        self.scale=0
        self.last_dump=0.0
        self.observed_s=0.0
        self.dumps=0
        self.peak_dump=0.0
        self.raw_frames=True
        size=self.call('shell','wm','density').decode('utf8','ignore')
        d=re.findall(r'density:\s*(\d+)',size)
        check(bool(d),'missing_density')
        self.scale=int(d[-1])/160
        check(self.scale>0,'missing_density')
        self.size=viewport(self.call('shell','wm','size').decode('utf8','ignore'))
    def call(self,*args):
        p=subprocess.run(self.adb+list(map(str,args)),stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
            timeout=12,stdin=subprocess.DEVNULL,check=False)
        check(p.returncode==0,'adb_failed')
        return p.stdout
    def ui(self):
        start=CLOCK()
        if self.fast:
            src=self.fast.dump_hierarchy(compressed=False,pretty=False)
        else:
            # PTY only; no hierarchy file on shared Android storage.
            src=self.call('shell','-tt','uiautomator','dump','/dev/tty').decode('utf8','replace')
        ui=UI(src,self.size)
        self.last_dump=CLOCK()-start
        self.observed_s+=self.last_dump
        self.peak_dump=max(self.peak_dump,self.last_dump)
        self.dumps+=1
        return ui
    def click(self,n):
        check(n and n.enabled and n.button and valid(n.box),'disabled_button')
        check(on_screen(n.box,self.size),'unsafe_coordinates')
        check(min(n.box[2]-n.box[0],n.box[3]-n.box[1])>=12*self.scale,'clipped_button')
        x,y=n.center()
        if self.fast:
            check(self.fast.jsonrpc.click(x,y) is not False,'tap_failed')
        else:
            self.call('shell','input','tap',x,y)
    def hide_keyboard(self):
        # Do not send BACK to the app if the keyboard is already hidden.
        ime=self.call('shell',"dumpsys input_method | grep -Eo '(mInputShown|isInputViewShown)=true' || true")
        if re.search(rb'\bmInputShown=true\b|\bisInputViewShown=true\b',ime):
            self.call('shell','input','keyevent','4')
            time.sleep(.28)
    def scroll(self,ui):
        nodes=[n for n in ui.nodes if n.scroll and not n.kind.endswith('EditText')
               and on_screen(n.box,self.size)]
        check(bool(nodes),'list_unavailable')
        n=max(nodes,key=lambda n:n.box[3]-n.box[1])
        l,t,r,b=n.box
        check(b-t>100,'list_small')
        x=(l+r)//2
        y1=t+int(.78*(b-t))
        y2=t+int(.28*(b-t))
        self.call('shell','input','swipe',x,y1,x,y2,490)
        time.sleep(.23)
    def frame(self):
        # Android 15 emulator only. Keep the full, lossless frame in memory.
        # Avoid PNG encoding on the same virtual CPU used by the app.
        self.last_raw=False
        if self.raw_frames and self.fast and self.adb==['adb','-s','emulator-5554']:
            data=self.call('exec-out','screencap')
            if len(data)>=16:
                w,h,fmt,space=struct.unpack_from('<IIII',data)
                if fmt==1 and space==1 and len(data)==16+4*w*h:
                    check((w,h)==self.size,'frame_size_changed')
                    # Only opaque sRGB RGBA_8888 with exact packed strides
                    # has the same luminance conversion as the PNG path.
                    with Image.frombytes('RGBA',self.size,data[16:]) as img:
                        if img.getchannel('A').getextrema()==(255,255):
                            self.last_raw=True
                            return img.convert('L')
            # Unknown formats use a new PNG. No prior image is ever reused.
            self.raw_frames=False
        data=self.call('exec-out','screencap','-p')
        with Image.open(io.BytesIO(data)) as img:
            check(img.size==self.size,'frame_size_changed')
            return img.convert('L')
def visible_drawing(img,node,scale):
    # On this exact production screen each caption sits immediately above
    # a contain-fit 170dp Image. Exclude caption, gutters and edge controls.
    x,y,r,b=node.box
    w=r-x
    h=round(170*scale)
    if w<65*scale or b+int(.90*h)>img.height or x<0 or r>img.width:
        return False
    box=(x+w//8,b+int(.10*h),r-w//8,b+int(.90*h))
    tile=img.crop(box)
    # Reject black/white placeholders, separators or a single spinner.
    def ink(piece):
        hist=piece.histogram()
        n=sum(hist)
        return sum(hist[:206])>=max(8,n*.0012) and sum(hist[221:])>=n*.12
    if not ink(tile):
        return False
    w,h=tile.size
    cells={(i,j) for i in range(4) for j in range(3)
           if ink(tile.crop((w*i//4,h*j//3,w*(i+1)//4,h*(j+1)//3)))}
    return len(cells)>=4 and len({i for i,j in cells})>=2 and len({j for i,j in cells})>=2

def pause_pending(d,phase=None,deadline=None):
    # Repeated full trees can consume the emulator CPU while a request is
    # pending. Limit only fast *unsuccessful* checks to one per 150 ms.
    # Preserve the 45 ms minimum after slower dumps, and the original full
    # tree, explicit error checks, stabilization reads and elapsed clocks.
    last=getattr(d,'last_dump',0)
    normal=max(.045,.15-last)
    signal=getattr(d,'render_signal',None)
    # Only negative checks can wait on a marker. Ambiguous trees, tap
    # stability, access checks and both pixel checks keep the original path.
    if phase and deadline is not None and signal is not None:
        signal.pause(phase,normal,max(normal,.5-last),deadline)
    else:
        time.sleep(normal)

def check_access(ui,site,s):
    # These are explicit messages, independent of the model's enabled flag.
    reconnect='Reconnectez-vous au chantier.'
    if reconnect in ui.alltexts: raise SessionLost('reconnect_exact')
    if any(t.endswith(reconnect) for t in ui.alltexts): raise SessionLost('reconnect_suffix')
    for label,code in (('Session expirée','session_expired'),
                       ('Action indisponible pour ce chantier ou ce profil.','forbidden')):
        if any(t.endswith(label) for t in ui.alltexts): raise Stop(code)
    if ui.has('Connexion') and ui.has('Se connecter'): raise SessionLost('login_pair')
    active=[n for n in ui.matching(re.compile(r'Chantier actif : .+')) if n.button]
    check(all(n.istext('Chantier actif : '+site) for n in active),'wrong_site')
    check(len(active)<=1,'ambiguous_control')
    # Before authorization the subtitle may contain only the sheet. Reject a
    # different, fully populated project title as soon as it becomes visible.
    if ui.has(OPEN):
        suffix=' · '+joined(s.label,s.detail)
        titles=[v for n in ui.nodes if not n.button and not n.kind.endswith('EditText')
                for v in n.labels if v.endswith(suffix)]
        check(all(v==quote16(site)+suffix for v in titles),'wrong_site')

def observe(d,inspect,deadline=None,initial=None):
    """Retry read-only checks, never a click or scroll, within the same clock."""
    if deadline is None: deadline=CLOCK()+3.5
    ui=initial
    while True:
        try:
            if ui is None: ui=d.ui()
            scope=getattr(d,'reader_scope',None)
            if scope: check_access(ui,*scope)
            return ui,inspect(ui)
        except Stop as exc:
            if str(exc) not in AMBIGUOUS: raise
            d.ambiguous_frames=getattr(d,'ambiguous_frames',0)+1
            if CLOCK()>=deadline: raise
            pause_pending(d)
            if CLOCK()>=deadline: raise
            ui=None

def wait(d,fn,code,deadline,strict=False):
    def inspect(ui):
        result=fn(ui)
        if not result and strict and ui.reader() and ui.one('Réessayer',True):
            raise Stop('read_failed')
        return result
    while CLOCK()<deadline:
        ui,n=observe(d,inspect,deadline)
        if n:
            return ui,n
        if strict:
            pause_pending(d,code,deadline)
        else:
            time.sleep(.045)
    raise Stop(code)
def soon(d,fn,code,secs=13):
    return wait(d,fn,code,CLOCK()+secs)
def plan_nav(ui):
    if ui.has(PSEARCH) or ui.reader():
        return None
    # The tab bar and active plan header can coexist on large screens.
    return ui.one(re.compile(r'Choisir un plan · Plan .+ · \d+/\d+'),True) or ui.one(PICK,True)
def chosen(ui,s,site):
    tab=re.sub(r'\.(?:pdf|dxf|jpe?g|png|webp)$','',s.name,flags=re.I).strip() or s.name
    expected=re.compile(re.escape(joined(PICK,'Plan '+tab))+r' · [1-9]\d*/[1-9]\d*')
    return (not ui.has(PSEARCH) and ui.one(expected,True)
            and ui.one('Chantier actif : '+site,True) and ui.page_button(s))
def choose_plans(d,site):
    ui,n=soon(d,lambda u:plan_nav(u) or u.one('Plans',True),'plans_tab')
    if not plan_nav(ui):
        d.click(n)
    def ready(u):
        if not u.one('Chantier actif : '+site,True):
            return None
        return plan_nav(u)
    return soon(d,ready,'wrong_site_or_plans',20)
def pick_match(s,second):
    if not second:
        exact=re.compile(re.escape(s.picker)+r', (?:1 réserve ouverte|(?:0|[2-9]|[1-9]\d+) réserves ouvertes)')
        return lambda u:u.one(exact,True)
    alternatives=[s.label]
    if s.detail:
        alternatives=[s.label+', '+s.detail,s.label+' '+s.detail]
    exact=re.compile('(?:'+'|'.join(map(re.escape,alternatives))+')')
    def exact_row(ui):
        # The editable search text can itself equal the entire label.
        # Never count or click the field. Two matching rows are unsafe.
        hits=[n for n in ui.matching(exact,True) if not n.kind.endswith('EditText')]
        check(len(hits)<=1,'ambiguous_control')
        return hits[0] if hits else None
    return exact_row
def picker_screen(ui,second):
    if second:
        return ui.one(BSEARCH) and ui.title(COMPARE) and ui.reader()
    return ui.one(PSEARCH) and ui.title(PICK) and not ui.reader()

def pick_targets(ui,s,second,scale):
    # The scanner, search accelerator, foreground hook and final tap share
    # one fail-closed selector. Never promote the ordinary row to a shortcut.
    if not picker_screen(ui,second):
        return None
    row=pick_match(s,second)(ui)
    if not row or row.kind.endswith('EditText') or row.box[3]-row.box[1]<12*scale:
        return None
    if second or not DIRECT_READER:
        return (row,)
    button=ui.one(joined(OPEN,s.picker),True)
    if not button or button.kind.endswith('EditText') or button.box[3]-button.box[1]<12*scale:
        return None
    # Require both exact labels in one snapshot, with disjoint hit areas
    # and both vertical midpoints inside the opposite control.
    x0,y0,x1,y1=row.box
    l,t,r,b=button.box
    check((x1<=l or r<=x0) and y0<=button.center()[1]<y1 and t<=row.center()[1]<b,
          'misaligned_reader_action')
    return row,button

def pick_signature(buttons):
    return tuple((n.box,n.labels) for n in buttons) if buttons else None

def find_row(d,s,second):
    def picker(u):
        return picker_screen(u,second)
    ui,_=soon(d,picker,'missing_picker')
    if not second:
        ui,site=observe(d,lambda u:picker(u) and u.one(re.compile(r'Tout le chantier \(\d+\)'),True),initial=ui)
        if site:
            d.click(site)
            time.sleep(.32)
    else:
        time.sleep(.40)
        d.hide_keyboard()
    last=None
    for _ in range(32):
        ui,_=soon(d,picker,'picker_lost',5)
        ui,buttons=observe(d,lambda u:pick_targets(u,s,second,d.scale),initial=ui)
        check(picker(ui),'picker_lost')
        if buttons:
            time.sleep(.10)
            previous=getattr(d,'ambiguous_frames',0)
            stable,again=observe(d,lambda u:pick_targets(u,s,second,d.scale))
            check(picker(stable),'picker_lost')
            if again and previous==getattr(d,'ambiguous_frames',0) and pick_signature(again)==pick_signature(buttons):
                return again[-1]
            continue
        signature=tuple((n.box,n.labels) for n in ui.nodes if n.enabled and n.button)
        if signature==last:
            break
        last=signature
        d.scroll(ui)
    raise Stop('missing_b_row' if second else 'missing_a_row')
def stop_reading(d):
    # Never click arbitrary navigation or system dialogs.
    ui,reader=observe(d,lambda u:u.reader())
    if DIRECT_READER:
        check(reader,'missing_reader_on_return')
        d.click(reader)
        def restored(u):
            return (not u.title(OPEN) and u.title(PICK) and u.has(PSEARCH)
                    and u.one('Fermer',True))
        ui,_=soon(d,restored,'picker_not_restored')
    if ui.reader() or (ui.has(PSEARCH) and ui.has(PICK)):
        close=ui.one('Fermer',True)
        check(close,'missing_close')
        d.click(close)
        soon(d,lambda u:not u.has(OPEN) and plan_nav(u),'not_back')
    else:
        check(plan_nav(ui),'not_back')
def timed_open(d,site,s,timeout,out,start):
    """Measure from A selection through readiness of the initial exploration."""
    deadline=start+timeout
    if out.get('direct'):
        # The picker tap itself started the reader. Include the full tap,
        # modal transition and all later checks in the original clock.
        read=start
    else:
        def target(u):
            return chosen(u,s,site)
        _,button=wait(d,target,'wrong_plan',deadline)
        # Include the cost of waiting for the native transition to settle.
        time.sleep(.16)
        _,fresh=observe(d,target,deadline)
        check(fresh and fresh.box==button.box,'unstable_target')
        check(CLOCK()<deadline,'open_timeout')
        read=CLOCK()
        out.update(reader_start_epoch_ms=epoch(),selection_ms=ms(read-start))
        d.click(fresh)
    def authorized(u):
        if u.reader() and u.local() and 'preview_ms' not in out:
            out['preview_ms']=ms(CLOCK()-start)
        explore=u.can_open(s,site)
        if explore: u.one(EXPLAIN,True)  # Check uniqueness in this same frame.
        return explore
    ui,explore=wait(d,authorized,'open_timeout',deadline,True)
    now=CLOCK()
    out.update(open_ms=ms(now-read),reader_end_epoch_ms=epoch(),open_poll_ms=ms(d.last_dump),
               explanation_enabled=bool(ui.one(EXPLAIN,True)))
    check(now<deadline,'open_timeout')
    time.sleep(.15)
    _,stable=observe(d,authorized,deadline)
    check(stable and stable.box==explore.box,'explore_lost')
    begin=CLOCK()
    check(begin<deadline,'open_timeout')
    out['explore_start_epoch_ms']=epoch()
    d.click(stable)
    ui,compare=wait(d,lambda u:u.explored(s,site),'explore_not_ready',deadline,True)
    now=CLOCK()
    out.update(open_end_epoch_ms=epoch(),explore_ms=ms(now-begin),
               reader_to_explore_ms=ms(now-read),open_total_ms=ms(now-start),
               explore_poll_ms=ms(d.last_dump),open_partial=ui.has(PARTIAL))
    check(now<deadline,'open_timeout')
    return compare

def timed_compare(d,site,a,b,button,timeout,out,start):
    d.click(button)
    scrolled=False
    since_pair=None
    state='pending'
    out['compare_partial']=False
    capture_s=0.0
    shots=raw=0
    def inspect(ui):
        if ui.has(PARTIAL):
            out['compare_partial']=True
        if ui.reader() and ui.one('Réessayer',True):
            raise Stop('compare_read_failed')
        if scrolled:
            # One controlled scroll within the verified pair's list. The header
            # stays pinned and the first image may now be above the viewport.
            check(ui.comparison(a,site),'comparison_lost')
            for letter,sheet in [('A',a),('B',b)]:
                other=ui.title(re.compile(letter+r' · .+ · Page [0-9]+'))
                if other:
                    check(other.istext(joined(letter,sheet.label,'Page 1')),'comparison_changed')
            return ui.result()
        return ui.compared(a,b,site)
    while CLOCK()<start+timeout:
        ui,found=observe(d,inspect,start+timeout)
        if scrolled:
            state=found
            ink=True
        else:
            pair=found
            if not pair:
                since_pair=None
                pause_pending(d,'compare_timeout',start+timeout)
                continue
            left,right,state=pair
            if since_pair is None:
                since_pair=CLOCK()
                out.setdefault('pair_ms',ms(since_pair-start))
            start_capture=CLOCK()
            frame=d.frame()
            capture_s+=CLOCK()-start_capture
            shots+=1
            raw+=int(getattr(d,'last_raw',False))
            out.update(capture_ms=ms(capture_s),capture_checks=shots,capture_raw=raw)
            # Ensure two non-overlapping panels; never credit pixels in the
            # lower page to a clipped upper caption (170 dp per image).
            separate=(left.box[2]<=right.box[0] or
                      left.box[3]+round(165*d.scale)<=right.box[1])
            ink=(separate and visible_drawing(frame,left,d.scale)
                 and visible_drawing(frame,right,d.scale))
            if ink:
                out.setdefault('both_nonblank_ms',ms(CLOCK()-start))
            if ink and state=='pending' and CLOCK()>since_pair+.65 and any(n.scroll for n in ui.nodes):
                d.scroll(ui)
                scrolled=True
                out['comparison_scrolled']=True
                continue
        if state!='pending':
            out.setdefault('summary_ms',ms(CLOCK()-start))
        if ink and state!='pending':
            now=CLOCK()
            out.update(compare_end_epoch_ms=epoch(),compare_ms=ms(now-start),
                       compare_poll_ms=ms(d.last_dump),result=state)
            check(now<start+timeout,'compare_timeout')
            return
        time.sleep(.045)
    raise Stop('missing_drawing' if state!='pending' else 'compare_timeout')

def assess(out):
    """Keep observable UI results separate from the unobservable test conditions.

    A stock UI dump cannot prove that a page was cold or that another plan was
    actively syncing. Do not trust caller-supplied flags, a spinner, a retry,
    a device-wide byte count or a clock window as proof. Trace correlation and
    any final certification must be performed separately.
    """
    reasons=[]
    complete=bool(out.get('returned') and 'error' not in out
                  and 'open_total_ms' in out and 'compare_ms' in out)
    if not complete:
        reasons.append('incomplete')
    if out.get('open_partial') or out.get('compare_partial'):
        reasons.append('partial_read')
    if out.get('result')!='common':
        reasons.append('no_common_result')
    out['ui_complete']=complete
    out['ui_valid']=complete and not reasons
    for stage,metric in [('open','open_total_ms'),('compare','compare_ms')]:
        if metric in out and out[metric]>=5000:
            reasons.append(stage+'_at_least_5s')
    out['timings_within_budget']=complete and out['open_total_ms']<5000 and out['compare_ms']<5000
    for action in ('open','compare'):
        for proof in ('cold','sync'):
            reasons.append(action+'_'+proof+'_unverified')
    out['unverified']=reasons
    out['ok']=not reasons
    out['under_5s']=out['ok'] and out['timings_within_budget']
    return out

def run_one(d,site,a,b,index,timeout):
    out={'index':index,'against':a.against,'driver':'u2' if d.fast else 'adb','ok':False}
    d.reader_scope=(site,a)
    d.ambiguous_frames=0
    phase='navigation'
    started=None
    try:
        # A first tab may be mounted under the splash or switch plans on
        # hydration. Require a stable, project-specific header before tapping.
        choose_plans(d,site)
        until=CLOCK()+28
        next_tap=CLOCK()+.5
        previous=None
        def nav_state(ui):
            if ui.title(PICK) and ui.has(PSEARCH): return True,None
            if ui.reader(): raise Stop('unexpected_reader')
            other=ui.one(re.compile(r'Chantier actif : .+'),True)
            if other: check(other.istext('Chantier actif : '+site),'wrong_site')
            return False,(ui.one(PICK,True) or plan_nav(ui)) if other else None
        while CLOCK()<until:
            time.sleep(.15)
            before=d.ambiguous_frames
            _,(picked,nav)=observe(d,nav_state,until)
            if picked: break
            if d.ambiguous_frames!=before: previous=None
            if nav and nav.box==previous and CLOCK()>next_tap:
                d.click(nav)
                next_tap=CLOCK()+3.8
            previous=nav.box if nav else None
        else: raise Stop('picker_never_opened')
        phase='select_a'
        row=find_row(d,a,False)
        if DIRECT_READER:
            # Even an accidental replacement of find_row must never turn a
            # direct measurement into a tap on the ordinary viewer.
            check(row and row.istext(joined(OPEN,a.picker)),'wrong_direct_button')
            def recheck(ui): return pick_targets(ui,a,False,d.scale)
            before=d.ambiguous_frames
            _,latest=observe(d,recheck)
            check(latest and latest[-1].box==row.box,'direct_button_changed')
            if d.ambiguous_frames!=before:
                # The previous stable frames no longer count after an overlap.
                before=d.ambiguous_frames
                time.sleep(.09)
                _,again=observe(d,recheck)
                check(before==d.ambiguous_frames and pick_signature(again)==pick_signature(latest),
                      'direct_button_changed')
                latest=again
            row=latest[-1]
        phase='open_a'
        started=CLOCK()
        observed,reads=d.observed_s,d.dumps
        d.peak_dump=0.0
        out['open_start_epoch_ms']=epoch()
        if DIRECT_READER:
            out.update(direct=True,reader_start_epoch_ms=out['open_start_epoch_ms'],selection_ms=0)
        d.click(row)
        compare=timed_open(d,site,a,timeout,out,started)
        out.update(open_checks_ms=ms(d.observed_s-observed),open_checks=d.dumps-reads,
                   open_peak_check_ms=ms(d.peak_dump))
        started=None
        phase='select_b'
        d.click(compare)
        button=find_row(d,b,True)
        phase='compare_b'
        started=CLOCK()
        observed,reads=d.observed_s,d.dumps
        d.peak_dump=0.0
        out['compare_start_epoch_ms']=epoch()
        timed_compare(d,site,a,b,button,timeout,out,started)
        out.update(compare_checks_ms=ms(d.observed_s-observed),compare_checks=d.dumps-reads,
                   compare_peak_check_ms=ms(d.peak_dump))
        started=None
    except Stop as e:
        out.update(phase=phase,error=str(e),**session_diagnostic(e))
    except Exception:
        out.update(phase=phase,error='driver_error')
    if started is not None:
        key='open' if phase=='open_a' else 'compare'
        out.setdefault(key+'_end_epoch_ms',epoch())
        out[key+'_until_error_ms']=ms(CLOCK()-started)
        out[key+'_checks_ms']=ms(d.observed_s-observed)
        out[key+'_checks']=d.dumps-reads
        out[key+'_peak_check_ms']=ms(d.peak_dump)
    out['returned']=False
    if out.get('error') not in AMBIGUOUS|SECURITY_STOP:
        try:
            stop_reading(d)
            out['returned']=True
        except Stop as exc:
            out['return_error']=str(exc)
            if str(exc) in SECURITY_STOP or 'error' not in out:
                out.update(phase='return',error=str(exc),**session_diagnostic(exc))
        except Exception:
            out['return_error']='driver_error'
    if d.ambiguous_frames: out['ambiguous_frames']=d.ambiguous_frames
    d.reader_scope=None
    return assess(out)

# UI automation for an isolated, French Android emulator.
# Inputs must already belong to a dedicated test identity. No credentials in
# shell arguments, clipboard, selector strings, output, or diagnostic dumps.
_PERMISSION_PACKAGES = {'com.android.permissioncontroller','com.google.android.permissioncontroller'}
_PLAN_TAB = re.compile(r'Plans(?:,? (?:onglet |tab )?\d+ (?:sur|of) \d+)?', re.I)
_LOGIN_PROBLEMS = {
    'Email ou mot de passe incorrect.':'auth_rejected',
    'Email non confirmé.':'auth_unconfirmed',
    'Veuillez saisir votre email et mot de passe.':'fields_missing',
    'Profil introuvable.':'profile_missing',
    "En attente d'invitation":'org_missing',
    'Mise à jour obligatoire':'update_required',
    'Session expirée':'session_expired',
    'Reconnectez-vous au chantier.':'session_lost',
    'Action indisponible pour ce chantier ou ce profil.':'forbidden',
    'Attempted to navigate before mounting':'navigation_error',
    'Une erreur est survenue.':'auth_error',
}
def _login_view(d):
    src=d.fast.dump_hierarchy(compressed=False,pretty=False)
    root=ET.fromstring(src)
    perm=[n for n in root.iter('node') if n.get('package') in _PERMISSION_PACKAGES]
    if perm:
        prompt=' '.join(n.get('text','') for n in perm).casefold()
        no=[n for n in perm if n.get('resource-id','').endswith(':id/permission_deny_button')
            and n.get('enabled')=='true' and n.get('clickable')=='true']
        if 'buildtrack' in prompt and 'notification' in prompt and len(no)==1:
            # BuildTrack requests a push token on login. Refuse notifications.
            n=no[0]
            box=bounds(n.get('bounds',''))
            check(on_screen(box,d.size),'permission_bounds')
            d.click(Node(box,(),True,True,'android.widget.Button',False))
            time.sleep(.45)
            return None,[]
        # On Android 15 the permission controller briefly publishes an
        # empty hierarchy while transitioning. Never accept any prompt.
        pending=getattr(d,'prompt_since',None)
        if pending is None:
            d.prompt_since=CLOCK()
            return None,[]
        if CLOCK()-pending < 3: return None,[]
        raise Stop('unknown_permission_prompt')
    d.prompt_since=None
    if not any(n.get('package')==PKG for n in root.iter('node')): return None,[]
    ui=UI(src,d.size)
    for start,code in _LOGIN_PROBLEMS.items():
        if any(s.startswith(start) for s in ui.alltexts):
            if code=='session_lost':
                raise SessionLost('reconnect_exact' if start in ui.alltexts else 'reconnect_prefix')
            raise Stop(code)
    fields=[n for n in root.iter('node') if n.get('package')==PKG
            and n.get('class')=='android.widget.EditText' and n.get('enabled')=='true'
            and n.get('visible-to-user')!='false' and on_screen(bounds(n.get('bounds','')),d.size)]
    return ui,fields

def _splash(ui):
    return any(s.startswith('BuildTrack. ') for s in ui.alltexts)
def _auth_form(ui,fields):
    return (ui and not _splash(ui) and ui.has('Connexion')
        and len(fields)==2 and fields[0].get('password')=='false'
        and fields[1].get('password')=='true'
        and bounds(fields[0].get('bounds',''))[1]<bounds(fields[1].get('bounds',''))[1])
def _enter_field(d,number,secret):
    # Package/class and global EditText index only. The Android SetText
    # accessibility action does not need the shell, IME or clipboard.
    target=d.fast(packageName=PKG,className='android.widget.EditText',instance=number)
    check(target.set_text(secret,timeout=2) is not False,'input_failed')
    time.sleep(.24)
    d.hide_keyboard()
def _plans_tab(d,ui):
    h=d.size[1]
    matches=[n for n in ui.matching(_PLAN_TAB,True) if n.center()[1]>=h*.72]
    check(len(matches)<=1,'plans_tab_ambiguous')
    return matches[0] if matches else None
def _site_open(ui,site):
    return ui.one('Chantier actif : '+site,True) and plan_nav(ui)
def _login(d,email,password,site):
    check(d.fast and d.fast.serial=='emulator-5554' and d.adb==['adb','-s','emulator-5554'],'isolated_avd_only')
    check(d.call('shell','getprop','ro.kernel.qemu').strip()==b'1' or
          d.call('shell','getprop','ro.boot.qemu').strip()==b'1','expected_avd')
    check(email and password and site and '@' in email and password.strip()==password,'missing_inputs')
    site=norm(site)
    end=CLOCK()+45
    while CLOCK()<end:
        ui,fields=_login_view(d)
        if _auth_form(ui,fields):
            # Reject an occupied form or a pre-existing, different login.
            check(fields[0].get('text','') in ('','votre@email.fr'),'form_occupied')
            check(fields[1].get('text','') in ('','••••••••'),'form_occupied')
            break
        if ui and ui.has('Sign in'): raise Stop('french_required')
        time.sleep(.25)
    else: raise Stop('login_form_absent')
    _enter_field(d,0,email)
    ui,fields=_login_view(d)
    check(_auth_form(ui,fields) and fields[0].get('text')==email,'email_not_set')
    _enter_field(d,1,password)
    ui,fields=_login_view(d)
    check(_auth_form(ui,fields) and fields[0].get('text')==email,'form_changed')
    # Never inspect or compare the password after entry. Its masked value
    # varies by the installed Android accessibility framework.
    submit=ui.one('Se connecter',True)
    if not submit:
        d.scroll(ui)
        ui,fields=_login_view(d)
        check(_auth_form(ui,fields),'login_scroll_lost')
        submit=ui.one('Se connecter',True)
    check(submit,'login_submit_absent')
    times={'login_submit_epoch_ms':epoch()}
    d.click(submit)
    end=CLOCK()+110
    last='postlogin_unknown'
    last_tap=0
    count=0
    while CLOCK()<end:
        time.sleep(.20)
        ui,fields=_login_view(d)
        if not ui or not ui.nodes:
            last='postlogin_no_app'
            continue
        if _splash(ui):
            last='postlogin_loading'
            continue
        if _auth_form(ui,fields):
            last='postlogin_form'
            continue
        if _site_open(ui,site):
            times['site_ready_epoch_ms']=epoch()
            return times
        other=ui.one(re.compile(r'Chantier actif : .+'),True)
        if other:
            check(other.istext('Chantier actif : '+site),'wrong_site')
            last='postlogin_no_plan'
            continue
        tab=_plans_tab(d,ui)
        if tab and not ui.has('Aucun chantier actif'):
            if count<2 and CLOCK()-last_tap>5:
                # The dashboard always displays the active site in its header.
                # If data is not hydrated yet, allow time for the initial fetch.
                if not any(site in title for title in ui.alltexts):
                    if (epoch()-times['login_submit_epoch_ms'])<12000:
                        last='postlogin_site_loading'
                        continue
                times.setdefault('plans_tap_epoch_ms',epoch())
                count+=1
                last_tap=CLOCK()
                d.click(tab)
            last='postlogin_tab'
        elif ui.has('Aucun chantier actif'):
            last='postlogin_site_empty'
        elif ui.has('Plans'):
            last='postlogin_tab_hidden'
        else:
            last='postlogin_unknown'
    raise Stop(last)
def login(d,email,password,site):
    """Raise Stop with a public stage code or return integer timestamps only."""
    import logging
    previous=logging.root.manager.disable
    logging.disable(logging.CRITICAL)
    try:
        with open(os.devnull,'w') as sink, contextlib.redirect_stdout(sink),contextlib.redirect_stderr(sink):
            try:
                return _login(d,email,password,site)
            except Stop:
                raise
            except Exception:
                raise Stop('login_driver_error') from None
    finally:
        logging.disable(previous)
def diagnostic(d):
    """Return only structural flags and allowlisted codes, never UI text."""
    try:
        ui=d.ui()
        return dict(app=bool(ui.nodes),login=ui.has('Connexion'),splash=_splash(ui),
            tab=bool(_plans_tab(d,ui)),picker=ui.has(PSEARCH),search_b=ui.has(BSEARCH),
            nav=bool(plan_nav(ui)),site=ui.has(re.compile(r'Chantier actif : .+')),
            reader=bool(ui.reader()),error=ui.has('Réessayer'),local=ui.local(),
            explanation=ui.has(EXPLAIN),explanation_enabled=bool(ui.one(EXPLAIN,True)),
            explore=ui.has(EXPLORE),explore_enabled=bool(ui.one(EXPLORE,True)),
            elements=ui.has(ELEMENTS),compare=ui.has(COMPARE),
            panel_a=ui.has(re.compile(r'A · .+ · Page \d+')),panel_b=ui.has(re.compile(r'B · .+ · Page \d+')),
            common=ui.has(COMMON),empty=ui.has(EMPTY),partial=ui.has(PARTIAL),
            scroll=any(n.scroll for n in ui.nodes),spinner=any(n.kind.endswith('ProgressBar') for n in ui.nodes),
            buttons=sum(bool(n.button) for n in ui.nodes),fields=sum(n.kind.endswith('EditText') for n in ui.nodes))
    except Exception:
        return {'diagnostic_unavailable':True}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input',required=True,help='Local JSON file, or - for stdin')
    parser.add_argument('--serial')
    parser.add_argument('--index',type=int,help='Single one-based row, otherwise all')
    parser.add_argument('--driver',choices=['auto','adb','u2'],default='auto')
    parser.add_argument('--timeout',type=float,default=45)
    args=parser.parse_args()
    # Suppress incidental driver logging. Only aggregate state and timings leave the test.
    output=sys.stdout
    def emit(obj):
        print(json.dumps(obj,ensure_ascii=True,separators=(',',':')),file=output,flush=True)
    with open(os.devnull,'w') as silent,contextlib.redirect_stdout(silent),contextlib.redirect_stderr(silent):
        import logging
        logging.disable(logging.CRITICAL)
        try:
            if args.input=='-':
                raw=sys.stdin.read()
            else:
                with open(args.input,encoding='utf-8') as f:
                    raw=f.read()
            site,plans=read_spec(raw)
            check(args.index is None or 1<=args.index<=len(plans),'index_invalid')
            check(5<=args.timeout<=240,'timeout_invalid')
            dev=Device(args.serial,args.driver)
            success=True
            indices=[args.index] if args.index is not None else range(1,len(plans)+1)
            for i in indices:
                sheet=plans[i-1]
                row=run_one(dev,site,sheet,plans[sheet.against-1],i,args.timeout)
                emit(row)
                success=success and row['ok'] and row.get('under_5s',False)
                if not row['returned']:
                    break
            return 0 if success else 1
        except Stop as e:
            emit({'ok':False,'error':str(e)})
        except Exception:
            emit({'ok':False,'error':'setup_or_input_failed'})
        return 2
if __name__=='__main__':
    sys.exit(main())


def resume_after_restart(d,site):
    times={'login_submit_epoch_ms':epoch()}
    end=CLOCK()+68
    last='postlogin_unknown'
    last_tap=0
    count=0
    while CLOCK()<end:
        time.sleep(.20)
        ui,fields=_login_view(d)
        if not ui or not ui.nodes:
            last='postlogin_no_app'
            continue
        if _splash(ui):
            last='postlogin_loading'
            continue
        if _auth_form(ui,fields):
            if epoch()-times['login_submit_epoch_ms']<10000:
                last='postlogin_form'
                continue
            raise SessionLost('login_form')
        if _site_open(ui,site):
            times['site_ready_epoch_ms']=epoch()
            return times
        other=ui.one(re.compile(r'Chantier actif : .+'),True)
        if other:
            check(other.istext('Chantier actif : '+site),'wrong_site')
            last='postlogin_no_plan'
            continue
        tab=_plans_tab(d,ui)
        if tab and not ui.has('Aucun chantier actif'):
            if count<2 and CLOCK()-last_tap>5:
                # The dashboard always displays the active site in its header.
                # If data is not hydrated yet, allow time for the initial fetch.
                if not any(site in title for title in ui.alltexts):
                    if (epoch()-times['login_submit_epoch_ms'])<12000:
                        last='postlogin_site_loading'
                        continue
                times.setdefault('plans_tap_epoch_ms',epoch())
                count+=1
                last_tap=CLOCK()
                d.click(tab)
            last='postlogin_tab'
        elif ui.has('Aucun chantier actif'):
            last='postlogin_site_empty'
        elif ui.has('Plans'):
            last='postlogin_tab_hidden'
        else:
            last='postlogin_unknown'
    raise Stop(last)
