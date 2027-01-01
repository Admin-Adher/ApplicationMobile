import {createHash,createHmac} from 'node:crypto';
import {afterEach,describe,expect,it,vi} from 'vitest';
import worker from '../cloudflare/private-volume/worker.mjs';

const origin='https://viewer.example.invalid';
const endpoint='https://reader.example.invalid/v1/view';
const sha=(input:string|Uint8Array)=>createHash('sha256').update(input).digest('hex');
const auth=sha('synthetic scheduled credential'),proof=sha('synthetic read credential');
const id=sha('bt-object-1/'+proof),path='view-v1/'+id;
const input=sha('new geometry'),prior=sha('old geometry');
const sign=(...fields:string[])=>createHmac('sha256',auth).update(fields.join('\n')).digest('hex');
const nonce=(init:RequestInit)=>new Headers(init.headers).get('X-BT-Nonce')!;
function packet(size=96) {
  const bytes=new Uint8Array(size).fill(7);
  bytes.set([66,84,50,10]);
  return bytes;
}
function signed(challenge:string,bytes=packet(),revision=input) {
  return new Response(bytes,{headers:{
    'Content-Type':'application/octet-stream','X-BT-Input':revision,
    'X-BT-Seal':sign('bt-result-1',challenge,revision,sha(bytes))
  }});
}
const oldDate=new Date('2025-01-02T03:04:05.000Z');
function object(body:ReturnType<typeof packet>,input:string,uploaded=oldDate) {
  const etag=sha(body);
  return {body,size:body.length,etag,httpEtag:'"'+etag+'"',customMetadata:{input},uploaded};
}
type Write={onlyIf:{etagMatches:string};customMetadata:{input:string}};

// An isolated synthetic R2 store with real conditional write semantics. No
// credentials, models, documents, HTTP calls or production services are used.
function fixture(previous=prior) {
  const initial=object(new Uint8Array(64).fill(1),previous);
  const state={current:initial as typeof initial|null,status:''};
  const get=vi.fn(async (name:string)=>name===path?state.current:null);
  const head=vi.fn(async (name:string)=>name===path?state.current:null);
  const put=vi.fn(async (name:string,value:string|ReturnType<typeof packet>,options?:Write)=>{
    if(name==='internal/sync-status'&&typeof value==='string') {
      state.status=value;
      return {};
    }
    if(name!==path||typeof value==='string'||!options)throw Error('unexpected write');
    if(state.current?.etag!==options.onlyIf.etagMatches)return null;
    return state.current=object(value,options.customMetadata.input,new Date());
  });
  const env={SYNC_ID:id,SYNC_AUTH:auth,WEB_ORIGIN:origin,VIEW_GRANTS:JSON.stringify({[id]:0}),VIEWS:{head,get,put}};
  const net=vi.fn(async (_url:string,init:RequestInit)=>signed(nonce(init)));
  vi.stubGlobal('fetch',net);
  const tick=()=>worker.scheduled({cron:'*/2 * * * *'},env,{});
  const read=(method='GET',url=endpoint)=>worker.fetch(new Request(url,{
    method,headers:{Origin:origin,Authorization:'Bearer '+proof}
  }),env);
  const writes=()=>put.mock.calls.filter(([name])=>name!=='internal/sync-status');
  const report=()=>JSON.parse(state.status);
  return {initial,state,env,head,put,net,tick,read,writes,report};
}

afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});

