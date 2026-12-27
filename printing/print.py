"""Use the image's installed Chrome and ChromeDriver. Synthetic test only."""
import os,sys,importlib.util,urllib.request,shutil,tempfile,subprocess,socket,json,time,threading
from contextlib import closing
import base64, pathlib, unicodedata
if os.getenv("ACTIONS_ID_TOKEN_REQUEST_TOKEN"):raise RuntimeError('Synthetic only')
loopback=urllib.request.build_opener(urllib.request.ProxyHandler({}))
def driver(url,data=None):
    req=urllib.request.Request('http://127.0.0.1:'+str(port)+url,data=json.dumps(data).encode() if data is not None else None,headers={'Content-Type':'application/json'})
    with loopback.open(req,timeout=75) as r:
        return json.load(r)['value']
with tempfile.TemporaryDirectory() as tmp:
    subprocess.run(['node','printing/fixtures.mjs',tmp],check=True)
    controller=(pathlib.Path(tmp)/'controller.js').read_text(encoding='utf-8')
    def cdp(method,**opts):
        return driver(session+'/goog/cdp/execute',{'cmd':method,'params':opts})
    def evaluate(source):
        result=cdp('Runtime.evaluate',expression=source,awaitPromise=True,returnByValue=True,timeout=20000)
        if 'exceptionDetails' in result:
            raise RuntimeError('Chrome evidence evaluation failed')
        return result['result']['value']
    def inspect(captions):
        return evaluate('''((captions)=>{
          const nodes=[...document.querySelectorAll('[data-bt-label]')];
          const marks=[...document.querySelectorAll('[data-bt-mark]')];
          const expectedPaths={dot:'M-1 0 H1',text:'M-3 -3 H3 M0 -3 V3',rect:'M-3 -3 H3 V3 H-3 Z',
            arrow:'M-3 3 L3 -3 M-1 -3 H3 V1',measure:'M-4 0 H4 M-2 -2 L-4 0 L-2 2 M2 -2 L4 0 L2 2'};
          if (nodes.length!==captions.length || marks.length!==captions.length) return false;
          return captions.every(({label,key,tool,title},index)=>{
            const node=nodes[index],mark=marks[index],rect=node.getBoundingClientRect();
            const n=key.split('-')[1];
            const shape=mark.querySelector(tool==='pen'?'polyline':'path');
            const bounds=shape?.getBoundingClientRect();
            return node.dataset.btLabel===key && mark.dataset.btMark===key &&
              node.innerText===n+'. '+title+' · '+label && rect.width>0 && rect.height>0 &&
              node.scrollWidth<=node.clientWidth+1 && bounds && bounds.width>0 &&
              (tool==='pen'?shape.getAttribute('points')==='75,70 80,77 85,70':
                            shape.getAttribute('d')===expectedPaths[tool]);
          });
        })('''+json.dumps(captions)+')')
    def verify(expected,mode):
        # Reuse the production function with a model built from the source
        # fixture, not from the DOM. For the broken image replace both the
        # expected URI and the actual source, so only decode can reject it.
        expr='''(async ()=>{
          const check=('''+controller+''');
          const expected='''+json.dumps(expected)+''';
          const mode='''+json.dumps(mode)+''';
          const args={expected,timeout:12000};
          if(mode==='valid')return await check(args);
          if(mode==='label'){
            const label=[...document.querySelectorAll('[data-bt-label]')].at(-1);
            const saved=label.dataset.btLabel;
            label.dataset.btLabel='1-1';
            try{return await check(args);}finally{label.dataset.btLabel=saved;}
          }
          if(mode==='broken'){
            const img=[...document.images].at(-1);
            const src='data:image/jpeg;base64,AAECAwQ=';
            expected.at(-1).src=src;
            img.src=src;
            let failed=false;
            try{await img.decode();}catch{failed=true;}
            return [img.src===src,failed,await check(args)];
          }
          throw Error('mode');
        })()'''
        return evaluate(expr)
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
            fixture=json.loads((pathlib.Path(tmp)/(lang+'.json')).read_text(encoding='utf-8'))
            expected,captions=fixture['expected'],fixture['captions']
            assert len(expected)==count and len(captions)==6*count
            assert {x['tool'] for x in captions}=={'dot','text','rect','arrow','measure','pen'}
            cdp('Emulation.setEmulatedMedia',media='print')
            check=driver(session+'/execute/sync',{'script':'''return [
                Array.from(document.images).filter(x=>x.complete&&x.naturalHeight>0&&x.getBoundingClientRect().width>0).length,
                document.querySelectorAll('.photo-item').length,
                (document.body.innerText.match(/EventMark[0-9]+/g)||[]).length,
                Array.from(document.querySelectorAll('.photo-item')).every(x=>getComputedStyle(x).breakInside.startsWith('avoid')&&x.clientWidth+1>=x.scrollWidth)
            ]''','args':[]})
            print(lang,'decoded, rows, history, print CSS',check,flush=True)
            assert check==[count,(count+2)//3,16,True]
            # Match the protected renderer, including disabled page scripts.
            cdp('Emulation.setScriptExecutionDisabled',value=True)
            assert inspect(captions) is True, 'Incomplete tool drawings or captions'
            assert verify(expected,'valid') is True, 'Authorized evidence failed'
            assert verify(expected,'label') is False, 'Misassigned label accepted'
            assert verify(expected,'valid') is True, 'Restored evidence failed'
            print(lang,'6 tools, full labels and production evidence check',len(captions),flush=True)
            pdf=base64.b64decode(cdp('Page.printToPDF',printBackground=True,preferCSSPageSize=True,paperWidth=8.27,paperHeight=11.69)['data'])
            assert pdf.startswith(b'%PDF-') and len(pdf)>15000 and b'%%EOF' in pdf[-100:]
            print(lang,'PDF bytes',len(pdf))
            if shutil.which('pdftotext'):
                report=subprocess.check_output(['pdftotext','-layout','-','-'],input=pdf).decode()
                assert all(report.count('EventMark%02d'%i)==1 for i in range(16))
                normalized=' '.join(unicodedata.normalize('NFKC',report).split())
                assert all(normalized.count(x['label'])==1 for x in captions), 'Incomplete PDF captions'
                print(lang,'16 events and',len(captions),'captions extracted once')
            assert verify(expected,'broken')==[True,True,False], 'Unreadable JPEG was accepted'
            print(lang,'unreadable JPEG refused',flush=True)
            cdp('Emulation.setScriptExecutionDisabled',value=False)
        req=urllib.request.Request('http://127.0.0.1:'+str(port)+session,method='DELETE')
        with loopback.open(req,timeout=10):pass
    finally:
        process.terminate()
        process.wait(timeout=10)
