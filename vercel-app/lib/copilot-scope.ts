import type { Input } from '../../lib/copilot/contracts';
import type { AuthenticatedRequest } from './server-auth';
import { createUserScopedClient } from './server-auth';
import { resolveAuthorizedMediaRefs } from './private-media-server';
import { check } from './copilot-input';

import type { Row, Snapshot } from './copilot-data';
import { previewPins } from './copilot-plan';
import { withSiteTools } from './copilot-site-context';
import { progressReader } from './copilot-site-progress';

type ProjectRead = {
  user: NonNullable<ReturnType<typeof createUserScopedClient>>;
  org: string;
  projectId: string;
};
const planFields = 'id,name,building,level,revision_code,revision_number,file_type';
const planFileFields = 'id,uri,uploaded_at,revision_number';

export async function openScope(auth: AuthenticatedRequest, input: Input, readPlanIdentity=false, withPicker=false, request?:Request) {
  const {authority:a, supabase:admin} = auth;
  const org = a.organizationId;
  check(org && a.userId && a.membershipStatus === 'active' &&
    ['admin','super_admin','conducteur','chef_equipe'].includes(a.role), 'FORBIDDEN');
  const canCreate = a.role === 'super_admin' || a.permissionsOverride.canCreate !== false;
  const canExport = a.role === 'super_admin' || (a.permissionsOverride.canExport ?? a.role !== 'chef_equipe');
  if (['dictate','photo','verify','reminder'].includes(input.task)) check(canCreate,'FORBIDDEN');
  const user = createUserScopedClient(auth.token);
  check(user,'UNAVAILABLE');
  // All site records use caller RLS. Private conversation storage is bound
  // separately to this validated site, organization and authenticated user.
  // A plan, its reviews and the picker only use the site identity. Avoid
  // fetching the full building/level tree again on every page and comparison.
  const planOnly = input.task === 'plan' || (input.task === 'catalog' && input.catalogFor === 'plan');
  // The parsed file request and review scope have no question. Model
  // requests (including an empty question) and duct scans keep their late,
  // independent asset check. Only caller-RLS metadata can overlap here.
  const projectId = input.projectId;
  const planId = readPlanIdentity && input.task === 'plan' && input.question === undefined && !input.ductScanRef
    ? input.planId : undefined;
  const identity = Promise.all([
    user.from('chantiers').select(planOnly ? 'id,name' : 'id,name,company_ids,buildings').eq('id',input.projectId)
      .eq('organization_id',org).is('deleted_at',null).maybeSingle(),
    admin.from('inspection_projects').select('enabled,ai_enabled').eq('organization_id',org)
      .eq('chantier_id',input.projectId).maybeSingle(),
    planId ? projectRows({user,org,projectId},'site_plans',planFileFields)
      .eq('id',planId).maybeSingle() : undefined,
  ]);
  // Only for the file + picker request. Fetch the first page of labels
  // under the same caller RLS as the selected plan, independently of the
  // two project checks. A failed/slow list must never block openScope.
  // Further pages, pins, registry access and signatures await authorization.
  let firstPage = planId && withPicker && !input.assetId
    ? readPage({user,org,projectId},'site_plans',planFields,0)
    : undefined;
  // The project may be denied before snapshot can consume this promise.
  // Leave the original rejection intact for its normal error handling.
  void firstPage?.catch(() => undefined);
  const [site, config, planRow] = await identity;
  check(!site.error && !config.error,'UNAVAILABLE');
  check(site.data && config.data?.enabled === true,'FORBIDDEN');
  // One use, bound to these exact request objects. No metadata leaves
  // this closure, and media authorization and signing remain in resolveFile.
  let consumed = false;
  function takePlanRow(caller: AuthenticatedRequest, request: Input) {
    if (consumed || !planId || caller !== auth || request !== input ||
        request.projectId !== projectId || request.planId !== planId ||
        request.task !== 'plan' || request.ductScanRef || request.question !== undefined) return;
    consumed = true;
    return planRow;
  }
  function takePickerPage(siteId:string) {
    if (siteId !== projectId) return;
    const pending = firstPage;
    firstPage = undefined;
    return pending;
  }
  const readProgressV3=request&&input.task==='chat'?progressReader(request,auth,projectId):undefined;
  return {user, org, site:site.data as Row, projectId, canCreate, canExport, takePlanRow, takePickerPage, readProgressV3,
    enabled: config.data.ai_enabled === true};
}

type Scope = Awaited<ReturnType<typeof openScope>>;

function projectRows(scope: ProjectRead, table: string, fields: string) {
  let query = scope.user.from(table).select(fields).eq('organization_id',scope.org);
  if (table !== 'companies') query = query.eq('chantier_id',scope.projectId);
  if (table === 'reserves') query = query.is('deleted_at',null).is('archived_at',null);
  if (table === 'site_plans') query = query.is('deleted_at',null).is('file_deleted_at',null)
    .is('replaced_by_plan_id',null).or('is_latest_revision.is.null,is_latest_revision.eq.true').in('file_type',['pdf','image']);
  return query;
}

