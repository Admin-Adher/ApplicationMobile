import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {gunzipSync} from 'node:zlib';
import {randomBytes} from 'node:crypto';
import {planFrame} from '../vercel-app/lib/plan-wire-server';
import {decodePlanResponse,planMediaType} from '../lib/copilot/plan-wire';

const pixels=randomBytes(128*1024);
pixels.set([255,216,255]);
const data={
  assetId:'asset',sheet:'a'.repeat(64),url:'https://example.invalid/a%20b?sig=%2B',
  prepared:{assetId:'asset',version:1,page:1,part:{
    images:['data:image/jpeg;base64,'+pixels.toString('base64')],
    analysis:{lines:Array.from({length:2500},(_,i)=>({x:i,y:12,label:'Étage • pièce №1'}))},
  }},
};
function frame(encoding:string,body:Record<string,unknown>=data,client='web',split='1') {
  const headers=new Headers({Accept:planMediaType,'X-BuildTrack-Client':client,'X-BuildTrack-Split':split});
  if(encoding)headers.set('Accept-Encoding',encoding);
  return planFrame(new Request('https://example.invalid/api/copilot/file',{headers}),body,{
    'Server-Timing':'auth;dur=42','X-Content-Type-Options':'nosniff',
  })!;
}
beforeEach(()=>{
  vi.stubEnv('VERCEL_ENV','preview');
  vi.stubEnv('VERCEL_GIT_COMMIT_REF','perf/mobile-drawing-refresh-pressure');
});
afterEach(()=>vi.unstubAllEnvs());

describe('preview web split frame',()=>{
  it.each(['gzip, deflate, br','br, GZIP; q=0.25','gzip;q=1.000'])('round trips %s byte for byte',async encoding=>{
    const response=frame(encoding);
    expect(response.headers.get('content-encoding')).toBe('gzip');
    expect(response.headers.get('content-type')).toBe(planMediaType);
    expect(response.headers.get('vary')).toBe('Accept, Authorization, Accept-Encoding');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('server-timing')).toBe('auth;dur=42');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    const raw=Buffer.from(await frame('identity').arrayBuffer());
    const packed=Buffer.from(await response.arrayBuffer());
    expect(raw.length-packed.length).toBeGreaterThan(64*1024);
    const decoded=gunzipSync(packed);
    expect(decoded.equals(raw)).toBe(true);
    // Fetch exposes the decompressed bytes while retaining response headers.
    const client=new Response(new Uint8Array(decoded),{headers:response.headers});
    expect(await decodePlanResponse(client)).toEqual(data);
  });
  it.each(['','identity','br','*','*;q=1, gzip;q=0','gzip ; q=0.000','gzip;q=1.1',
    'gzip;q=oops','gzip;q=0, gzip','xgzip'])('keeps identity for %s',encoding=>{
    const response=frame(encoding);
    expect(response.headers.has('content-encoding')).toBe(false);
    expect(response.headers.get('vary')).toContain('Accept-Encoding');
  });
  it('skips small metadata even for a large JPEG',()=>{
    const small={...data,prepared:{...data.prepared,part:{images:data.prepared.part.images}}};
    expect(frame('gzip',small).headers.has('content-encoding')).toBe(false);
  });
  it('does not change other callers or deployments',()=>{
    const unchanged=(response:Response)=>{
      expect(response.headers.has('content-encoding')).toBe(false);
      expect(response.headers.get('vary')).toBe('Accept, Authorization');
    };
    unchanged(frame('gzip',{...data,sheet:undefined}));
    unchanged(frame('gzip',data,'android'));
    unchanged(frame('gzip',data,'web','0'));
    vi.stubEnv('VERCEL_ENV','production');
    unchanged(frame('gzip'));
    vi.stubEnv('VERCEL_ENV','preview');
    vi.stubEnv('VERCEL_GIT_COMMIT_REF','another-branch');
    unchanged(frame('gzip'));
  });
});
