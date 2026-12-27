"""Use the image's installed Chrome and ChromeDriver. Synthetic test only."""
import os,sys,importlib.util,urllib.request,shutil,tempfile,subprocess,socket,json,time,threading
from contextlib import closing
import base64, pathlib
if os.getenv("ACTIONS_ID_TOKEN_REQUEST_TOKEN"):raise RuntimeError('Synthetic only')
def driver(url,data=None):
    req=urllib.request.Request('http://127.0.0.1:'+str(port)+url,data=json.dumps(data).encode() if data is not None else None,headers={'Content-Type':'application/json'})
    with urllib.request.urlopen(req,timeout=75) as r:
        return json.load(r)['value']
with tempfile.TemporaryDirectory() as tmp:
    subprocess.run(['node','printing/fixtures.mjs',tmp],check=True)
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

        for lang,count in [('fr',6),('en',24),('es',7)]:
            driver(session+'/url',{'url':(pathlib.Path(tmp)/(lang+'.html')).as_uri()})
            def cdp(method,**opts):
                return driver(session+'/goog/cdp/execute',{'cmd':method,'params':opts})
            cdp('Emulation.setEmulatedMedia',media='print')
            check=driver(session+'/execute/sync',{'script':'''return [
                Array.from(document.images).filter(x=>x.complete&&x.naturalHeight>0&&x.getBoundingClientRect().width>0).length,
                document.querySelectorAll('.photo-item').length,
                (document.body.innerText.match(/EventMark[0-9]+/g)||[]).length,
                Array.from(document.querySelectorAll('.photo-item')).every(x=>getComputedStyle(x).breakInside.startsWith('avoid')&&x.clientWidth+1>=x.scrollWidth)
            ]''','args':[]})
            print(lang,'decoded, rows, history, print CSS',check,flush=True)
            assert check==[count,(count+2)//3,16,True]
            pdf=base64.b64decode(cdp('Page.printToPDF',printBackground=True,preferCSSPageSize=True,paperWidth=8.27,paperHeight=11.69)['data'])
            assert pdf.startswith(b'%PDF-') and len(pdf)>15000 and b'%%EOF' in pdf[-100:]
            print(lang,'PDF bytes',len(pdf))
            if shutil.which('pdftotext'):
                report=subprocess.check_output(['pdftotext','-layout','-','-'],input=pdf).decode()
                assert all(report.count('EventMark%02d'%i)==1 for i in range(16))
                print(lang,'16 events extracted once')
        req=urllib.request.Request('http://127.0.0.1:'+str(port)+session,method='DELETE')
        with urllib.request.urlopen(req,timeout=10):pass
    finally:
        process.terminate()
        process.wait(timeout=10)
