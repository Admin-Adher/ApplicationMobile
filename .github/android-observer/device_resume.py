"""Optional adapter for btqa-driver.py, on the disposable signed APK emulator only.

Attach with install(driver) before run_one(). Resuming an already foreground
BuildTrack app triggers its normal foreground reconciliation. A nudge alone
does not count as a successful refresh. Always correlate with backend logs.
No credentials, screenshots, dumps or record content are emitted.
"""
import re, time

def install(driver):
    if getattr(driver,'_wake_hook',False):
        return
    original = driver.find_row

    def before_tap(d,s,second):
        row=original(d,s,second)
        driver.check(getattr(d, 'fast', None) is not None, 'fast_observer_required')
        serial=d.call('get-serialno').decode().strip()
        driver.check(re.fullmatch('emulator-[0-9]+',serial) is not None, 'wrong_device')
        driver.check(d.call('shell','getprop','ro.kernel.qemu').strip()==b'1'
                     or d.call('shell','getprop','ro.boot.qemu').strip()==b'1','wrong_device')
        driver.check(driver.PKG=='com.buildtrack.app','wrong_package')
        pid=d.call('shell','pidof','-s',driver.PKG).strip()
        driver.check(pid.isdigit(),'wrong_process')
        find=driver.pick_match(s,second)
        def same(ui):
            if second:
                if not (ui.title(driver.COMPARE) and ui.reader() and ui.has(driver.BSEARCH)):
                    return None
            elif not (ui.title(driver.PICK) and ui.has(driver.PSEARCH)):
                return None
            current=find(ui)
            return current if current and current.box[3]-current.box[1]>=12*d.scale else None
        if not same(d.ui()): original(d,s,second)
        d.call('shell','input','keyevent','KEYCODE_HOME')
        # Wait beyond the foreground refresh debounce.
        time.sleep(5.5)
        # Match launcher flags. Do not clear, restart or send a deep link.
        d.call('shell','am','start','-a','android.intent.action.MAIN','-c',
            'android.intent.category.LAUNCHER','-f','0x10200000',
            '-n',driver.PKG+'/.MainActivity')
        driver.check(d.call('shell','pidof','-s',driver.PKG).strip()==pid,'process_restarted')
        # Do not reuse a pre-resume coordinate. A ranking or row-count
        # change may leave the correct picker open on a different row.
        for attempt in range(2):
            end=time.monotonic()+3.4
            previous=None
            while time.monotonic()<end:
                node=same(d.ui())
                if node and previous==node.box:
                    return node
                previous=node.box if node else None
                time.sleep(.09)
            if attempt==0:
                original(d,s,second)
        raise driver.Stop('picker_lost_after_resume')

    driver.find_row=before_tap
    driver._wake_hook=True
