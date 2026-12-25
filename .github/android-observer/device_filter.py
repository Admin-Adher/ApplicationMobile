"""Install before btproof_hooks. Filter inside the authenticated app; never emit titles."""
import logging,contextlib,os,time

def install(driver):
    if getattr(driver,'_selector_filter_installed',False): return
    original=driver.find_row
    def accelerated(d,s,second):
        field=driver.BSEARCH if second else driver.PSEARCH
        def screen(u):
            return u.one(field) and (u.title(driver.COMPARE) and u.reader() if second else u.title(driver.PICK))
        ui,_=driver.soon(d,screen,'missing_picker')
        if not second:
            all_sites=ui.one(driver.re.compile(r'Tout le chantier \(\d+\)'),True)
            if all_sites:
                d.click(all_sites)
                time.sleep(.2)
                ui,_=driver.soon(d,screen,'picker_lost')
        else:
            time.sleep(.38)
            d.hide_keyboard()
            ui,_=driver.soon(d,screen,'picker_lost')
        def ready(ui):
            if not screen(ui): return None
            row=driver.pick_match(s,second)(ui)
            return row if row and row.box[3]-row.box[1]>=12*d.scale else None
        row=ready(ui)
        if not row and d.fast and any(n.kind=='android.widget.EditText' and n.istext(field) for n in ui.nodes):
            previous=logging.root.manager.disable
            logging.disable(logging.CRITICAL)
            try:
                with open(os.devnull,'w') as sink, contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
                    box=d.fast(packageName=driver.PKG,className='android.widget.EditText',description=field)
                    if box.count==1:
                        box.set_text(s.label if second else s.name,timeout=1)
                        time.sleep(.24)
                        d.hide_keyboard()
            except Exception:
                # The original implementation can still scroll a picker when
                # query input is unavailable through accessibility.
                pass
            finally:
                logging.disable(previous)
            ui,_=driver.soon(d,screen,'picker_lost')
            row=ready(ui)
        if row:
            time.sleep(.105)
            again=ready(d.ui())
            if again and again.box==row.box: return again
        if row: return original(d,s,second)
        raise driver.Stop('search_no_exact_b' if second else 'search_no_exact_a')
    driver.find_row=accelerated
    driver._selector_filter_installed=True
