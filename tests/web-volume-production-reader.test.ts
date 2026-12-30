import {afterEach,describe,expect,it,vi} from 'vitest';
import {requestPlanFile} from '../vercel-app/app/web/copilot/plan-file-client';
import {pendingForegroundRead} from '../vercel-app/lib/plan-read-priority';

const plan = {task:'plan' as const,projectId:'project',planId:'sheet',lang:'fr' as const,page:1};
const controller=new AbortController();
const headers={Authorization:'Bearer synthetic','X-BuildTrack-Client':'web'};

describe('Production drawing access',()=>{
  afterEach(()=>vi.unstubAllGlobals());
  it('uses the existing JSON route, scoped per request and without preview flags',async()=>{
    const file={assetId:'asset',url:'https://example.invalid/sheet'};
    const send=vi.fn(async (_url:string,_init:RequestInit)=>Response.json(file));
    vi.stubGlobal('fetch',send);
    const opening=requestPlanFile(plan,headers,controller.signal,false);
    expect(pendingForegroundRead()).toBeDefined();
    expect(await opening).toEqual(file);
    expect(pendingForegroundRead()).toBeUndefined();
    const [url,options]=send.mock.calls[0];
    expect(url).toBe('/api/copilot/file');
    expect(options).toMatchObject({method:'POST',cache:'no-store',redirect:'error',priority:'high'});
    expect(options.signal).toBe(controller.signal);
    expect(options.headers).toEqual({...headers,'Content-Type':'application/json',
      'X-BuildTrack-Prepared':'1','X-BuildTrack-Plan-Reviews':'1'});
    expect(JSON.parse(String(options.body))).toEqual({projectId:'project',task:'plan',planId:'sheet',lang:'fr'});
  });
  it.each([[401,'SESSION'],[403,'FORBIDDEN']] as const)('does not reuse a grant after %i',async(status,message)=>{
    const send=vi.fn().mockResolvedValueOnce(Response.json({assetId:'a',url:'https://example.invalid/first'}))
      .mockResolvedValueOnce(new Response(null,{status}));
    vi.stubGlobal('fetch',send);
    await requestPlanFile(plan,headers,controller.signal,false);
    await expect(requestPlanFile(plan,headers,controller.signal,false)).rejects.toThrow(message);
    expect(send).toHaveBeenCalledTimes(2);
    expect(pendingForegroundRead()).toBeUndefined();
  });
});
