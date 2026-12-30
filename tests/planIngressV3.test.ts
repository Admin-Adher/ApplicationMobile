import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {planMemory} from '../vercel-app/lib/copilot-memory';

const org='11111111-2222-4333-8444-555555555555';
const foreign='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const scope={projectId:'site',planId:'sheet',page:1,lang:'fr' as const,assetId:'file'};
const edit={version:2,review:{action:'correct' as const,
  feature:{id:'room',kind:'room' as const,label:'Office',x:10,y:15}}};
function session(organizationId=org,contextOrg=organizationId) {
  const rpc=vi.fn(async (name:string)=>({data:name==='plan_review_memory'?{version:3,revisions:[]}:[]}));
  const auth={supabase:{rpc},authority:{userId:'owner',organizationId}};
  const run=(projectId='site',change=true)=>planMemory(
    auth as never,{org:contextOrg,user:{} as never},{...scope,projectId},change?edit:undefined);
  return {run,rpc};
}
describe('Legacy review ingress',()=>{
  beforeEach(()=>{
    vi.stubEnv('PLAN_READER_V3_ORG',org);
    vi.stubEnv('PLAN_READER_V3_SITE','site');
    vi.stubEnv('PLAN_LIVE_READS_V3_MODE',undefined);
    vi.stubEnv('PLAN_WRITES_V3_MODE',undefined);
  });
  afterEach(()=>{ vi.unstubAllEnvs(); });
  for(const key of ['PLAN_WRITES_V3_MODE','PLAN_LIVE_READS_V3_MODE']){
    it('never sends a stale correction or a second SQL request when '+key+' owns the site',async()=>{
      vi.stubEnv(key,'active');
      const s=session();
      await expect(s.run()).rejects.toMatchObject({code:'UNAVAILABLE'});
      expect(s.rpc).not.toHaveBeenCalled();
      await expect(s.run('site',false)).resolves.toMatchObject({version:3});
      await expect(s.run('elsewhere')).resolves.toMatchObject({version:3});
      await expect(session(foreign).run()).resolves.toMatchObject({version:3});
      await expect(session(org,foreign).run()).rejects.toMatchObject({code:'FORBIDDEN'});
    });
  }
  it('refuses incomplete enrollment and never substitutes another site',async()=>{
    vi.stubEnv('PLAN_WRITES_V3_MODE','active');
    vi.stubEnv('PLAN_READER_V3_SITE','*');
    const s=session();
    await expect(s.run()).rejects.toMatchObject({code:'UNAVAILABLE'});
    vi.stubEnv('PLAN_READER_V3_ORG',undefined);
    await expect(s.run()).rejects.toMatchObject({code:'UNAVAILABLE'});
    expect(s.rpc).not.toHaveBeenCalled();
  });
  it('keeps the existing authenticated review route while the pilot is parked',async()=>{
    vi.stubEnv('PLAN_READER_V3_MODE','shadow');
    const s=session();
    await expect(s.run()).resolves.toMatchObject({version:3});
    expect(s.rpc).toHaveBeenCalledWith('plan_review_memory',expect.objectContaining({
      p_owner:'owner',p_org:org,p_site:'site',p_version:2,p_review:edit.review,
    }));
  });
});
