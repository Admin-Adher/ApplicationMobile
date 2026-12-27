"""Use the image's installed Chrome and ChromeDriver. Synthetic test only."""
import os,sys,importlib.util,urllib.request,shutil,tempfile,subprocess,socket,json,time,threading
from contextlib import closing
if os.getenv('BT_RELAY') or os.getenv('ACTIONS_ID_TOKEN_REQUEST_TOKEN'):raise RuntimeError('Unexpected permissions')
spec=importlib.util.spec_from_file_location('fixture','ios10/loopback.py')
p=importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)
assert p.fake and len(p.scope['plans'])==2
def driver(url,data=None):
    req=urllib.request.Request('http://127.0.0.1:'+str(port)+url,data=p.encode(data) if data is not None else None,headers={'Content-Type':'application/json'})
    with urllib.request.urlopen(req,timeout=75) as r:
        return json.load(r)['value']
with tempfile.TemporaryDirectory() as tmp,p.Server(('127.0.0.1',0),p.Handler) as s:
    p.address='127.0.0.1:'+str(s.server_port)
    threading.Thread(target=s.serve_forever,daemon=True).start()
    with closing(socket.socket()) as sock:
        sock.bind(('127.0.0.1',0))
        port=sock.getsockname()[1]
    process=subprocess.Popen([shutil.which('chromedriver'),'--port='+str(port)],stderr=None,stdout=subprocess.DEVNULL)
    try:
        for i in range(60):
            try:
                if driver('/status')['ready']:break
            except Exception:time.sleep(.25)
        args=['--headless=new','--disable-background-networking','--disable-sync','--no-first-run','--disable-extensions','--disable-dev-shm-usage','--remote-debugging-pipe']
        started=driver('/session',{'capabilities':{'alwaysMatch':{'browserName':'chrome','goog:chromeOptions':{'args':args}}}})
        session='/session/'+started['sessionId']
        print('Chrome',started['capabilities']['browserVersion'])
        for w,h in ((360,800),(390,844),(768,1024),(1440,900)):
            p.traces['mac']=p.Trace()
            driver(session+'/goog/cdp/execute',{'cmd':'Emulation.setDeviceMetricsOverride','params':{'width':w,'height':h,'mobile':w<800,'deviceScaleFactor':1}})
            driver(session+'/url',{'url':'http://'+p.address+p.prefix+'mac/'})
            for i in range(80):
                outcome=driver(session+'/execute/sync',{'script':'return [window.outcome,innerWidth,innerHeight]','args':[]})
                if outcome[0]:break
                time.sleep(.25)
            print(w,h,outcome,flush=True)
            assert outcome==['PASS_WEBKIT',w,h] and len(p.traces['mac'].rows)==2
        req=urllib.request.Request('http://127.0.0.1:'+str(port)+session,method='DELETE')
        with urllib.request.urlopen(req,timeout=10):pass
    finally:
        s.shutdown()
        process.terminate()
        process.wait(timeout=10)
