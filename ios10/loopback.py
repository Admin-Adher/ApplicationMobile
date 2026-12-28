"""Private in-memory WebKit transport. Never logs paths, URLs, credentials or response bodies."""
import io, http.server, os, sys, json, time, threading, secrets, urllib.request, urllib.parse, urllib.error
import re, pathlib, subprocess, statistics, math, struct
from concurrent.futures import ThreadPoolExecutor

class SecureTransport(Exception):
    pass

def check(ok):
    if not ok: raise ValueError()

def quote_option(s):
    check(isinstance(s,str) and not re.search(r'[\x00-\x1f\x7f]',s))
    return '"'+s.replace('\\','\\\\').replace('"','\\"')+'"'

def github_url(run):
    base=os.environ['ACTIONS_ID_TOKEN_REQUEST_URL']
    url=urllib.parse.urlsplit(base)
    check(url.scheme=='https' and url.hostname and url.hostname.endswith('.actions.githubusercontent.com')
          and url.port in (None,443) and not url.username and not url.password and not url.fragment)
    check('audience' not in urllib.parse.parse_qs(url.query,keep_blank_values=True))
    query=url.query+('&' if url.query else '')+urllib.parse.urlencode({'audience':'urn:buildtrack:webkit:'+run})
    return urllib.parse.urlunsplit(url._replace(query=query))

# Keep the normal byte limit and never log curl output. Only an authenticated
# file response can record these three elapsed times. No response bytes, links,
# addresses or headers go to the test log.
def split_timings(data,cap):
    payload,sep,trail=data.rpartition(b'\n')
    check(sep and re.fullmatch(rb'[0-9]{3}(?: [0-9]{1,3}\.[0-9]{1,9}){3}',trail))
    if len(payload)>cap:raise SecureTransport('LIMIT')
    code,tls,first,done=trail.split()
    a,b,c=(round(1000*float(x)) for x in (tls,first,done))
    check(0<=a<=b<=c<=60000)
    return payload+b'\n'+code,(a,b-a,c-b)

def raw(url,body=None,token=None,timeout=40,cap=4300000,clock=None):
    # System TLS roots on macOS and Linux. Curl gets no runner credentials
    # through its argv or environment. No redirects, user curlrc or proxies.
    check(0<cap<=4300000 and 0<timeout<=40)
    conf=['url = '+quote_option(url), 'header = "Cache-Control: no-store"']
    if body is None:
        check(url==github_url(os.environ['GITHUB_RUN_ID']) and token)
        conf.append('header = "Accept: application/json"')
    else:
        check(relay and url in [relay+path for path in ('/start','/stage','/file','/sync')])
        payload=encode(body)
        check(0<len(payload)<=16000 and payload.startswith(b'{'))
        conf.extend(['header = "Content-Type: application/json"','header = "Expect:"',
                     'data-raw = '+quote_option(payload.decode('utf-8'))])
    if token:conf.append('header = '+quote_option('Authorization: Bearer '+token))
    cfg=('\n'.join(conf)+'\n').encode('utf-8')
    fmt='\n%{http_code}'
    if clock is not None:
        check(relay and url==relay+'/file' and token and not clock)
        fmt+=' %{time_appconnect} %{time_starttransfer} %{time_total}'
    limit=cap+(64 if clock is not None else 4)
    args=['/usr/bin/curl','--disable','--silent','--globoff','--http1.1','--proto','=https',
          '--noproxy','*','--max-redirs','0','--connect-timeout',str(min(timeout,10)),
          '--max-time',str(timeout),'--max-filesize',str(cap),'--user-agent','BuildTrack-Private-QA/1',
          '--write-out',fmt,'--config','-']
    try:
        with subprocess.Popen(args,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                              env={'PATH':'/usr/bin:/bin','LC_ALL':'C'},close_fds=True) as proc:
            try:
                proc.stdin.write(cfg)
                proc.stdin.close()
                data=proc.stdout.read(limit+1)
                if len(data)>limit:raise SecureTransport('LIMIT')
                rc=proc.wait(timeout=timeout+2)
            finally:
                if proc.poll() is None:proc.kill()
    except (OSError,subprocess.TimeoutExpired):
        raise SecureTransport('LOCAL') from None
    if rc:
        raise SecureTransport({6:'DNS',7:'CONNECT',28:'TIMEOUT',35:'TLS',51:'TLS',60:'TLS',
                               63:'LIMIT',77:'ROOTS',18:'PARTIAL',52:'EMPTY',56:'RECV'}.get(rc,'CURL'))
    if clock is not None:
        data,ms=split_timings(data,cap)
        clock.extend(ms)
    check(len(data)>=4 and data[-4:-3]==b'\n' and data[-3:].isdigit())
    status=int(data[-3:])
    if status!=200:
        # Keep the existing staging diagnostic contract without retaining
        # any URL, headers or arbitrary content from another endpoint.
        frame=data[:-4] if url==relay+'/stage' and len(data)<=132 else b''
        raise urllib.error.HTTPError('',status,'HTTPS failure',{},io.BytesIO(frame))
    return data[:-4]

