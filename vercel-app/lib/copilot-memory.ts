import { createHash } from 'node:crypto';
import type { PlanFeature, PlanMemory, PlanScope, PlanReview } from '../../lib/copilot/plan-intelligence';
import { readRoomExample, type RoomExample } from '../../lib/copilot/plan-learning';
import type { Result } from '../../lib/copilot/contracts';
import type { AuthenticatedRequest } from './server-auth';
import type { createUserScopedClient } from './server-auth';
import { check } from './copilot-input';
import { planReaderSite } from './plan-reader-v3';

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

// The service-only query checks source assets and limits the sample. Recheck
// source visibility through the user's current permissions on every read.
// Group by PDF so multiple plans backed by one file cannot vote independently.
export async function planRoomExamples(auth:AuthenticatedRequest,{user,org}:Context,
    scope:PlanScope):Promise<RoomExample[][]|undefined>{
  if(scope.roomExamples!==true)return;
  try {
    const {data,error}=await auth.supabase.rpc('plan_room_examples',{
      p_owner:auth.authority.userId,p_org:org,p_site:scope.projectId,p_target:scope.assetId,
    });
    if(error||!Array.isArray(data)||!data.length||data.length>512)return;
    const rows=data.filter(row=>row && typeof row.source_plan==='string' && row.source_plan.length>0 &&
      row.source_plan.length<=255 && row.source_plan!==scope.planId &&
      typeof row.source_asset==='string' && row.source_asset.length>0 &&
      row.source_asset!==scope.assetId);
    const ids=[...new Set(rows.map(row=>row.source_plan as string))];
    if(!ids.length||ids.length>64)return;
    const visible=await user.from('site_plans').select('id').eq('organization_id',org)
      .eq('chantier_id',scope.projectId).eq('file_type','pdf').in('id',ids)
      .is('deleted_at',null).is('file_deleted_at',null).is('replaced_by_plan_id',null)
      .or('is_latest_revision.is.null,is_latest_revision.eq.true');
    if(visible.error||!visible.data)return;
    const allowed=new Set(visible.data.map(row=>row.id));
    return groupExamples(rows,allowed);
  } catch { return; }
}

export function groupExamples(rows: {source_plan:string;source_asset:string;example:unknown}[], allowed:Set<string>) {
  const groups=new Map<string,RoomExample[]>();
  for(const row of rows){
    if(!allowed.has(row.source_plan))continue;
    const sample=readRoomExample(row.example);
    if(!sample)continue;
    const group=groups.get(row.source_asset);
    if(group){
      if(group.length<32)group.push(sample);
    }else if(groups.size<16)groups.set(row.source_asset,[sample]);
  }
  if(groups.size)return Array.from(groups.values());
}

// Caller must re-authorize the current asset with resolveFile even on reads.
export async function planMemory(auth:AuthenticatedRequest,context:Context,scope:PlanScope,
    change?:{version:number;review:PlanReview}):Promise<PlanMemory>{
  // The SQL review endpoint predates D1. A pin, calibration or correction
  // can change the next extraction. Never send it to the old writer while
  // the pilot is live. A read and another site retain their usual checks.
  // The database fence also covers older deployments and concurrent calls.
  if(change && (process.env.PLAN_WRITES_V3_MODE==='active' ||
      process.env.PLAN_LIVE_READS_V3_MODE==='active')){
    const org=process.env.PLAN_READER_V3_ORG;
    const site=planReaderSite();
    check(auth.authority.organizationId===context.org,'FORBIDDEN');
    check(org && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(org) &&
      (org!==context.org || (site && site!==scope.projectId)),'UNAVAILABLE');
  }
  const [{data,error},references,examples]=await Promise.all([auth.supabase.rpc('plan_review_memory',{
    p_owner:auth.authority.userId,p_org:context.org,p_site:scope.projectId,p_plan:scope.planId,
    p_asset:scope.assetId,p_page:scope.page,p_version:change?.version??null,p_review:change?.review??null,
  }),planReferences(auth,context,scope),planRoomExamples(auth,context,scope)]);
  check(!error&&data,'UNAVAILABLE');
  if(data.code==='CONFLICT'||data.code==='FORBIDDEN'||data.code==='TOO_LARGE')check(false,data.code);
  check(Number.isSafeInteger(data.version)&&Array.isArray(data.revisions),'UNAVAILABLE');
  // Only the visibility-filtered paths may provide cross-sheet data.
  const memory:PlanMemory={version:data.version,revisions:data.revisions};
  if(typeof data.metersPerWidth==='number' && data.metersPerWidth>0)memory.metersPerWidth=data.metersPerWidth;
  if(!scope.roomExamples)memory.revisions=memory.revisions.map(r=>r.example?{action:r.action,feature:r.feature}:r);
  if(references)memory.references=references;
  if(examples)memory.examples=examples;
  return memory;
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
