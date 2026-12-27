"""Private in-memory WebKit transport. Never logs paths, URLs, credentials or response bodies."""
import http.server, os, sys, json, time, threading, secrets, urllib.request, urllib.parse, urllib.error
import re, pathlib, subprocess, statistics, math, struct
from concurrent.futures import ThreadPoolExecutor

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None
def check(ok):
    if not ok: raise ValueError()
def raw(url,body=None,token=None,timeout=40,cap=4300000):
    headers={'Cache-Control':'no-store','Content-Type':'application/json'}
    if token: headers['Authorization']='Bearer '+token
    req=urllib.request.Request(url,data=encode(body) if body is not None else None,headers=headers)
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
    with opener.open(req,timeout=timeout) as response:
        check(response.status==200)
        buf=response.read(cap+1)
        check(len(buf)<=cap)
        return buf
def encode(value):
    return json.dumps(value,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode()
wire='application/vnd.buildtrack.plan-v2'
folder=pathlib.Path(os.environ['BT_OUTPUT'])
prefix='/'+secrets.token_urlsafe(32)+'/'
relay=os.environ.get('BT_RELAY','')
fake=not relay
scope={'owner':'fixture','projectId':'test','plans':['A','B'],'count':2}
ticket=None
def initialize():
    global ticket,scope
    if fake:return
    check(re.fullmatch(r'https://bt-wk-[a-f0-9]{12}\.[a-z0-9-]+\.workers\.dev',relay))
    run=os.environ['GITHUB_RUN_ID']
    check(os.environ['GITHUB_ACTIONS']=='true' and os.environ['GITHUB_RUN_ATTEMPT']=='1' and run.isdecimal())
    url=os.environ['ACTIONS_ID_TOKEN_REQUEST_URL']+'&audience='+urllib.parse.quote('urn:buildtrack:webkit:'+run,safe='')
    deadline=time.monotonic()+500
    while True:
        check(time.monotonic()<deadline)
        try:
            proof=json.loads(raw(url,None,os.environ['ACTIONS_ID_TOKEN_REQUEST_TOKEN']))['value']
            result=json.loads(raw(relay+'/start',{'oidc':proof}))
            ticket=result['ticket']
            check(isinstance(ticket,str) and ticket)
            break
        except Exception:time.sleep(8)
    print('Private job admitted',flush=True)
    for step in range(60):
        for attempt in range(3):
            try:
                result=json.loads(raw(relay+'/stage',{'step':step},ticket))
                break
            except urllib.error.HTTPError as error:
                try:code=json.loads(error.read(128)).get('error','')
                except Exception:code=''
                if re.fullmatch(r'QA_[A-Z]{2,18}',code):print('Batch check',step,code,flush=True)
                if attempt==2 or code not in ('QA_BUSY','QA_RESOLVER','QA_VISIBLE','QA_FAILURE'):raise
                time.sleep(3)
        if result.get('done') is True:
            ticket=result['ticket']
            scope=result['scope']
            check(set(scope)=={'owner','projectId','plans','count'} and scope['count']==75 and len(scope['plans'])==35)
            check(len(set(scope['plans']))==35 and all(isinstance(s,str) and s for s in scope['plans']))
            print('Projection ready',flush=True)
            return
        check(result=={'done':False})
        if step%10==0:print('Staging batch',step,flush=True)
    raise ValueError()

class Trace:
    def __init__(self):
        self.rows=[]
        self.events={}
        self.lock=threading.Lock()
    def start(self,name,key,client):
        with self.lock:
            n=len(self.rows)
            check(n<len(scope['plans']) and name not in self.events)
            ids=scope['plans']
            if name in ('open','compare'):
                check(key==ids[(n+int(name=='compare'))%len(ids)])
            else:check(name in ('reserves','site_plans'))
            self.events[name]=[time.monotonic(),None]
            return n
    def end(self,name):
        with self.lock:self.events[name][1]=time.monotonic()
    def accept(self,body,client):
        with self.lock:
            check(set(body)=={'index','open','compare','plans','overlap'})
            check(body['index']==len(self.rows)+1 and body['plans']==scope['count'] and body['overlap'] is True)
            for a,b in [('open','reserves'),('compare','site_plans')]:
                x,y=self.events[a],self.events[b]
                check(max(x[0],y[0])<min(x[1],y[1]))
                ms=body[a]
                check(type(ms) in [int,float] and math.isfinite(ms) and 0<ms<=60000 and ms+25>=1000*(x[1]-x[0]))
            self.rows.append([round(body[k],2) for k in ('open','compare')])
            print(client,len(self.rows),*self.rows[-1],flush=True)
            start=self.events['open'][0]
            self.events.clear()
        if not fake:time.sleep(max(0,start+3.1-time.monotonic()))
traces={client:Trace() for client in ('mac','ios')}
class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def send(self,value,mime='application/json',code=200):
        if not isinstance(value,bytes):value=encode(value)
        self.send_response(code)
        self.send_header('Content-Type',mime)
        self.send_header('Content-Length',str(len(value)))
        self.send_header('Cache-Control','private, no-store')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('X-Content-Type-Options','nosniff')
        self.end_headers()
        self.wfile.write(value)
    def handle_one(self):
        check(self.headers.get('Host')==address and self.path.startswith(prefix))
        client,op=self.path[len(prefix):].split('/')
        trace=traces[client]
        if self.command=='GET':
            if op=='':return self.send((folder/'index.html').read_bytes(),'text/html; charset=utf-8')
            check(op=='scope')
            return self.send(scope)
        check(op in ('sync','metric','file') and self.headers.get('Origin') in (None,'http://'+address))
        count=int(self.headers.get('Content-Length','0'))
        check(0<count<=8192)
        body=json.loads(self.rfile.read(count))
        if op=='metric':
            trace.accept(body,client)
            return self.send({'ok':True})
        if op=='sync':
            name=body['kind']
            check(set(body)=={'kind'} and name in ('site_plans','reserves'))
            n=trace.start(name,None,client)
            total=80 if name=='site_plans' else 942
            if fake:time.sleep(.12)
            else:
                r=json.loads(raw(relay+'/sync',{'kind':name,'client':client},ticket,timeout=18))
                check(r=={'kind':name,'count':total})
            trace.end(name)
            return self.send({'kind':name,'count':total})
        h=self.headers
        check(h.get('X-BuildTrack-Prepared')=='1' and h.get('X-BuildTrack-Plan-Reviews')=='1' and h.get('Accept')==wire)
        compare=h.get('X-BuildTrack-Compare')=='1'
        check((h.get('X-BuildTrack-Plan-Catalog')=='1')!=compare)
        check(body=={'projectId':scope['projectId'],'planId':body['planId'],'task':'plan','lang':'fr'})
        name='compare' if compare else 'open'
        index=trace.start(name,body['planId'],client)
        if fake:
            time.sleep(.10)
            data=(folder/'fixtures'/(body['planId']+'-'+name)).read_bytes()
        else:
            data=raw(relay+'/file',{'index':index,'compare':compare,'client':client},ticket,timeout=18)
        magic,size,pixels=struct.unpack('>III',data[:12])
        check(magic==0x42545032 and 0<size<=3000000 and 0<pixels<=1050000 and len(data)==12+size+pixels)
        check(json.loads(data[12:12+size])['prepared']['planId']==body['planId'])
        trace.end(name)
        return self.send(data,wire)
    def do_GET(self):
        try:self.handle_one()
        except Exception as exc:
            status=exc.code if isinstance(exc,urllib.error.HTTPError) else 500
            print('Transport failed',status,flush=True)
            self.send({},code=502)
    do_POST=do_GET
class Server(http.server.ThreadingHTTPServer):
    def handle_error(self,*a):pass

def main():
    global address
    initialize()
    with Server(('127.0.0.1',0),Handler) as server:
        address='127.0.0.1:'+str(server.server_port)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        child={k:v for k,v in os.environ.items() if not k.startswith(('ACTIONS_','GITHUB_','BT_RELAY','SECRET_'))}
        child.update(BT_BASE='http://'+address+prefix,BT_PROBE='1')
        try:
            subprocess.run(['bash','ios10/run-macos.sh',os.getcwd()],env=child,check=True)
        finally:server.shutdown()
    ok=True
    for client,t in traces.items():
        check(len(t.rows)==len(scope['plans']) and not t.events)
        for k,r in zip(('open','compare'),zip(*t.rows)):
            print(client,k,'n',len(r),'median',statistics.median(r),'max',max(r),'slow',sum(x>=5000 for x in r))
            ok=ok and max(r)<5000
    check(ok)
if __name__=='__main__':
    try:main()
    except Exception as e:
        print('Probe did not pass',e.code if isinstance(e,urllib.error.HTTPError) else '',flush=True)
        sys.exit(1)
