import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '../vercel-app/app/api/storage/plan-pdf/route';
import { planPdfTransport } from '../vercel-app/lib/plan-pdf-transport';
import { createDedicatedPdfLoadingTask } from '../vercel-app/app/web/plan-reserve-workspace/pdfjs-client';
import { readTimingPdf } from '../vercel-app/app/web/plan-reserve-workspace/plan-timing';

const root = 'https://account.r2.cloudflarestorage.com/files/documents/';
const query = new URLSearchParams({
  'X-Amz-Date':'20260101T120000Z', 'X-Amz-Expires':'180',
  'X-Amz-Credential':'key/20260101/auto/s3/aws4_request',
  'X-Amz-Algorithm':'AWS4-HMAC-SHA256', 'X-Amz-SignedHeaders':'host',
  'X-Amz-Signature':'a'.repeat(64),
});
const uri = root+'a%20b.pdf?'+query;
const req = (url=uri, headers: Record<string,string> = {}) => new Request('https://app.invalid/api/storage/plan-pdf',{
  headers:{Authorization:'PlanPDF '+url,...headers},
});
const send = vi.fn<typeof fetch>();
describe('private plan transport',()=>{
  beforeEach(()=>{
    vi.stubEnv('R2_ACCOUNT_ID','account');
    vi.stubEnv('R2_BUCKET','files');
    vi.stubEnv('R2_ACCESS_KEY_ID','key');
    vi.stubGlobal('fetch',send.mockReset());
  });
  afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
  it('uses the same private path for cold PDF.js loads and split view prefetch',async()=>{
    const source = planPdfTransport(uri)!;
    expect(source.url).toBe('/api/storage/plan-pdf');
    const getDocument=vi.fn(()=>({}));
    createDedicatedPdfLoadingTask({getDocument,PDFWorker:class{}},{url:uri,disableStream:true});
    expect(getDocument).toHaveBeenCalledWith(expect.objectContaining({...source,disableStream:true}));
    send.mockResolvedValueOnce(new Response('%PDF-test'));
    const bytes=await readTimingPdf(uri,new AbortController().signal);
    expect(new TextDecoder().decode(bytes.data)).toBe('%PDF-test');
    expect(send).toHaveBeenCalledWith(source.url,expect.objectContaining({headers:source.httpHeaders,cache:'no-store'}));
    expect(planPdfTransport('blob:local')).toBeUndefined();
    expect(planPdfTransport('https://else.invalid/test.pdf')).toBeUndefined();
  });
  it('relays a signed scoped plan with the same access and range checks', async()=>{
    const id='00000000-0000-4000-8000-000000000001';
    const scoped=uri.replace('documents/a%20b.pdf',id+'/document/'+id+'/plan_sample.pdf');
    expect(planPdfTransport(scoped)?.httpHeaders.Authorization).toBe('PlanPDF '+scoped);
    send.mockResolvedValueOnce(new Response('%PDF-test',{headers:{'Content-Type':'application/pdf'}}));
    const r=await GET(req(scoped));
    expect(r.status).toBe(200);
    expect(String(send.mock.calls[0][0])).toBe(scoped);
    expect(r.headers.get('cache-control')).toContain('no-store');
    for(const bad of [scoped.replace('/document/','/photo/'),scoped.replace(id,'invalid'),
      scoped.replace('plan_','photo_'),scoped.replace('sample','a%2fb'),scoped.replace('sample','nested/b'),
      scoped.split('?')[0],scoped.replace('.pdf','.jpg')]){
      expect(planPdfTransport(bad)).toBeUndefined();
      expect((await GET(req(bad))).status).toBe(403);
    }
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('streams the exact approved GET without cookies, redirection or upstream headers',async()=>{
    send.mockResolvedValueOnce(new Response('%PDF-test',{headers:{'Content-Type':'application/pdf','Set-Cookie':'untrusted','Cache-Control':'public'}}));
    const r=await GET(req(uri,{cookie:'secret'}));
    expect(await r.text()).toBe('%PDF-test');
    expect(r.headers.get('cache-control')).toContain('no-store');
    expect(r.headers.has('set-cookie')).toBe(false);
    const [url,opts]=send.mock.calls[0];
    expect(String(url)).toBe(uri);
    expect(opts).toMatchObject({redirect:'error',method:'GET',cache:'no-store',credentials:'omit'});
    expect(Object.keys(opts!.headers!)).toEqual(['Accept-Encoding']);
  });
  it('preserves partial responses and cancellation',async()=>{
    send.mockResolvedValueOnce(new Response('test',{status:206,headers:{'Content-Type':'application/pdf','Content-Range':'bytes 5-8/9','Accept-Ranges':'bytes'}}));
    const ctl=new AbortController();
    const r=await GET(new Request(req(uri,{Range:'bytes=5-8'}),{signal:ctl.signal}));
    expect(r.status).toBe(206);
    expect(r.headers.get('content-range')).toBe('bytes 5-8/9');
    expect(send.mock.calls[0][1]?.headers).toHaveProperty('Range','bytes=5-8');
    ctl.abort();
    expect(send.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
  it('rejects alternate origins, buckets, paths, unsigned requests and ambiguous credentials',async()=>{
    for(const bad of ['',root+'a.pdf',uri.replace('account.','else.'),uri.replace('https:','http:'),
      uri.replace('.com/','.com@else.invalid/'),uri.replace('/files/','/other/'),
      uri.replace('documents','photos'),uri.replace('documents/','documents/../'),
      uri.replace('key','other'),uri.replace('180','999'),uri+'&X-Amz-Expires=180',uri+'#bad']) {
      expect((await GET(req(bad))).status).toBe(403);
    }
    expect((await GET(req(uri,{'sec-fetch-site':'cross-site'}))).status).toBe(403);
    expect((await GET(req(uri,{Range:'bytes=1-3,5-9'}))).status).toBe(416);
    expect(send).not.toHaveBeenCalled();
  });
  it('never retries expired grants or returns provider diagnostics and non-PDF content',async()=>{
    send.mockResolvedValueOnce(new Response('private',{status:403})).mockResolvedValueOnce(new Response('invalid'));
    const denied=await GET(req());
    expect(denied.status).toBe(403);
    expect(await denied.text()).toBe('');
    expect(send).toHaveBeenCalledTimes(1);
    expect((await GET(req())).status).toBe(502);
  });
});
