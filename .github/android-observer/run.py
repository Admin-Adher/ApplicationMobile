"""Disposable, read-only instrumented session. Never print HTTP responses or UI trees."""
import sys,os,re,contextlib,json,time,logging,subprocess,secrets,urllib.request,urllib.error,urllib.parse
import select
import device_reader as dr
import device_resume,device_filter
import v3_evidence as evidence
logging.disable(logging.CRITICAL)

def emit(**obj):
    print(json.dumps(obj,separators=(',',':'),ensure_ascii=True),file=out,flush=True)
from identity import request

def confirm():
    deadline=time.monotonic()+900
    emit(stage='waiting_for_restricted_access')
    while time.monotonic()<deadline:
        try:
            a=request('ready')
            if a.get('ready') is True and re.fullmatch(r'[a-zA-Z0-9_-]{36}!1Qa', a['challenge']):
                return a['login'],a['challenge'],a['spec']
        except urllib.error.HTTPError as ex:
            code='http'
            try:
                payload=json.load(ex)
                if payload.get('stage') in ('issuer','binding','init','auth','scope','expired','method','fetch','invalid'):
                    code=payload['stage']
            except Exception:
                pass
            emit(stage='check',status=ex.code,reason=code,legacy=os.environ['PUBLIC_KEY'].startswith('eyJ'))
        except Exception:
            emit(stage='setup_transport_failed')
        time.sleep(8)
    raise dr.Stop('activation_timeout')
# Diagnostics are separate from v3_evidence. Never use these flags to certify a
# read. Query markers describe failure paths, not necessarily the final result.
ACCESS_EVENTS=('config','session','queue','legacy','aborted','timeout','invalid','auth',
               'forbidden','limited','server','other','denied','cache','empty')
ACCESS_FILTER=('^(BT_QA_ACCESS_('+'|'.join(ACCESS_EVENTS)+')|'
               'BT_V3_d1(plans|reserves)_[0-9]{1,14}_[0-9]{1,14}_[0-9]{13}_[0-9]{13}_0)$')

def access_flags(raw):
    flags={'available':True}
    for line in raw.split(b'\n'):
        marker=line.removesuffix(b'\r')
        if not re.fullmatch(ACCESS_FILTER.encode('ascii'),marker):
            continue
        if marker.startswith(b'BT_V3_d1'):
            flags['plans_accepted' if marker.startswith(b'BT_V3_d1plans_') else 'reserves_accepted']=True
        else:
            for name in ACCESS_EVENTS:
                if marker==b'BT_QA_ACCESS_'+name.encode('ascii'):
                    flags[name]=True
    return flags

def access_trace(d):
    unavailable={'available':False}
    try:
        if not (d.adb==['adb','-s','emulator-5554'] and d.fast.serial=='emulator-5554'
                and dr.PKG=='com.buildtrack.app' and dr.DIRECT_READER
                and os.environ.get('GITHUB_ACTIONS')=='true' and os.environ.get('BUILD')=='candidate'
                and os.environ.get('QA_COLD_BUILD_CHECKED')=='1' and os.environ.get('QA_D1_LOAD')=='1'):
            return unavailable
        pid=d.call('shell','pidof','-s',dr.PKG).strip()
        if not re.fullmatch(rb'[1-9][0-9]{0,8}',pid):
            return unavailable
        raw=d.call('logcat','-d','-v','raw','--pid='+pid.decode('ascii'),'-e',ACCESS_FILTER,'-s','ReactNativeJS:I')
        if d.call('shell','pidof','-s',dr.PKG).strip()!=pid:
            return unavailable
        return access_flags(raw)
    except Exception:
        return unavailable

def access_screen(d,site):
    # Reuse the failure summary's first hierarchy. The empty-list layouts
    # have a top Plans heading with a plain site switcher below it.
    src=d.fast.dump_hierarchy(compressed=False,pretty=False)
    ui=dr.UI(src,d.size)
    top=[n for n in ui.nodes if n.center()[1]<d.size[1]*.27]
    tab=dr._plans_tab(d,ui)
    return ui,dict(
        plans_heading=any(not n.button and n.istext('Plans') for n in top),
        plain_site_switch=any(n.button and any(v==site or v.startswith((site+', ',site+' '))
                                              for v in n.labels) for n in top),
        tab_selected=bool(tab and any(n.get('package')==dr.PKG and n.get('selected')=='true'
            and n.get('clickable')=='true' and n.get('visible-to-user')!='false'
            and dr.bounds(n.get('bounds',''))==tab.box for n in dr.ET.fromstring(src).iter('node'))))