export async function resolveFile(auth: AuthenticatedRequest, scope: Scope, input: Input, includePins=false) {
  const plan = input.task === 'plan';
  const fileId = plan ? input.planId : input.documentId;
  check(fileId);
  const planRow = scope.takePlanRow?.(auth,input);
  const lookup = planRow ?? await projectRows(scope,
    plan ? 'site_plans' : 'documents',input.ductScanRef?'id,uri,file_type':plan?planFileFields:'id,uri')
    .eq('id',fileId).maybeSingle();
  check(!lookup.error,'UNAVAILABLE');
  const ref = (lookup.data as unknown as Row | null)?.uri;
  check(typeof ref === 'string' && ref,'FORBIDDEN');
  if (input.ductScanRef) {
    check(plan && scope.canCreate && (lookup.data as unknown as Row)?.file_type==='pdf' && ref===input.ductScanRef, 'FORBIDDEN');
    const a=auth.authority;
    check(a.role==='super_admin' || (a.permissionsOverride.canEdit ?? a.role!=='chef_equipe'), 'FORBIDDEN');
  }
  // After verifying this plan under RLS, signing and the caller's pins
  // are independent reads. Neither is returned until both checks succeed.
  const withPins = plan && (!input.assetId || includePins) && !input.ductScanRef;
  // Only a plan row from this request's scoped lookup can suggest which
  // link to check concurrently. The resolver still performs a fresh RLS read.
  const prefetched=planRow?.data as unknown as Row | null | undefined;
  const [[file],records] = await Promise.all([
    prefetched?.id===fileId
      ? resolveAuthorizedMediaRefs(auth,[ref],180,{id:fileId,assetId:input.assetId})
      : resolveAuthorizedMediaRefs(auth,[ref],180),
    withPins ? rows(scope,'reserves','id,title,status,kind,plan_id,plan_number,plan_x,plan_y',fileId) : undefined,
  ]);
  check(file && file.url.startsWith('https://') && (!input.assetId || input.assetId === file.assetId),'FORBIDDEN');
  if (records) {
    const row=lookup.data as unknown as Row;
    // Only registry-backed versions can reuse derived pixels. The caller
    // must still sign and authorize this exact asset and reload all pins.
    const version=ref==='btmedia://'+file.assetId && typeof row.uploaded_at==='string' && row.uploaded_at
      ? JSON.stringify([row.uploaded_at,row.revision_number]) : undefined;
    return {url:file.url,assetId:file.assetId,...(version?{renderVersion:version}:{}),...previewPins(records,fileId)};
  }
  return {url:file.url, assetId:file.assetId};
}

async function readPage(scope: ProjectRead, table: string, fields: string, offset:number, planId?: string) {
  const query = projectRows(scope,table,fields);
  if (planId) query.eq(table === 'reserves' ? 'plan_id' : 'id', planId);
  const {data,error} = await query.order('id').range(offset,offset+499);
  check(!error && data,'UNAVAILABLE');
  return data as unknown as Row[];
}

// Paginate explicitly. Never present a truncated count as the site total.
async function rows(scope: Scope, table: string, fields: string, planId?: string,
    firstPage?:Promise<Row[]>): Promise<Row[]> {
  const result: Row[] = [];
  for (let offset=0; offset<20000; offset+=500) {
    const data = firstPage && offset===0 ? await firstPage : await readPage(scope,table,fields,offset,planId);
    result.push(...data);
    if (data.length < 500) return result;
  }
  check(false,'TOO_LARGE');
}

export async function snapshot(scope: Scope, input: Input): Promise<Snapshot> {
  const {task,documentId,planId,catalogFor,projectId}=input;
  const {site} = scope;
  if (task === 'catalog' && catalogFor === 'plan') {
    const plans = await rows(scope,'site_plans',planFields,undefined,scope.takePickerPage?.(projectId));
    return {site,plans,reserves:[],visits:[],companies:[],lots:[],tasks:[],documents:[]};
  }
  if (task === 'plan') {
    check(planId);
    const [plans,reserves] = await Promise.all([
      rows(scope,'site_plans',planFields,planId),
      rows(scope,'reserves','id,plan_id,plan_number,plan_x,plan_y,title,description,zone,status,kind,priority,deadline',planId),
    ]);
    check(plans.length === 1,'FORBIDDEN');
    return {site,plans,reserves,visits:[],companies:[],lots:[],tasks:[],documents:[]};
  }
  const needed = (...tasks: string[]) => task === 'catalog' || tasks.includes(task);
  const [reserves,visits,companies,lots,tasks,plans,documents] = await Promise.all([
    task!=='search' ? rows(scope,'reserves', task==='catalog'
      ? 'id,title,building,level,zone,companies,company,status,deadline,plan_number,created_at,kind'
      : task==='summary'
      ? 'id,title,building,level,zone,companies,company,priority,status,deadline,plan_number,created_at,closed_at,kind'
      : 'id,title,description,building,level,zone,companies,company,priority,status,lot_id,deadline,plan_number,plan_id,plan_x,plan_y,visite_id,created_at,closed_at,kind') : [],
    needed('visit','chat','summary') ? rows(scope,'visites', task==='catalog' || task==='summary'
      ? 'id,title,date,status,building,level,zone'
      : 'id,title,date,status,notes,building,level,zone,reserve_ids,checklist_items') : [],
    needed('photo','dictate','reminder','chat','summary') ? rows(scope,'companies','id,name') : [],
    needed('photo','dictate','reminder','chat') ? rows(scope,'lots','id,name,company_id') : [],
    ['summary','delays','chat'].includes(task) ? rows(scope,'tasks','id,title,status,company,deadline,start_date,progress,priority') : [],
    needed('chat') || (task === 'search' && !documentId) ? rows(scope,'site_plans',planFields) : [],
    needed('search','chat') ? rows(scope,'documents','id,name,category,type,version,uploaded_at') : [],
  ]);
  const ids = new Set(Array.isArray(site.company_ids) ? site.company_ids : []);
  const known = new Set(reserves.flatMap(r => [r.company,...(Array.isArray(r.companies) ? r.companies : [])]).filter(Boolean));
  const affiliated = companies.filter(c => ids.size ? ids.has(c.id)
    : lots.some(l => l.company_id === c.id) || known.has(c.name) || known.has(c.id));
  return withSiteTools(scope,input,{site,reserves,visits,companies:affiliated,lots,tasks,plans,documents});
}
