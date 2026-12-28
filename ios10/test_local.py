"""Loopback-only test. No network request beyond the local TLS fixture."""
import io, os, sys, json, ssl, threading, tempfile, pathlib, unittest, subprocess, http.server
from unittest.mock import patch
from contextlib import ExitStack
from urllib.error import HTTPError

class SecureTransportTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cleanup=ExitStack()
        cls.folder=pathlib.Path(cls.cleanup.enter_context(tempfile.TemporaryDirectory(dir=pathlib.Path(__file__).parent)))
        cert=cls.folder/'local.crt'
        key=cls.folder/'local.key'
        subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-keyout',str(key),'-out',str(cert),'-days','1',
                        '-nodes','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1,DNS:localhost'],
                       check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        cls.cert=cert
        cls.relay='https://bt-wk-000000000000.fixture.workers.dev'
        cls.identity='https://fake.actions.githubusercontent.com/issue'
        cls.fake={'BT_OUTPUT':str(cls.folder),'BT_RELAY':cls.relay,'GITHUB_RUN_ID':'123','GITHUB_ACTIONS':'true',
                  'GITHUB_RUN_ATTEMPT':'1','ACTIONS_ID_TOKEN_REQUEST_URL':cls.identity+'?id=3',
                  'ACTIONS_ID_TOKEN_REQUEST_TOKEN':'fake-identity'}
        cls.cleanup.enter_context(patch.dict(os.environ,cls.fake,clear=True))
        global api
        import loopback as api
        cls.seen=[]
        class Http(http.server.BaseHTTPRequestHandler):
            def log_message(self,*a):pass
            def handle_test(self):
                raw=self.rfile.read(int(self.headers.get('Content-Length',0)))
                cls.seen.append((self.command,self.path,dict(self.headers),raw))
                self.send_response(cls.code)
                if cls.code==302:self.send_header('Location','/never')
                self.send_header('Content-Length',str(len(cls.data)))
                self.end_headers()
                self.wfile.write(cls.data)
            do_GET=do_POST=handle_test
        cls.server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Http)
        ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert,key)
        cls.server.socket=ctx.wrap_socket(cls.server.socket,server_side=True)
        cls.thread=threading.Thread(target=cls.server.serve_forever,daemon=True)
        cls.thread.start()
        cls.cleanup.callback(cls.server.server_close)
        cls.cleanup.callback(cls.server.shutdown)
        actual=subprocess.Popen
        def local(argv,**opts):
            assert all(not any(x in s for s in argv) for x in ('fake-identity','fake-relay','workers.dev','githubusercontent','localhost'))
            assert opts['env']=={'PATH':'/usr/bin:/bin','LC_ALL':'C'}
            if cls.trust:argv=argv[:-2]+['--cacert',str(cert.resolve())]+argv[-2:]
            p=actual(argv,**opts)
            write=p.stdin.write
            def safe_write(blob):
                host=cls.identity[:-6] if b'fake.actions.githubusercontent.com' in blob else cls.relay
                assert blob.startswith(('url = "'+host+'/').encode())
                modified=blob.replace(host.encode(),('https://127.0.0.1:'+str(cls.server.server_port)).encode(),1)
                assert modified.startswith(b'url = "https://127.0.0.1:')
                return write(modified)
            p.stdin.write=safe_write
            return p
        cls.cleanup.enter_context(patch.object(subprocess,'Popen',side_effect=local))
    @classmethod
    def tearDownClass(cls):
        cls.cleanup.close()
    def setUp(self):
        type(self).trust=True
        type(self).code=200
        type(self).data=b'{"ok":1}'
        self.seen.clear()
    def test_identity(self):
        u=api.github_url('123')
        self.assertIn('?id=3&audience=urn%3Abuildtrack%3Awebkit%3A123',u)
        self.assertEqual(api.raw(u,None,'fake-identity'),self.data)
        method,path,h,body=self.seen[-1]
        self.assertEqual(method,'GET')
        self.assertEqual(h['Authorization'],'Bearer fake-identity')
        self.assertEqual(body,b'')
        with patch.dict(os.environ,{'ACTIONS_ID_TOKEN_REQUEST_URL':self.identity}):
            self.assertIn('/issue?audience=',api.github_url('123'))
    def test_exact_json_and_binary(self):
        type(self).data=b'\x00\r\n\xff\n301'
        value={'oidc':'simulated "one" ☃ é\n \\','test':'#'}
        self.assertEqual(api.raw(self.relay+'/start',value),self.data)
        method,path,h,body=self.seen[-1]
        self.assertEqual((method,path),('POST','/start'))
        self.assertEqual(h['Content-Type'],'application/json')
        self.assertEqual(int(h['Content-Length']),len(body))
        self.assertEqual(body,api.encode(value))
        self.assertNotIn('Authorization',h)
    def test_http_code_and_no_redirects(self):
        type(self).data=b'{"error":"QA_BUSY"}'
        type(self).code=422
        with self.assertRaises(HTTPError) as err:api.raw(self.relay+'/stage',{'step':3},'fake-relay')
        self.assertEqual(err.exception.code,422)
        self.assertEqual(err.exception.read(128),self.data)
        self.assertEqual(self.seen[-1][2]['Authorization'],'Bearer fake-relay')
        type(self).code=302
        with self.assertRaises(HTTPError) as err:api.raw(self.relay+'/file',{},'fake-relay')
        self.assertEqual(len(self.seen),2)
        self.assertEqual(err.exception.read(),b'')
    def test_opaque_binary_frame_with_timing_footer(self):
        type(self).data=b'\x00\xff\n200 1.0 2.0 3.0\n'
        clock=[]
        self.assertEqual(api.raw(self.relay+'/file',{},'fake-relay',cap=len(self.data),clock=clock),self.data)
        self.assertEqual(len(clock),3)
        self.assertTrue(all(type(t) is int and t>=0 for t in clock))
        with self.assertRaisesRegex(api.SecureTransport,'LIMIT'):
            api.raw(self.relay+'/file',{},'fake-relay',cap=len(self.data)-1,clock=[])
    def test_timings_require_file_and_session(self):
        with self.assertRaises(ValueError):api.raw(self.relay+'/file',{},clock=[])
        with self.assertRaises(ValueError):api.raw(self.relay+'/start',{},'fake-relay',clock=[])
        self.assertEqual(self.seen,[])
    def test_timing_validation(self):
        self.assertEqual(api.split_timings(b'hello\n200 0.045 0.480 1.321',5),(b'hello\n200',(45,435,841)))
        for tail in (b'200 NaN 0.4 0.5',b'200 1.0 0.5 1.4',b'200 0.0 1.0 1.1 trailing',b'200 0.0 1.0 101.0'):
            with self.assertRaises(ValueError):api.split_timings(b'hello\n'+tail,5)
    def test_tls_remains_required(self):
        type(self).trust=False
        with self.assertRaisesRegex(api.SecureTransport,'TLS'):api.raw(self.relay+'/start',{})
        self.assertEqual(self.seen,[])
    def test_cap(self):
        with self.assertRaisesRegex(api.SecureTransport,'LIMIT'):api.raw(self.relay+'/start',{},cap=2)
    def test_host_reject(self):
        with self.assertRaises(ValueError):api.raw('https://example.invalid/start',{},'fake-relay')
        with self.assertRaises(ValueError):api.raw(self.relay+'/file',{},'fake\r\nmore')
        self.assertEqual(self.seen,[])
if __name__=='__main__':unittest.main()