describe('Cloudflare scheduled private pair replacement',()=>{
  it('signs the exact HTTPS request, swaps the single ciphertext atomically and exposes its ETag on GET and HEAD',async()=>{
    const f=fixture();
    const timeout=vi.spyOn(AbortSignal,'timeout');
    const before=await f.read('HEAD');
    expect(before.headers.get('etag')).toBe(f.initial.httpEtag);
    const start=Date.now();
    await f.tick();
    expect(f.net).toHaveBeenCalledOnce();
    const [url,init]=f.net.mock.calls[0];
    expect(url).toBe(origin+'/api/cron/volume-refresh');
    expect(init).toMatchObject({method:'POST',redirect:'error',cache:'no-store',credentials:'omit'});
    expect(init.body).toBeUndefined();
    expect(timeout).toHaveBeenCalledWith(55_000);
    expect(init.signal).toBe(timeout.mock.results[0].value);
    const time=new Headers(init.headers).get('X-BT-Time')!;
    expect(Number(time)).toBeGreaterThanOrEqual(start);
    expect(Number(time)).toBeLessThanOrEqual(Date.now());
    const challenge=nonce(init);
    expect(challenge).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
    expect(init.headers).toEqual({'X-BT-Time':time,'X-BT-Nonce':challenge,'X-BT-Prior':prior,
      'X-BT-Sig':sign('bt-sync-1',time,challenge,prior)});
    expect(f.writes()).toEqual([[path,packet(),{onlyIf:{etagMatches:f.initial.etag},customMetadata:{input}}]]);
    const published=f.state.current!;
    expect(f.report()).toEqual({at:expect.any(String),status:'published',http:200,lastPublished:published.uploaded.toISOString()});
    for(const method of ['GET','HEAD']){
      const response=await f.read(method);
      expect(response.status).toBe(200);
      expect(response.headers.get('access-control-expose-headers')).toBe('ETag');
      expect(response.headers.get('etag')).toBe(published.httpEtag);
      expect(response.headers.get('etag')).not.toBe(f.initial.httpEtag);
      expect(response.headers.get('cache-control')).toContain('no-store');
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(method==='GET'?packet():new Uint8Array());
    }
    f.net.mockResolvedValueOnce(new Response(null,{status:204}));
    await f.tick();
    const next=f.net.mock.calls[1][1];
    expect(nonce(next)).not.toBe(challenge);
    expect(new Headers(next.headers).get('X-BT-Prior')).toBe(input);
    expect(f.report()).toMatchObject({status:'unchanged',http:204,lastPublished:published.uploaded.toISOString()});
    expect(f.writes()).toHaveLength(1);
    expect(f.state.current).toBe(published);
  });

  it.each(['','not a digest'])('upgrades a legacy object with an empty signed prior for %j',async previous=>{
    const f=fixture(previous);
    await f.tick();
    const init=f.net.mock.calls[0][1],headers=new Headers(init.headers);
    expect(headers.get('X-BT-Prior')).toBe('');
    expect(headers.get('X-BT-Sig')).toBe(sign('bt-sync-1',headers.get('X-BT-Time')!,nonce(init),''));
    expect(f.report().status).toBe('published');
  });

  it('has no HTTP sync or internal status route',async()=>{
    const f=fixture();
    for(const method of ['GET','HEAD','POST','PUT','DELETE']){
      for(const path of ['/internal/sync-status','/api/cron/volume-refresh'])
        expect((await f.read(method,new URL(path,endpoint).href)).status).toBe(404);
      if(!['GET','HEAD'].includes(method))expect((await f.read(method)).status).toBe(405);
    }
    expect(f.net).not.toHaveBeenCalled();
    expect(f.put).not.toHaveBeenCalled();
  });

  it.each([{WEB_ORIGIN:'http://viewer.example.invalid'},{WEB_ORIGIN:origin+'/path'},{WEB_ORIGIN:origin+'?q'},
    {WEB_ORIGIN:'https://name@viewer.example.invalid'},{SYNC_AUTH:auth.slice(1)},{SYNC_AUTH:'z'.repeat(64)},
    {SYNC_ID:id.slice(1)},{VIEW_GRANTS:'{'},{VIEW_GRANTS:'{}'},
    ...[-1,'0',false,1,Date.now()+60_000].map(expiry=>({VIEW_GRANTS:JSON.stringify({[id]:expiry})}))
  ])('requires the exact TLS origin, configuration and permanent grant before contacting the source %#',async patch=>{
    const f=fixture();
    Object.assign(f.env,patch);
    await f.tick();
    expect(f.net).not.toHaveBeenCalled();
    expect(f.head).not.toHaveBeenCalled();
    expect(f.writes()).toEqual([]);
  });

  it('will never create a missing pair',async()=>{
    const f=fixture();
    f.state.current=null;
    await f.tick();
    expect(f.report().status).toBe('missing');
    expect(f.net).not.toHaveBeenCalled();
    expect(f.writes()).toEqual([]);
  });

  it.each(['deleted','replaced','revoked'])('never restores a pair %s during refresh',async change=>{
    const f=fixture();
    const other=object(packet(80),sha('other'));
    f.net.mockImplementationOnce(async (_url,init)=>{
      if(change==='revoked')f.env.VIEW_GRANTS='{}';
      else f.state.current=change==='deleted'?null:other;
      return signed(nonce(init));
    });
    await f.tick();
    if(change==='revoked'){
      expect(f.report().status).toBe('revoked');
      expect(f.writes()).toEqual([]);
      expect((await f.read()).status).toBe(403);
    }else{
      expect(f.report().status).toBe('conflict');
      expect(f.state.current).toBe(change==='deleted'?null:other);
    }
  });

  it.each(['replay','seal','bytes','input','same','invalid input','magic','empty ciphertext','length','oversize',
    'size limit','html','redirect','partial'])('leaves the old version readable on %s',async failure=>{
    const f=fixture();
    f.net.mockImplementationOnce(async (_url,init)=>{
      const challenge=nonce(init);
      if(failure==='replay')return signed('old-nonce');
      if(failure==='same')return signed(challenge,packet(),prior);
      if(failure==='invalid input')return signed(challenge,packet(),'invalid');
      if(failure==='empty ciphertext')return signed(challenge,packet(32));
      if(failure==='size limit')return signed(challenge,packet(524288));
      if(failure==='oversize')return signed(challenge,packet(524289));
      if(failure==='magic')return signed(challenge,packet().fill(0,0,1));
      const response=signed(challenge);
      if(failure==='seal')response.headers.delete('X-BT-Seal');
      if(failure==='input')response.headers.set('X-BT-Input',sha('other'));
      if(failure==='length')response.headers.set('Content-Length','97');
      if(failure==='html')response.headers.set('Content-Type','text/html');
      if(failure==='redirect')Object.defineProperty(response,'redirected',{value:true});
      if(failure==='partial')return new Response(packet(),{status:206,headers:response.headers});
      if(failure==='bytes')return new Response(packet().fill(0,50),{headers:response.headers});
      return response;
    });
    await f.tick();
    expect(f.writes()).toEqual([]);
    expect(f.state.current).toBe(f.initial);
    expect(new Uint8Array(await (await f.read()).arrayBuffer())).toEqual(f.initial.body);
  });

  it.each(['504','522','offline','timeout','head','write','status'])('survives %s failures without recording private data',async failure=>{
    const f=fixture();
    const error=Error('private error '+auth);
    if(failure==='head')f.head.mockRejectedValueOnce(error);
    else if(failure==='write')f.put.mockRejectedValueOnce(error);
    else if(failure==='status'){
      f.put.mockRejectedValueOnce(error);
      f.net.mockRejectedValueOnce(error);
    }else if(failure==='timeout')f.net.mockRejectedValueOnce(new DOMException(auth,'TimeoutError'));
    else if(failure==='offline')f.net.mockRejectedValueOnce(error);
    else f.net.mockResolvedValueOnce(new Response(auth,{
      status:Number(failure),headers:{'X-BT-Phase':failure==='504'?'3':proof}
    }));
    await f.tick();
    expect(new Uint8Array(await (await f.read()).arrayBuffer())).toEqual(f.initial.body);
    for(const secret of [auth,id,input,prior,proof,error.message])expect(f.state.status).not.toContain(secret);
    if(failure==='status')return;
    const report=f.report();
    expect(report.status).toBe(['write','head'].includes(failure)?'storage-error':'source-error');
    if(failure!=='head')expect(report.lastPublished).toBe(oldDate.toISOString());
    if(failure==='504')expect(report).toMatchObject({http:504,phase:3});
    else expect(report).not.toHaveProperty('phase');
  });
});
