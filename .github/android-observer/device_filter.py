"""Install before btproof_hooks. Filter inside the authenticated app; never emit titles."""
import logging,contextlib,os,time

def install(driver):
    if getattr(driver,'_selector_filter_installed',False): return
    original=driver.find_row
    def accelerated(d,s,second):
        field=driver.BSEARCH if second else driver.PSEARCH
        def screen(u):
            return driver.picker_screen(u,second)
        ui,_=driver.soon(d,screen,'missing_picker')
        if not second:
            ui,all_sites=driver.observe(d,lambda u:screen(u) and u.one(driver.re.compile(r'Tout le chantier \(\d+\)'),True),initial=ui)
            driver.check(screen(ui),'picker_lost')
            if all_sites:
                d.click(all_sites)
                time.sleep(.2)
                ui,_=driver.soon(d,screen,'picker_lost')
        else:
            time.sleep(.38)
            d.hide_keyboard()
            ui,_=driver.soon(d,screen,'picker_lost')
        def ready(ui):
            return driver.pick_targets(ui,s,second,d.scale)
        def stable():
            end=time.monotonic()+3.5
            last=None
            while time.monotonic()<end:
                before=getattr(d,'ambiguous_frames',0)
                u,group=driver.observe(d,ready,end)
                if before!=getattr(d,'ambiguous_frames',0): last=None
                signature=driver.pick_signature(group)
                if group and last==signature: return group[-1]
                last=signature
                time.sleep(.09)
            return None
        ui,group=driver.observe(d,ready,initial=ui)
        driver.check(screen(ui),'picker_lost')
        if second and group:
            n=stable()
            if n: return n
        candidates=[n for n in ui.nodes if n.kind=='android.widget.EditText']
        if not (d.fast and len(candidates)==1 and candidates[0].istext(field)):
            return original(d,s,second)
        def change(value):
            previous=logging.root.manager.disable
            logging.disable(logging.CRITICAL)
            try:
                with open(os.devnull,'w') as sink, contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
                    box=d.fast(packageName=driver.PKG,className='android.widget.EditText')
                    if box.count!=1: return False
                    box.set_text(value,timeout=2)
                    time.sleep(.45)
                    d.hide_keyboard()
                    return box.get_text(timeout=2)==value
            except Exception:
                return False
            finally:
                logging.disable(previous)
        query=(s.label.split(' ')[-1] if second else s.name[:64])
        if len(query)<3: query=max((s.label if second else s.name).split(),key=len)
        if change(query):
            n=stable()
            if n: return n
            try:
                return original(d,s,second)
            except driver.Stop as ex:
                if str(ex) not in ('missing_b_row','missing_a_row','list_unavailable','list_small'): raise
        # The same title can occur in multiple buildings. Keep full label matching
        # for both the filtered rows and the normal whole-site traversal.
        driver.soon(d,screen,'picker_lost')
        change('')
        ui,_=driver.soon(d,screen,'picker_lost')
        return original(d,s,second)
    driver.find_row=accelerated
    driver._selector_filter_installed=True