def reason(exc):
    if isinstance(exc,urllib.error.HTTPError):return 'HTTP'+str(exc.code)
    if isinstance(exc,SecureTransport):return str(exc)
    if isinstance(exc,KeyError):return 'MISSING'
    if isinstance(exc,ValueError):return 'INVALID'
    return 'UNEXPECTED'

def encode(value):
    return json.dumps(value,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode()
wire='application/vnd.buildtrack.plan-v2'
folder=pathlib.Path(os.environ['BT_OUTPUT'])
prefix='/'+secrets.token_urlsafe(32)+'/'
relay=os.environ.get('BT_RELAY','')
fake=not relay
scope={'owner':'fixture','projectId':'test','plans':['A','B'],'count':2}
ticket=None
# Only retry isolated import batches, before any measurement. The server
# verifies the lease, index and snapshot on each attempt. No action in
# the timing series, scope failure or authorization failure is retried.
def retry_batch(code,attempt):
    return attempt<2 and code in ('QA_BUSY','QA_RESOLVER','QA_VISIBLE','QA_FAILURE','QA_ORIGIN')

def initialize():
    global ticket,scope
    if fake:return
    check(re.fullmatch(r'https://bt-wk-[a-f0-9]{12}\.[a-z0-9-]+\.workers\.dev',relay))
    run=os.environ['GITHUB_RUN_ID']
    check(os.environ['GITHUB_ACTIONS']=='true' and os.environ['GITHUB_RUN_ATTEMPT']=='1' and run.isdecimal())
    deadline=time.monotonic()+500
    last=None
    print('Private job admission starting',flush=True)
    while True:
        check(time.monotonic()<deadline)
        phase='identity'
        try:
            proof=json.loads(raw(github_url(run),None,os.environ['ACTIONS_ID_TOKEN_REQUEST_TOKEN'],cap=32000))['value']
            check(isinstance(proof,str) and 0<len(proof)<12000)
            phase='relay'
            result=json.loads(raw(relay+'/start',{'oidc':proof},cap=32000))
            ticket=result['ticket']
            check(isinstance(ticket,str) and ticket)
            break
        except Exception as exc:
            note=phase+' '+reason(exc)
            if note!=last:
                print('Admission pending',note,flush=True)
                last=note
            time.sleep(8)
    print('Private job admitted',flush=True)
    for step in range(60):
        for attempt in range(28):
            try:
                result=json.loads(raw(relay+'/stage',{'step':step},ticket))
                break
            except urllib.error.HTTPError as error:
                try:code=json.loads(error.read(128)).get('error','')
                except Exception:code=''
                if re.fullmatch(r'QA_[A-Z]{2,18}',code):print('Batch check',step,code,flush=True)
                if code=='QA_AWAIT' and attempt<27:
                    time.sleep(8)
                    continue
                if not retry_batch(code,attempt):raise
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
        self.parts={}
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
            if n==0:print('First request',client,name,flush=True)
            return n
    def end(self,name,clock=None):
        with self.lock:
            self.events[name][1]=time.monotonic()
            if clock is not None:
                check(name in ('open','compare') and name not in self.parts)
                check(len(clock)==3 and all(type(t) is int and 0<=t<=60000 for t in clock))
                self.parts[name]=tuple(clock)
    def painted(self,body,client):
        with self.lock:
            check(set(body)=={'mode','index','ms'} and body['index']==len(self.rows)+1)
            key=body['mode']
            check(key in ('open','compare') and key in self.events)
            event=self.events[key]
            check(len(event)==2 and event[1] is not None)
            now=time.monotonic()
            ms=body['ms']
            check(type(ms) in [int,float] and math.isfinite(ms) and 0<ms<=60000)
            # If a WebKit clock pauses, the independent monotonic wall
            # clock through delivery of the paint receipt still counts.
            wall=math.ceil(1000*(now-event[0]))
            check(0<wall<=60000)
            event.extend([ms,max(wall,ms)])
            if key in self.parts:
                check(client in ('mac','ios'))
                delivery=math.ceil(1000*(event[1]-event[0]))
                check(0<=delivery<=wall)
                # Connection through TLS, wait for first byte, transfer,
                # loopback overhead, time through the paint acknowledgement,
                # WebKit time and wall time. Both original clocks still count.
                phases=self.parts.pop(key)
                print('Phases',client,len(self.rows)+1,key,*phases,delivery-sum(phases),
                      wall-delivery,ms,wall,flush=True)
            if not self.rows:print('First paint',client,key,ms,wall,flush=True)
    def accept(self,body,client):
        with self.lock:
            check(set(body)=={'index','open','compare','plans','overlap'})
            check(body['index']==len(self.rows)+1 and body['plans']==scope['count'] and body['overlap'] is True)
            for a,b in [('open','reserves'),('compare','site_plans')]:
                x,y=self.events[a],self.events[b]
                check(len(x)==4 and len(y)==2 and y[1] is not None)
                overlap=min(x[1],y[1])-max(x[0],y[0])
                if not self.rows:print('Overlap ms',client,a,round(1000*overlap,2),flush=True)
                check(overlap>0)
                check(type(body[a]) in [int,float] and body[a]==x[2])
            self.rows.append([self.events[k][3] for k in ('open','compare')])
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
        check(op in ('sync','metric','file','painted') and self.headers.get('Origin') in (None,'http://'+address))
        count=int(self.headers.get('Content-Length','0'))
        check(0<count<=8192)
        body=json.loads(self.rfile.read(count))
        if op=='painted':
            trace.painted(body,client)
            return self.send({'ok':True})
        if op=='metric':
            trace.accept(body,client)
            return self.send({'ok':True})
        if op=='sync':
            name=body['kind']
            check(set(body)=={'kind'} and name in ('site_plans','reserves'))
            n=trace.start(name,None,client)
            total=80 if name=='site_plans' else 942
            if fake:time.sleep(.40)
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
        clock=None
        if fake:
            time.sleep(.10)
            data=(folder/'fixtures'/(body['planId']+'-'+name)).read_bytes()
        else:
            clock=[]
            data=raw(relay+'/file',{'index':index,'compare':compare,'client':client},ticket,timeout=18,clock=clock)
        magic,size,pixels=struct.unpack('>III',data[:12])
        check(magic==0x42545032 and 0<size<=3000000 and 0<pixels<=1050000 and len(data)==12+size+pixels)
        check(json.loads(data[12:12+size])['prepared']['planId']==body['planId'])
        trace.end(name,clock)
        return self.send(data,wire)
    def do_GET(self):
        try:self.handle_one()
        except Exception as exc:
            status=exc.code if isinstance(exc,urllib.error.HTTPError) else 500
            frame=exc.__traceback__
            while frame.tb_next and frame.tb_next.tb_frame.f_code.co_name!='check':frame=frame.tb_next
            print('Transport failed',status,reason(exc),'line',frame.tb_lineno,flush=True)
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
        print('Validated',client,len(t.rows),'pending',len(t.events),flush=True)
        check(len(t.rows)==len(scope['plans']) and not t.events)
        for k,r in zip(('open','compare'),zip(*t.rows)):
            print(client,k,'n',len(r),'median',statistics.median(r),'max',max(r),'slow',sum(x>=5000 for x in r))
            ok=ok and max(r)<5000
    check(ok)
if __name__=='__main__':
    try:main()
    except Exception as e:
        print('Probe did not pass',reason(e),flush=True)
        sys.exit(1)
