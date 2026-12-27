import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {downloadPlanReport} from '../vercel-app/lib/web-plan-report-v3';
import {buildIndividualReserveHtml,buildGlobalReservesHtml} from '../vercel-app/lib/reportBuilder';
import {fieldReportTranslator} from '../vercel-app/lib/field-report-translation';
import {localeForLang} from '../vercel-app/lib/i18n';
import {buildCsvReport} from '../lib/reserveCsv';

const active={id:'one',organization_id:'org',chantier_id:'site',version:7,deleted_at:null,archived_at:null,
  plan_id:'Plan <A>',plan_number:19,status:'open',priority:'medium',company:'__proto__',title:'=SUM(1,2)<script>alert(1)</script>'};
const session={access_token:'test-session',user:{id:'user',is_anonymous:false}};
const response=(headers:Record<string,string>={})=>new Response('test-binary',{headers:{
  'content-type':'application/pdf','x-bt-report-rows':'1','x-bt-report-until':String(Date.now()+30000),...headers}});
const options=()=>({
  type:'individual_reserve' as const,user:'user',org:'org',language:'fr' as const,rows:[{...active}],
  confirmed:()=>[{...active}],current:()=>true,signal:new AbortController().signal,
  getSession:vi.fn(async()=>session),download:vi.fn(),
});
afterEach(()=>vi.unstubAllGlobals());

describe('D1 report downloads',()=>{
  it('uses the PDF route with an exact selection only and confirms identity before delivery',async()=>{
    const api=vi.fn(async (_url:string,_init:RequestInit)=>response());
    vi.stubGlobal('fetch',api);
    const x=options();
    await downloadPlanReport(x);
    const [url,init]=api.mock.calls[0];
    expect(url).toBe('/api/generate-pdf');
    expect(init).toMatchObject({method:'POST',credentials:'omit',cache:'no-store',mode:'same-origin',redirect:'error'});
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer test-session');
    expect(JSON.parse(String(init.body))).toEqual({reportV3:true,site:'site',language:'fr',type:x.type,selection:[['one',7]]});
    expect(x.getSession).toHaveBeenCalledTimes(2);
    expect(x.download).toHaveBeenCalledExactlyOnceWith(expect.any(Blob),'BuildTrack_individual_reserve_fr.pdf');
  });

  it('keeps reports tied to the live account and fresh rows throughout transfer',async()=>{
    for(const action of ['logout','change','revoke','abort','refresh']){
      const x=options(),cancel=new AbortController();
      let current=true,record={...active};
      x.signal=cancel.signal;
      x.current=()=>current;
      x.confirmed=()=>[record];
      vi.stubGlobal('fetch',vi.fn(async()=>{
        if(action==='logout')current=false;
        if(action==='change')x.getSession.mockResolvedValue({...session,user:{...session.user,id:'different'}});
        if(action==='revoke')record={...active,version:8};
        if(action==='abort')cancel.abort();
        if(action==='refresh')x.getSession.mockResolvedValue({...session,access_token:'other'});
        return response();
      }));
      await expect(downloadPlanReport(x)).rejects.toThrow();
      expect(x.download).not.toHaveBeenCalled();
    }
  });

  it('refuses mismatched scopes and incomplete or stale results without print fallback',async()=>{
    const api=vi.fn(async()=>response());
    vi.stubGlobal('fetch',api);
    for(const patch of [{organization_id:'wrong'},{chantier_id:'another'},{version:6},{deleted_at:'revoked'},{archived_at:'archive'}]){
      const x=options();
      await expect(downloadPlanReport({...x,rows:[{...active,...patch}]})).rejects.toThrow();
      expect(x.download).not.toHaveBeenCalled();
    }
    expect(api).not.toHaveBeenCalled();
    for(const result of [new Response(null,{status:403}),response({'content-type':'text/html'}),
      response({'x-bt-report-rows':'2'}),response({'x-bt-report-until':'1000'})]){
      const x=options();
      api.mockResolvedValueOnce(result);
      await expect(downloadPlanReport(x)).rejects.toThrow();
      expect(x.download).not.toHaveBeenCalled();
    }
  });

  it('builds escaped sheets and text summaries with permanent numbers and a spreadsheet-safe CSV',()=>{
    for(const language of ['fr','en','es'] as const){
      const model={language,chantierName:'<Fixture>',reserve:active,reserves:[active],planTextOnly:true};
      const one=buildIndividualReserveHtml(model),summary=buildGlobalReservesHtml(model);
      expect(one).toContain('Plan &lt;A&gt; · #19');
      expect(one).not.toContain('<script>');
      expect(summary).not.toContain('<script>');
      expect(summary).toContain('__proto__');
      expect(summary).toContain('&lt;Fixture&gt;');
      expect(summary).not.toContain('<img');
      const csv=buildCsvReport([active],fieldReportTranslator(language),localeForLang(language));
      expect(csv).toContain('"\'=SUM(1,2)');
      expect(csv).not.toContain('reportsPdf.');
    }
  });

  it('keeps long descriptions and wraps unbroken labels without reserving space for an absent plan',()=>{
    const row={...active,description:'x'.repeat(320)+' END'};
    const model={language:'fr',chantierName:'Test',reserve:row,reserves:[row]};
    const list=buildGlobalReservesHtml({...model,completeText:true});
    expect(list).toContain(row.description);
    expect(list).toContain('overflow-wrap: anywhere');
    expect(buildGlobalReservesHtml(model)).not.toContain(row.description);
    const sheet=buildIndividualReserveHtml({...model,planTextOnly:true});
    expect(sheet).toContain('overflow-wrap: anywhere');
    expect(sheet).toContain('display:block;margin-bottom:10px');
  });

  it('routes before any public-media replacement, email or client-side SQL fallback',()=>{
    const read=(name:string)=>readFileSync(resolve(import.meta.dirname,'../vercel-app/app',name),'utf8');
    const page=read('web/page.tsx'),route=read('api/generate-pdf/route.ts');
    const branch=route.indexOf('if (protectedReport(');
    expect(branch).toBeGreaterThan(route.indexOf('await authenticatedCallerProfile(req'));
    expect(branch).toBeLessThan(route.indexOf('collectRegistryMediaRefs(payload)'));
    expect(route).toContain('return renderPdfBuffer(html, true)');
    expect(page.indexOf('await downloadPilotReport(type,')).toBeGreaterThan(0);
    expect(page.indexOf('await downloadPilotReport(type,')).toBeLessThan(page.indexOf('await withPdfRemoteReservePhotoList(targetReserves'));
    expect(page).toContain("await downloadPilotReport('csv_reserves'");
  });
});
