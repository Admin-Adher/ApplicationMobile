import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, it, vi } from 'vitest';
import { getPinnedR2Photo, headR2Object, presignR2Upload, deleteR2Object, presignR2Read } from '../vercel-app/lib/r2';
import {createHash} from 'node:crypto';
const {sign,head,send}=vi.hoisted(()=>({sign:vi.fn(),head:vi.fn(),send:vi.fn()}));
vi.mock('../vercel-app/lib/r2-signing',()=>({r2Client:()=>({sign,fetch:head})}));

const key='photos/α b.jpg',url='https://fixtures.r2.cloudflarestorage.com/private/photos/%CE%B1%20b.jpg';
const modified='Sat, 03 Jan 2026 08:03:00 GMT',signal=new AbortController().signal;
beforeEach(()=>{
  vi.stubGlobal('fetch',send);
  vi.stubEnv('R2_ACCOUNT_ID','fixtures');vi.stubEnv('R2_BUCKET','private');
  vi.stubEnv('R2_ACCESS_KEY_ID','fixture');vi.stubEnv('R2_SECRET_ACCESS_KEY','fixture');
});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();vi.resetAllMocks();});
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
it('denies both PUT issuance and deletion on pinned originals without blocking reads or unrelated uploads', async()=>{
  const raw=[key,'plans/b.pdf'].map(digest).sort().join(',');
  vi.stubEnv('PLAN_SOURCE_R2_KEYS',raw);
  vi.stubEnv('PLAN_SOURCE_R2_PIN',digest(raw));
  sign.mockImplementation((r:Request)=>r);
  head.mockResolvedValue(new Response(null,{status:204}));
  for(const name of [key,'plans/b.pdf','plans/test/../b.pdf']){
    for(const mode of [true,false])await assert.rejects(presignR2Upload(name,'image/jpeg',mode),/R2_WRITE_GUARD/);
    assert.deepEqual(await deleteR2Object(name),{ok:false,error:'R2_WRITE_GUARD'});
  }
  assert.equal(sign.mock.calls.length+head.mock.calls.length,0);
  assert.equal((await presignR2Read(key)).url,url+'?X-Amz-Expires=600');
  await presignR2Upload('plans/other.pdf','application/pdf');
  assert.equal((await deleteR2Object('plans/other.pdf')).ok,true);
});
it('never accepts a missing, partial, duplicated, reordered or truncated inventory in active mode', async()=>{
  vi.stubEnv('PLAN_WRITES_V3_MODE','active');
  const a=digest('a'),b=digest('b');
  for(const [keys,pin] of [[undefined,undefined],[a,undefined],[undefined,digest(a)],
    [a,digest(b)],[a+','+a,digest(a+','+a)],[[a,b].sort().reverse().join(','),digest([a,b].sort().reverse().join(','))]]){
    vi.stubEnv('PLAN_SOURCE_R2_KEYS',keys);
    vi.stubEnv('PLAN_SOURCE_R2_PIN',pin);
    await assert.rejects(presignR2Upload(key,'image/jpeg'));
    assert.equal((await deleteR2Object(key)).ok,false);
  }
  assert.equal(sign.mock.calls.length+head.mock.calls.length,0);
});
it('reads the frozen object metadata and makes a signed GET with an exact conditional header',async()=>{
  head.mockResolvedValue(new Response(null,{headers:{etag:'"one"','last-modified':modified,
    'content-length':'100','content-type':'image/jpeg'}}));
  const result=await headR2Object(key,signal);
  assert.equal(head.mock.calls[0][0],url);
  assert.equal(head.mock.calls[0][1].redirect,'error');
  assert.equal(result.size,100);
  assert.equal(result.etag,'one');
  assert.equal(result.lastModified,modified);
  sign.mockImplementation((url,init)=>new Request(url,init));
  send.mockResolvedValue(new Response('test'));
  await getPinnedR2Photo(key,'one',signal);
  const [request,options]=send.mock.calls[0];
  assert.equal(request.url,url);
  assert.equal(request.headers.get('if-match'),'"one"');
  assert.equal(options.cache,'no-store');
  assert.equal(options.credentials,'omit');
  assert.equal(options.redirect,'error');
});
it('never signs an unpinned, malformed or off-bucket request',async()=>{
  for(const bad of ['../other','/other','other//a','https://other.invalid/file','photos/a?sig=bad','a#x'])
    await assert.rejects(getPinnedR2Photo(bad,'one',signal));
  await assert.rejects(getPinnedR2Photo(key,'*',signal));
  vi.stubEnv('R2_ACCOUNT_ID','');
  await assert.rejects(getPinnedR2Photo(key,'one',signal));
  assert.equal(sign.mock.calls.length+send.mock.calls.length,0);
});
