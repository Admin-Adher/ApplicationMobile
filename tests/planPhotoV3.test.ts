import { strict as assert } from 'node:assert';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, it, vi } from 'vitest';
import { resolveReservePhoto } from '../vercel-app/lib/plan-photo-v3';

const {auth,rate,read}=vi.hoisted(()=>({auth:vi.fn(),rate:vi.fn(),read:vi.fn()}));
vi.mock('../vercel-app/lib/server-auth',()=>({verifiedBearer:auth}));
vi.mock('../vercel-app/lib/rateLimit',()=>({checkRateLimit:rate}));
vi.mock('../vercel-app/lib/r2',()=>({getPinnedR2Photo:read}));

const workerOrigin='https://photos.fixture.workers.dev',origin='https://app.invalid',key='73'.repeat(32);
const send=vi.fn<typeof fetch>();
const cleanup:Array<()=>void>=[];
const config={PLAN_READER_V3_MODE:'active',PLAN_SYNC_V3_MODE:'active',PLAN_PHOTO_V3_MODE:'active',
  BUILDTRACK_PLAN_PHOTO_ORIGIN:workerOrigin,BUILDTRACK_PLAN_PHOTO_SECRET:key};
let body:string,block:()=>void,r2Key:string,expected:Uint8Array;
function request(raw=body,headers:Record<string,string>={},signal?:AbortSignal) {
  return new Request(origin+'/api/plan-photo-v3',{method:'POST',signal,body:raw,headers:{
    Authorization:'Bearer session','Content-Type':'application/json','x-buildtrack-client':'web',
    'x-buildtrack-media-protocol':'1',origin,'sec-fetch-site':'same-origin',...headers,
  }});
}
function image(extra:Record<string,string>={},bytes=expected) {
  return new Response(new Uint8Array(bytes),{headers:{'content-type':'image/jpeg','etag':'"one"',
    'last-modified':'Sat, 03 Jan 2026 08:03:00 GMT','content-length':String(expected.length),...extra}});
}
beforeEach(async()=>{
  const file=(name:string)=>pathToFileURL(resolve(import.meta.dirname,'../cloudflare/'+name)).href;
  const {default:worker}=await import(file('plan-photo-v3.mjs'));
  const {org,site,actor}=await import(file('plan-d1-fixture.mjs'));
  const demo=await import(file('plan-photo-fixture.mjs'));
  const {opts,sql}=await demo.photoFixture({after:(fn:()=>void)=>cleanup.push(fn)});
  block=()=>sql.exec("UPDATE bt_generations SET state='blocked' WHERE state='active'");
  body=JSON.stringify({site,reserve:'one',ref:demo.url});
  expected=demo.image;r2Key=demo.key;
  for(const [k,v] of Object.entries({...config,PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site}))vi.stubEnv(k,v);
  auth.mockResolvedValue({authUser:{id:actor},token:'private'});
  rate.mockReturnValue({allowed:true});
  read.mockImplementation(async()=>image());
  send.mockImplementation(async (url,init)=>worker.fetch(new Request(url,init),{
    PLAN_DB:opts.db,PLAN_PHOTO_SECRET:key,
  }));
  vi.stubGlobal('fetch',send);
});
afterEach(()=>{while(cleanup.length)cleanup.pop()!();vi.unstubAllEnvs();vi.unstubAllGlobals();vi.resetAllMocks();});

it('serves only image bytes after two fresh signed primary checks with no credential or object URL in the response',async()=>{
  const r=await resolveReservePhoto(request());
  assert.equal(r.status,200);
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()),expected);
  assert.equal(r.headers.get('cache-control'),'private, no-store');
  assert.equal(r.headers.get('content-type'),'image/jpeg');
  assert.equal(r.headers.get('x-bt-photo-nonce'),null);
  const until=Number(r.headers.get('x-bt-photo-until'));
  assert.ok(until>Date.now()&&until<=Date.now()+60000);
  assert.equal(read.mock.calls.length,1);
  assert.deepEqual(read.mock.calls[0].slice(0,2),[r2Key,'one']);
  assert.equal(send.mock.calls.length,2);
  const nonces=new Set();
  for(const [url,init] of send.mock.calls){
    assert.equal(url,workerOrigin+'/private/plan-v3/photo');
    assert.equal(init?.credentials,'omit');
    assert.equal(init?.redirect,'error');
    const headers=new Headers(init?.headers);
    nonces.add(headers.get('x-bt-nonce'));
    assert.equal(headers.has('authorization'),false);
    assert.doesNotMatch(String(init?.body),/Bearer|session|object_key/);
  }
  assert.equal(nonces.size,2);
});
it('does not send bytes if revoked while reading R2, nor read again while revoked',async()=>{
  read.mockImplementation(async()=>{block();return image();});
  for(let i=0;i<2;i++){
    const r=await resolveReservePhoto(request());
    assert.equal(r.status,403);
    assert.equal(await r.text(),'');
  }
  assert.equal(read.mock.calls.length,1);
});
it('rejects mismatched bytes, status, size, ETag, MIME, timestamp, replay and abort',async()=>{
  for(const r of [image({etag:'"other"'}),image({'content-type':'text/html'}),image({'last-modified':''}),
    image({'content-length':'4194305'}),image({},expected.slice(1)),image({},new Uint8Array(expected.length)),
    image({'content-encoding':'gzip'}),new Response(null,{status:412})]){
    read.mockResolvedValueOnce(r);
    const result=await resolveReservePhoto(request());
    assert.equal(result.status,503);
    assert.equal(await result.text(),'');
  }
  const controller=new AbortController();
  read.mockImplementationOnce(async()=>{controller.abort();return image();});
  assert.equal((await resolveReservePhoto(request(body,{},controller.signal))).status,503);
  send.mockResolvedValueOnce(Response.json({actor:'replay'}));
  assert.equal((await resolveReservePhoto(request())).status,503);
});
it('keeps the path off by default and rejects local references, mixed scopes and unauthenticated callers before D1 or R2',async()=>{
  for(const raw of [body.replace('"site"', '"site":"wrong","site"'),body.replace('sample','other'),
    body.replace('https://','file:///'),body.replace('.jpg','.jpg?token=hidden'),body.replace('reserve','key')])
    assert.equal((await resolveReservePhoto(request(raw))).status,400);
  assert.equal((await resolveReservePhoto(request(body,{origin:'https://remote.invalid'}))).status,403);
  assert.equal((await resolveReservePhoto(request(body,{'x-buildtrack-client':'android'}))).status,426);
  auth.mockResolvedValueOnce(null);
  assert.equal((await resolveReservePhoto(request())).status,401);
  rate.mockReturnValueOnce({allowed:false});
  assert.equal((await resolveReservePhoto(request())).status,429);
  vi.stubEnv('PLAN_PHOTO_V3_MODE',undefined);
  assert.equal((await resolveReservePhoto(request())).status,503);
  assert.equal(send.mock.calls.length+read.mock.calls.length,0);
});