def summary(d,s,other,site,*,postlogin=False):
    try:
        ui,access=access_screen(d,site) if postlogin else (d.ui(),{})
        names=ui.alltexts
        result=dr.diagnostic(d)
        result.update(access)
        result.update(
          site_exact=any(site in x for x in names),
          site_button=any('Chantier actif' in x for x in names),
          site_matches=bool(ui.one('Chantier actif : '+site,True)),
          seen_a=any(s.name in x for x in names),
          seen_b=any(other.name in x for x in names),
          picker_label=any('Choisir un plan' in x for x in names),
          understand=any('Comprendre le plan' in x for x in names),
          pick_a=any(s.picker in x for x in names),
          sub=any(dr.joined(s.label,s.detail) in x for x in names),
          reader_title=any(dr.joined(site,s.label,s.detail)==x for x in names),
          cmp_title=ui.has(dr.COMPARE),title_page=any('Page 1' in x for x in names),
          try_again=any('Réessayer' in x for x in names), login_button=any('Se connecter' in x for x in names),
          any_plans=any('Plans' in x for x in names),no_project=ui.has('Aucun chantier actif'),
          plans_suffix=any(x.startswith('Plans,') for x in names), forgot=any('oublié' in x for x in names),
          login_with_email=any('mail' in x.lower() for x in names),
          nav_btn=any('Choisir un plan' in v for n in ui.nodes if n.button for v in n.labels),
          labelled_buttons=sum(1 for n in ui.nodes if n.button and n.labels),
          auth_failure=any(any(f in t.lower() for f in ('incorrect','impossible','invalide','erreur','introuvable')) for t in names))
        return result
    except Exception: return {'unknown':True}
def stop_process(d):
    dr.check(d.call('get-serialno').strip()==b'emulator-5554' and dr.PKG=='com.buildtrack.app','wrong_device')
    dr.check(d.call('shell','getprop','ro.kernel.qemu').strip()==b'1'
             or d.call('shell','getprop','ro.boot.qemu').strip()==b'1','isolated_avd_only')
    dr.check(os.environ.get('GITHUB_ACTIONS')=='true' and os.environ.get('BUILD')=='candidate','candidate_only')
    d.call('shell','am','force-stop',dr.PKG)
    state=subprocess.run(['adb','-s','emulator-5554','shell','pidof','-s',dr.PKG],
                         stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=8)
    dr.check(state.returncode in (0,1) and not state.stdout.strip(),'process_not_stopped')

class RenderSignal:
    """Optional wake-up hints for negative checks in the isolated emulator.

    Never authorizes a tap, changes the timer, or replaces the full hierarchy,
    screenshot or post-run trace. Never writes log contents to disk or stdout.
    The foreground hook independently verifies both the process and each row.
    """
    markers=re.compile(rb'BT_TEST_CLOCK_(fetch|headers|response|draw|decoded|elements|second|panel|summary)_(\d{13})$')
    wake={'open_timeout':(b'decoded',), 'explore_not_ready':(b'elements',),
          'compare_timeout':(b'second',b'panel',b'summary')}
    def __init__(self,d):
        self.proc=None
        self.pending=b''
        self.inflight=False
        self.waits=0
        self.woken=0
        self.failed=False
        if not (getattr(d,'adb',None)==['adb','-s','emulator-5554'] and d.fast
                and dr.PKG=='com.buildtrack.app' and dr.DIRECT_READER
                and os.environ.get('GITHUB_ACTIONS')=='true'
                and os.environ.get('BUILD')=='candidate'):
            return
        pid=d.call('shell','pidof','-s',dr.PKG).strip()
        dr.check(pid.isdigit(),'wrong_process')
        try:
            self.proc=subprocess.Popen(d.adb+['logcat','-v','raw','--pid='+pid.decode('ascii'),
                    '-e','BT_TEST_CLOCK_','-s','ReactNativeJS:I'],
                    stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                    stdout=subprocess.PIPE,bufsize=0)
        except OSError:
            self.failed=True
    def close(self):
        p,self.proc=self.proc,None
        self.pending=b''
        if p is None: return
        try:
            p.terminate()
            try: p.wait(timeout=.5)
            except subprocess.TimeoutExpired:
                p.kill()
                p.wait(timeout=1)
        except (OSError,subprocess.TimeoutExpired):
            self.failed=True
        finally:
            p.stdout.close()
    def consume(self,data,phase):
        lines=(self.pending+data).split(b'\n')
        self.pending=lines.pop()[-64:]
        wake=False
        for line in lines:
            match=self.markers.fullmatch(line.strip())
            if not match: continue
            event=match.group(1)
            self.inflight=event==b'fetch'
            if event in self.wake[phase]: wake=True
        return wake
    def pause(self,phase,normal,slow,deadline):
        start=dr.CLOCK()
        end=min(start+normal,deadline)
        if self.proc and phase in self.wake:
            self.waits+=1
            try:
                stream=self.proc.stdout
                while True:
                    # The slower cadence is only for a live transfer. If no
                    # matching markers arrive, use the normal poll interval.
                    stop=min(start+slow,deadline) if self.inflight else end
                    delay=stop-dr.CLOCK()
                    if delay<=0 or not select.select([stream],[],[],delay)[0]: return
                    data=os.read(stream.fileno(),4096)
                    if not data: raise EOFError
                    if self.consume(data,phase):
                        self.woken+=1
                        return
            except (OSError,EOFError,ValueError):
                self.failed=True
                self.close()
        remaining=end-dr.CLOCK()
        if remaining>0: time.sleep(remaining)

