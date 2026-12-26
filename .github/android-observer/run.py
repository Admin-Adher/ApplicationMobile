"""Disposable, read-only instrumented session. Never print HTTP responses or UI trees."""
import sys,os,re,contextlib,json,time,logging,subprocess,secrets,urllib.request,urllib.error,urllib.parse
import device_reader as dr
import device_resume,device_filter
logging.disable(logging.CRITICAL)

def emit(**obj):
    print(json.dumps(obj,separators=(',',':'),ensure_ascii=True),file=out,flush=True)
def request(action, pw=None):
    url=os.environ['PROJECT'].rstrip('/')+'/functions/v1/'+os.environ['QA_CHECK']
    audience='urn:buildtrack:device:'+os.environ['GITHUB_RUN_ID']
    gh=urllib.request.Request(os.environ['ACTIONS_ID_TOKEN_REQUEST_URL']+'&audience='+urllib.parse.quote(audience,safe=''),headers={'Authorization':'bearer '+os.environ['ACTIONS_ID_TOKEN_REQUEST_TOKEN']})
    with urllib.request.urlopen(gh,timeout=12) as res:
        token=json.load(res)['value']
    body=json.dumps({'oidc':token,'op':action,'password':pw}).encode()
    anon=os.environ['PUBLIC_KEY']
    headers={'Content-Type':'application/json','Authorization':'Bearer '+anon,'apikey':anon}
    req=urllib.request.Request(url,data=body,headers=headers)
    with urllib.request.urlopen(req,timeout=45) as res:
        return json.load(res)
def confirm():
    pw=secrets.token_urlsafe(27)+'!1Qa'
    deadline=time.monotonic()+640
    state='new'
    while time.monotonic()<deadline:
        try:
            a=request(state,pw if state=='new' else None)
            if a.get('ok') and state=='new':
                emit(stage='waiting_for_restricted_access')
                state='ready'
            elif a.get('ready') and state=='ready':
                return a['login'],pw,a['spec']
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
def summary(d,s,other,site):
    try:
        ui=d.ui()
        names=ui.alltexts
        result=dr.diagnostic(d)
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
def main():
    dr.check(dr.DIRECT_READER, 'direct_mode_required')
    email,pw,spec=confirm()
    site,plans=dr.read_spec(json.dumps(spec))
    dr.check(len(plans)==35,'missing_coverage')
    device_filter.install(dr)
    device_resume.install(dr)
    d=dr.Device('emulator-5554','u2')
    order=[int(i) for i in os.environ['PLAN_ORDER'].split(',')]
    dr.check(order and len(order)==len(set(order)) and all(1<=n<=len(plans) for n in order),'invalid_order')
    first=order[0]
    consecutive_failures=0
    d.call('shell','svc','power','stayon','true')
    misses=0
    failures=0
    for i in order:
        a=plans[i-1]
        b=plans[a.against-1]
        try:
            if i!=first:
                dr.check(d.call('get-serialno').strip()==b'emulator-5554' and
                  (d.call('shell','getprop','ro.kernel.qemu').strip()==b'1' or d.call('shell','getprop','ro.boot.qemu').strip()==b'1'),'isolated_avd_only')
                dr.check(os.environ.get('GITHUB_ACTIONS')=='true' and os.environ.get('BUILD')=='candidate','candidate_only')
                d.call('shell','am','force-stop',dr.PKG)
                state=subprocess.run(['adb','-s','emulator-5554','shell','pidof','-s',dr.PKG],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=8)
                dr.check(state.returncode in (0,1) and not state.stdout.strip(),'process_not_stopped')
                d.call('shell','am','start','-a','android.intent.action.MAIN','-c','android.intent.category.LAUNCHER','-n',dr.PKG+'/.MainActivity')
            emit(stage='process_cold',index=i,t=dr.epoch(),first=i==first)
            if i==first:
                timing=dr.login(d,email,pw,site)
                del email,pw
            else:
                timing=dr.resume_after_restart(d,site)
        except dr.Stop as e:
            emit(stage='access',index=i,error=str(e),view=summary(d,a,b,site))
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
            d.call('logcat','-c')
            row=dr.run_one(d,site,a,b,i,45)
        finally:
            dr.stop_reading=orig
        emit(stage='observation',row=row)
        try:
            trace=subprocess.run(['adb','-s','emulator-5554','logcat','-d','-s','ReactNativeJS:I'],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=8)
            events=re.findall(rb'BT_TEST_CLOCK_(auth|request|fetch|headers|binary|response|page|draw|decoded|second|panel|summary|elements)_(\d{13})',trace.stdout)
            emit(stage='timeline',index=i,events=[[n.decode(),int(t)] for n,t in events][:40])
            del trace
        except Exception:
            emit(stage='timeline_unavailable',index=i)
        if not (row['ui_valid'] and row['timings_within_budget']): misses+=1
        if not row['ui_complete']:
            emit(stage='ui_check',view=saved)
            failures+=1
            if i==first and (not row.get('direct') or 'reader_end_epoch_ms' not in row):
                emit(stage='direct_reader_unavailable',index=i)
                return 8
            # Skip a genuinely ambiguous picker without choosing any row.
            if row.get('error')=='ambiguous_control' and row.get('phase') not in ('select_a','select_b'): return 3
            if row.get('error') in ('wrong_site','session_lost','session_expired','wrong_device','wrong_package'): return 3
        else:
            failures=0
        consecutive_failures = consecutive_failures + 1 if row.get('error') in ('read_failed','compare_read_failed') else 0
        if consecutive_failures >= 3:
            emit(stage='service_read_unavailable',index=i)
            return 7
        if i!=order[-1]:
            # Keep the instrumented reader running through both complete
            # actions. Only after recording them stop the disposable test app.
            dr.check(d.call('get-serialno').strip()==b'emulator-5554' and dr.PKG=='com.buildtrack.app','wrong_device')
            d.call('shell','am','force-stop',dr.PKG)
            cool_down=100 if consecutive_failures else 55
            emit(stage='rest_between_launches',seconds=cool_down,index=i)
            time.sleep(cool_down)
    emit(stage='completed',misses=misses)
    return 6 if misses else 0
out=sys.stdout
if __name__=='__main__':
    with open(os.devnull,'w') as silent,contextlib.redirect_stdout(silent),contextlib.redirect_stderr(silent):
        try:
            rc=main()
        except dr.Stop as e:
            emit(error=str(e),stage='observer')
            rc=4
        except Exception as e:
            emit(stage='exception',kind=type(e).__name__)
            rc=5
    sys.exit(rc)
    
