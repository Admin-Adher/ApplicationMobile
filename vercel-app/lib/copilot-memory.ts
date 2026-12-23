import { createHash } from 'node:crypto';
import type { PlanFeature, PlanMemory, PlanScope, PlanReview } from '../../lib/copilot/plan-intelligence';
import type { Result } from '../../lib/copilot/contracts';
import type { AuthenticatedRequest } from './server-auth';
import type { createUserScopedClient } from './server-auth';
import { check } from './copilot-input';

type Context={user:NonNullable<ReturnType<typeof createUserScopedClient>>;org:string};
type Overlay={source_plan:string;features:PlanFeature[]};

// Read through the server role only after target authorization. A user
// must also be allowed to see every detail used on the target sheet.
// A missing registration or unavailable source never blocks corrections.
export async function planReferences(auth:AuthenticatedRequest,{user,org}:Context,scope:PlanScope) {
  try {
    const {data,error}=await auth.supabase.rpc('plan_room_candidates',{
      p_org:org,p_site:scope.projectId,p_plan:scope.planId,p_asset:scope.assetId,p_page:scope.page,
    });
    if(error||!Array.isArray(data)||!data.length)return;
    const rows=data as Overlay[];
    const visible=await user.from('site_plans').select('id').eq('organization_id',org)
      .eq('chantier_id',scope.projectId).in('id',rows.map(r=>r.source_plan))
      .is('deleted_at',null).is('file_deleted_at',null).is('replaced_by_plan_id',null)
      .or('is_latest_revision.is.null,is_latest_revision.eq.true');
    if(visible.error||!visible.data)return;
    const allowed=new Set(visible.data.map(row=>row.id));
    const features=rows.filter(r=>allowed.has(r.source_plan)).flatMap(r=>r.features);
    if(features.length&&features.length<=600)return features;
  } catch { return; }
}

// Caller must re-authorize the current asset with resolveFile even on reads.
export async function planMemory(auth:AuthenticatedRequest,context:Context,scope:PlanScope,
    change?:{version:number;review:PlanReview}):Promise<PlanMemory>{
  const [{data,error},references]=await Promise.all([auth.supabase.rpc('plan_review_memory',{
    p_owner:auth.authority.userId,p_org:context.org,p_site:scope.projectId,p_plan:scope.planId,
    p_asset:scope.assetId,p_page:scope.page,p_version:change?.version??null,p_review:change?.review??null,
  }),planReferences(auth,context,scope)]);
  check(!error&&data,'UNAVAILABLE');
  if(data.code==='CONFLICT'||data.code==='FORBIDDEN'||data.code==='TOO_LARGE')check(false,data.code);
  check(Number.isSafeInteger(data.version)&&Array.isArray(data.revisions),'UNAVAILABLE');
  return references?{...data,references}:data;
}

// Best effort, process-local. Never cache media, signed links or request data.
// Re-check all permissions, plan identity, current issues and version FIRST.
const recent=new Map<string,{expires:number;result:Result}>();
export async function cachedAnswer(scope:unknown,run:()=>Promise<Result>){
  const key=createHash('sha256').update(JSON.stringify(scope)).digest('hex');
  for(const [k,item] of recent)if(item.expires<=Date.now())recent.delete(k);
  const existing=recent.get(key);
  if(existing)return {...existing.result,remaining:undefined,limit:undefined};
  const result=await run();
  if(result.mode==='model'){
    if(recent.size>=24)recent.delete(recent.keys().next().value!);
    recent.set(key,{expires:Date.now()+5*60000,result});
  }
  return result;
}
