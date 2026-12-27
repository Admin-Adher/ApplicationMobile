import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, it, vi } from 'vitest';
import { getPinnedR2Photo, headR2Object } from '../vercel-app/lib/r2';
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
