import { createHash } from 'node:crypto';
import type { PlanMemory, PlanScope, PlanReview } from '../../lib/copilot/plan-intelligence';
import type { Result } from '../../lib/copilot/contracts';
import type { AuthenticatedRequest } from './server-auth';
import { check } from './copilot-input';

// Caller must re-authorize the current asset with resolveFile even on reads.
export async function planMemory(auth:AuthenticatedRequest,org:string,scope:PlanScope,
    change?:{version:number;review:PlanReview}):Promise<PlanMemory>{
  const {data,error}=await auth.supabase.rpc('plan_review_memory',{
    p_owner:auth.authority.userId,p_org:org,p_site:scope.projectId,p_plan:scope.planId,
    p_asset:scope.assetId,p_page:scope.page,p_version:change?.version??null,p_review:change?.review??null,
  });
  check(!error&&data,'UNAVAILABLE');
  if(data.code==='CONFLICT'||data.code==='FORBIDDEN'||data.code==='TOO_LARGE')check(false,data.code);
  check(Number.isSafeInteger(data.version)&&Array.isArray(data.revisions),'UNAVAILABLE');
  return data;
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
