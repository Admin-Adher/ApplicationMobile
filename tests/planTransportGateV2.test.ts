import {beforeEach,afterEach,describe,expect,it,vi} from 'vitest';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {planMediaType} from '../lib/copilot/plan-wire';
const s=vi.hoisted(()=>({auth:vi.fn(),visible:vi.fn(),service:vi.fn(),read:vi.fn(),sign:vi.fn(),limit:vi.fn()}));
vi.mock('../vercel-app/lib/server-auth',()=>({verifiedBearer:s.auth,createUserScopedClient:()=>({rpc:s.visible}),checkPrivateMediaClient:()=>({allowed:true})}));
vi.mock('../vercel-app/lib/private-media-server',()=>({signAuthorizedObject:s.sign}));
vi.mock('../vercel-app/lib/plan-storage-v2',()=>({planStorageV2Enabled:()=>true,readPreparedV2:s.read}));
vi.mock('../vercel-app/lib/copilot-model',()=>({modelConfigured:()=>false}));
vi.mock('../vercel-app/lib/rateLimit',()=>({checkRateLimit:s.limit}));
const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/lib/copilot-opening.ts')).href;
const open=async()=> (await import(/* @vite-ignore */url)).openPlanBundle(
  new Request('https://reader.invalid',{headers:{Accept:planMediaType,'X-BuildTrack-Prepared':'1','X-BuildTrack-Compare':'1'}}),
  {projectId:'s',planId:'p',task:'plan',lang:'fr'},1);
const plan={id:'p',uri:'btmedia://a',revision_number:1,uploaded_at:'t'};
const server={authority:{user_id:'u',organization_id:'o',membership_status:'active',role:'chef_equipe'},
  ...plan,project:'s',plan:'p',prepared:{version:2},candidates:[{asset_id:'a',organization_id:'o',
    resource_type:'site_plans',resource_id:'p',object_key:'private-object',status:'ready'}]};
const visible={actor:'u',org:'o',site:{id:'s'},plan,plans:[plan],pins:[]};
beforeEach(()=>{
 s.auth.mockResolvedValue({token:'t',authUser:{id:'u'},client:{rpc:s.service}});
 s.limit.mockReturnValue({allowed:true});s.visible.mockResolvedValue({data:visible});s.service.mockResolvedValue({data:server});
 s.sign.mockResolvedValue('https://reader.invalid/file');
});
afterEach(()=>vi.resetAllMocks());
describe('V2 authorized derivative',()=>{
 it('retrieves only a bound, currently visible page and strips comparison detail',async()=>{
   s.read.mockResolvedValue({part:{images:['jpeg'],pages:[1],pageCount:1,analysis:{width:10,height:20,features:[],lines:[1]}}});
   const out=await open();
   expect(out.data.prepared.part.pages).toEqual([]);
   expect(out.data.prepared.part.analysis.lines).toEqual([]);
   expect(out.data).not.toHaveProperty('manifest');
   expect(s.service).toHaveBeenCalledWith('server_plan_read_v2',{p_site:'s',p_plan:'p',p_page:1,p_actor:'u',p_compare:true});
   expect(s.read).toHaveBeenCalledOnce();
 });
 it('does not access private bytes before both checks succeed',async()=>{
   s.visible.mockResolvedValue({data:{...visible,org:'other'}});
   await expect(open()).rejects.toThrow('FORBIDDEN');
   expect(s.read).not.toHaveBeenCalled();
   expect(s.sign).not.toHaveBeenCalled();
 });
 it('revalidates revocation, with no second signature after a missing part',async()=>{
   s.visible.mockResolvedValueOnce({data:visible}).mockResolvedValueOnce({data:null});
   await expect(open()).rejects.toThrow('FORBIDDEN');
   expect(s.auth).toHaveBeenCalledTimes(2);
   expect(s.limit).toHaveBeenCalledOnce();
   expect(s.service.mock.calls[1][0]).toBe('server_compare_prepared_plan');
   expect(s.sign).toHaveBeenCalledOnce();
 });
});