def main(*,require_full_series=False):
    dr.check(dr.DIRECT_READER, 'direct_mode_required')
    email,pw,spec=confirm()
    site,plans=dr.read_spec(json.dumps(spec))
    dr.check(len(plans)==35,'missing_coverage')
    order=[int(i) for i in os.environ['PLAN_ORDER'].split(',')]
    dr.check(order and len(order)==len(set(order)) and all(1<=n<=len(plans) for n in order),'invalid_order')
    cold_build=os.environ.get("QA_COLD_BUILD_CHECKED")=="1" and os.environ.get("BUILD")=="candidate" and os.environ.get("GITHUB_ACTIONS")=="true"
    if require_full_series:
        dr.check(cold_build and os.environ.get('QA_D1_LOAD')=='1','missing_verification')
        dr.check(evidence.full_coverage(order,[p.against for p in plans]),'missing_coverage')
    device_filter.install(dr)
    device_resume.install(dr)
    d=dr.Device('emulator-5554','u2')
    first=order[0]
    consecutive_failures=0
    d.call('shell','svc','power','stayon','true')
    misses=0
    passed=[]
    load = os.environ.get("QA_D1_LOAD") == "1"
    for i in order:
        a=plans[i-1]
        b=plans[a.against-1]
        try:
            if i!=first:
                stop_process(d)
                d.call('shell','am','start','-a','android.intent.action.MAIN','-c','android.intent.category.LAUNCHER','-n',dr.PKG+'/.MainActivity')
            emit(stage='process_cold',index=i,t=dr.epoch(),first=i==first)
            if i==first:
                timing=dr.login(d,email,pw,site)
                del email,pw
            else:
                timing=dr.resume_after_restart(d,site)
        except dr.Stop as e:
            if isinstance(e,dr.SessionLost):
                # The launch failed before a timed action. Record only the
                # trigger on its failed observation and stop without rereading.
                emit(stage='access',index=i,error=str(e),view={})
                emit(stage='observation',row=dr.assess(dict(index=i,against=a.against,phase='access',
                     error=str(e),returned=False,verified_v3=False,**dr.session_diagnostic(e))))
                return 2
            postlogin=str(e).startswith('postlogin_')
            view=summary(d,a,b,site,postlogin=postlogin)
            if postlogin: view['query']=access_trace(d)
            emit(stage='access',index=i,error=str(e),view=view)
            if i==first or not str(e).startswith('postlogin_'): return 2
            misses+=1
            time.sleep(20)
            continue
        emit(stage='signed_in',index=i,times=timing)
        # Allow Android splash/overlay transitions to finish. The timer
        # starts at selection and still includes all actual read work.
        time.sleep(1.0)
        saved={}
        def before_close(dev):
            saved.update(summary(dev,a,b,site))
            orig(dev)
        orig=dr.stop_reading
        dr.stop_reading=before_close
        try:
            pid=d.call('shell','pidof','-s',dr.PKG).strip()
            dr.check(pid.isdigit(),'wrong_process')
            d.call('logcat','-c')
            signal=RenderSignal(d)
            try:
                d.render_signal=signal
                row=dr.run_one(d,site,a,b,i,45)
            finally:
                d.render_signal=None
                signal.close()
            row.update(signal_waits=signal.waits,signal_wakes=signal.woken,
                       signal_fallback=signal.failed)
        finally:
            dr.stop_reading=orig
        # Only the current process may corroborate this UI observation. Wait
        # briefly outside both measured intervals for an overlapping request
        # still in flight. Never trigger a new fetch or retry a failed tap.
        trace=b''
        proof=evidence.inspect(trace,require_d1=True,require_load=load)
        verified_process=False
        try:
            # Keep the 15 s transport window for outstanding accepted D1 reads.
            # This does not extend the UI budget or change a recorded interval.
            for delay in (0,0.5,1.5,2.0,4.0,7.0):
                if delay: time.sleep(delay)
                raw=subprocess.run(['adb','-s','emulator-5554','logcat','-d','-v','raw','--pid='+pid.decode('ascii'),'-s','ReactNativeJS:I'],
                    stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=8)
                if raw.returncode: break
                trace=raw.stdout
                proof=evidence.inspect(trace,require_d1=True,require_load=load)
                if not row.get('ui_valid') or not proof['unique_reads'] or all(proof[k]['sync_reads'] for k in evidence.ACTIONS):
                    break
            verified_process=d.call('shell','pidof','-s',dr.PKG).strip()==pid
        except Exception:
            pass
        proof.update(cold_build=cold_build,same_process=verified_process)
        certified=cold_build and verified_process and evidence.certify(row,proof,require_d1=True,require_load=load)
        row.update(verified_v3=certified,proof=proof)
        if certified:
            passed.append(i)
            row.update(ok=True,under_5s=True,unverified=[])
        else:
            misses+=1
        emit(stage='observation',row=row)
        try:
            events=re.findall(rb'BT_TEST_CLOCK_(auth|request|fetch|headers|binary|response|page|draw|decoded|second|panel|summary|elements)_(\d{13})',trace)
            counts={key.lower():trace.count(('BT_TEST_'+key).encode()) for key in
                    ('SOCKET_attempt','SOCKET_kept','SOCKET_restart','STREAM_kept','STREAM_rejoin')}
            catalog=re.findall(rb'BT_TEST_CATALOG_(disabled|inactive|quota|unavailable|ready)\b',trace)
            action=re.findall(rb'BT_TEST_ACTION_(ready|pending|busy|offline|unavailable|error)\b',trace)
            file_statuses=re.findall(rb'(?m)^BT_TEST_FILE_HTTP_([1-5]\d\d)\r?$',trace)
            emit(stage='timeline',index=i,events=[[n.decode(),int(t)] for n,t in events][:40],
                 file_http=[int(status) for status in file_statuses[:8]],
                 catalog=[s.decode() for s in catalog[-1:]], action=[s.decode() for s in action[-1:]],**counts)
            del trace
        except Exception:
            emit(stage='timeline_unavailable',index=i)
        if not row['ui_complete']:
            unsafe=row.get('error') in dr.SECURITY_STOP or row.get('return_error') in dr.SECURITY_STOP
            emit(stage='ui_check',view=saved or ({} if unsafe else summary(d,a,b,site)))
            if unsafe: return 3
            if i==first and (not row.get('direct') or 'reader_end_epoch_ms' not in row):
                emit(stage='direct_reader_unavailable',index=i)
        # A failed observation is never recovered with an extra tap. Verify
        # a full process stop even when the last row could not be closed.
        if i!=order[-1] or not row.get('returned'):
            stop_process(d)
        consecutive_failures = consecutive_failures + 1 if row.get('error') in ('read_failed','compare_read_failed') else 0
        if consecutive_failures >= 3:
            emit(stage='service_read_unavailable',index=i)
            return 7
        if i!=order[-1]:
            # Keep the instrumented reader running through both complete
            # actions. Only after recording them stop the disposable test app.
            # Only shorten idle time *after* a clean, fully stopped process.
            # Keep all retry, security, UI, transfer and timeout checks.
            cool_down=65 if consecutive_failures else (4 if load and row.get('ui_valid') and row.get('returned') else 15)
            emit(stage='rest_between_launches',seconds=cool_down,index=i)
            time.sleep(cool_down)
    emit(stage='completed',misses=misses)
    references=[plans[i-1].against for i in passed]
    complete=evidence.full_coverage(order,passed) and evidence.full_coverage(order,references)
    return 0 if not misses and complete else 6
out=sys.stdout
if __name__=='__main__':
    with open(os.devnull,'w') as silent,contextlib.redirect_stdout(silent),contextlib.redirect_stderr(silent):
        try:
            rc=main(require_full_series=True)
        except dr.Stop as e:
            emit(error=str(e),stage='observer')
            rc=4
        except Exception as e:
            emit(stage='exception',kind=type(e).__name__)
            rc=5
    sys.exit(rc)
    
