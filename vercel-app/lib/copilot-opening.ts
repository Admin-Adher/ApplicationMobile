import type { JointFile } from './joint-transfer';
import { createHash } from 'node:crypto';
import type { Input } from '../../lib/copilot/contracts';
import type { PlanMemory } from '../../lib/copilot/plan-intelligence';
import type { Row } from './copilot-data';
import { catalog } from './copilot-evidence';
import { check } from './copilot-input';
import { groupExamples } from './copilot-memory';
import { modelConfigured } from './copilot-model';
import { layerReader, readPlanLayers } from './plan-layers';
import { readPrepared } from './prepared-response';
import { previewPins } from './copilot-plan';
import { signAuthorizedObject } from './private-media-server';
import { checkRateLimit } from './rateLimit';
import { planIdentity, planReader } from './plan-reader-acl';
import { bearerToken, checkPrivateMediaClient, createServiceClient, createUserScopedClient, verifiedBearer } from './server-auth';

// Only the caller's current menu establishes visibility of other plans.
// A missing/oversize review uses the usual separately authorized read.
function firstReviews(raw: Row | undefined, plans: Row[], owner: string, input: Input, assetId: string, page: number) {
  if (!raw || raw.asset !== assetId || raw.page !== page || !Array.isArray(raw.references)
      || !raw.references.every(r => r && typeof r.source_plan === 'string' && Array.isArray(r.features))
      || !Array.isArray(raw.examples) || raw.examples.length > 512) return;
  const { projectId, planId, lang } = input;
  const source = raw.memory;
  if (!source || source.code || !Number.isSafeInteger(source.version) || source.version < 0 ||
      !Array.isArray(source.revisions)) return;
  const memory: PlanMemory = { version:source.version, revisions:source.revisions };
  if (typeof source.metersPerWidth === 'number' && source.metersPerWidth > 0) memory.metersPerWidth = source.metersPerWidth;
  const ids = new Set(plans.map(p => p.id));
  const references = raw.references.filter(r => ids.has(r.source_plan)).flatMap(r => r.features);
  if (references.length && references.length <= 600) memory.references = references;
  const pdfs = new Set(plans.filter(p => p.file_type === 'pdf').map(p => p.id));
  const examples = raw.examples.filter(r => r && typeof r.source_plan === 'string' && r.source_plan &&
    r.source_plan.length <= 255 && r.source_plan !== planId && typeof r.source_asset === 'string' &&
    r.source_asset && r.source_asset !== assetId);
  if (new Set(examples.map(r => r.source_plan)).size <= 64) memory.examples = groupExamples(examples,pdfs);
  return { owner, projectId, planId, lang, page, assetId, memory };
}

// Returns undefined only for the existing paginated/indirect reader or a
// rolling migration. Authorization failures never fall back to another file.
export async function openPlanBundle(request: Request, input: Input, page: number,
  ready?:(file:JointFile,timing:string)=>void) {
  const started = Date.now();
  const preparedRequested=page===1 && request.headers.get('x-buildtrack-prepared')==='1';
  const layers=preparedRequested && request.headers.get('x-buildtrack-client')==='web' ? layerReader() : undefined;
  const reader=layers && planReader();
  // PostgREST verifies the bearer. This narrow RPC checks auth.users AND
  // auth.sessions before any actor, stamp or service call can be used.
  const bearer=reader && bearerToken(request);
  const scoped=bearer ? createUserScopedClient(bearer) : undefined;
  const ticket=scoped ? await planIdentity(scoped,request.signal) : undefined;
  if(reader)check(ticket,'SESSION');
  const session = ticket && bearer ? {client:createServiceClient(),token:bearer,authUser:{id:ticket.actor}}
    : await verifiedBearer(request,undefined,{reportUnavailable:true});
  check(session,'SESSION');
  const {client,token,authUser:{id:owner}} = session;
  const authenticated = Date.now();
  check(checkRateLimit('copilot:'+owner,45,60000).allowed,'RATE');
  const {projectId,planId,lang} = input;
  check(input.task === 'plan' && planId && !input.assetId && !input.ductScanRef &&
    Number.isSafeInteger(page) && page >= 1 && page <= 9999);
  check(client,'UNAVAILABLE');
  const caller = scoped ?? createUserScopedClient(token);
  check(caller,'UNAVAILABLE');
  check(!request.signal.aborted,'NETWORK');
  const keys = {p_site:projectId,p_plan:planId};
  const comparison=preparedRequested && request.headers.get('x-buildtrack-compare')==='1' &&
    request.headers.get('x-buildtrack-plan-catalog')!=='1';
  const access=ticket && reader ? await reader(ticket,
    {kind:comparison?'compare':'volume',scope:projectId,plan:planId},caller,request.signal) : undefined;
  const resolveName=layers ? 'server_plan_read_v2' : comparison ? 'server_compare_prepared_plan' :
    preparedRequested ? 'server_open_prepared_plan' : 'server_plan_open';
  let visibilityMs=0, resolverMs=0;
  const source=async()=>{
    const visibility=caller.rpc(comparison?'plan_compare_visible':'plan_open_visible',keys);
    const resolver=client.rpc(resolveName,{...keys,p_actor:owner,p_page:page,...(layers?{p_compare:comparison}:{})});
    // A fast sheet change can abandon both requests. Let the upstream
    // transport release them even while it is still receiving a large page.
    return Promise.all([
      Promise.resolve(visibility.abortSignal?.(request.signal) ?? visibility)
        .then(result=>{ visibilityMs=Date.now()-authenticated;return result; }),
      Promise.resolve(resolver.abortSignal?.(request.signal) ?? resolver)
        .then(result=>{ resolverMs=Date.now()-authenticated;return result; }),
    ]);
  };
  const [visible,service]=access?.data ?
    [{data:access.data.visible,error:null},{data:access.data.service,error:null}] : await source();
  const loaded = Date.now();
  check(!request.signal.aborted,'NETWORK');
  const errors = [visible.error,service.error].filter(Boolean);
  if (!layers && errors.length && errors.every(e => e?.code === 'PGRST202')) return;
  check(!errors.length,'UNAVAILABLE');
  const v = visible.data, s = service.data;
  const a = s?.authority;
  check(v && s && v.actor === owner && a?.user_id === owner && a.organization_id &&
    a.organization_id === v.org && a.membership_status === 'active' &&
    ['admin','super_admin','conducteur','chef_equipe'].includes(a.role),'FORBIDDEN');
  const gate = checkPrivateMediaClient(request,s.control);
  check(gate.allowed,gate.status === 503 ? 'UNAVAILABLE' : 'FORBIDDEN');
  check(v.site?.id === projectId && s.project === projectId && s.plan === planId,'FORBIDDEN');
  check(Array.isArray(v.plans) && Array.isArray(v.pins) && Array.isArray(s.candidates),'UNAVAILABLE');
  if (v.plans.length > 500 || v.pins.length > 500) return;
  const plan = v.plan;
  check(plan?.id === planId && plan.uri && plan.uri === s.uri &&
    plan.revision_number === s.revision_number && plan.uploaded_at === s.uploaded_at &&
    v.plans.some((p:Row) => p.id === planId && p.revision_number === plan.revision_number) &&
    v.pins.every((r:Row) => r.plan_id === planId),'FORBIDDEN');
  if (!s.candidates.length) return;
  const [asset] = s.candidates;
  const ref = plan.uri as string;
  const path = ref.split('?')[0];
  const canonical = ref === 'btmedia://'+asset.asset_id;
  check(s.candidates.length === 1 && asset.asset_id && asset.object_key &&
    asset.organization_id === v.org && asset.resource_type === 'site_plans' && asset.resource_id === planId &&
    (asset.status === 'ready' || asset.status === 'legacy') &&
    (canonical || (!ref.startsWith('btmedia://') && (path === asset.legacy_url ||
      path.replace(/^\/?(photos|documents)\//i,'') === asset.object_key))),'FORBIDDEN');

  if(access){
    await access.confirm({visible:v,service:s});
    if(access.data)console.info('plan-reader-acl',comparison?'compare':'volume','granted','live');
  }
  // Only an explicit 3D open needs this optional read. Reuse the live
  // user-scoped plan and exact asset grant above, never a cached decision.
  // Saves always go through the dedicated endpoint and recheck all rights.
  const withHeights=!comparison&&request.headers.get('x-buildtrack-elevation')==='1'
    && request.headers.get('x-buildtrack-plan-catalog')!=='1';
  const volumePdf=withHeights && page===1 &&
    typeof plan.uploaded_at==='string' && !!plan.uploaded_at &&
    v.plans.some((p:Row)=>p.id===planId && p.file_type==='pdf' && p.revision_number===plan.revision_number);
  const joint=volumePdf && request.headers.get('x-buildtrack-joint')==='1';
  // A read-only opening can consume the aggregate on the same live grant.
  // A manual refresh, contribution, withdrawal or profile edit must go back
  // through its own endpoint. Neither reviews nor actor metadata go to KV.
  const extras=volumePdf && preparedRequested && request.headers.get('x-buildtrack-client')==='web' &&
    request.headers.get('x-buildtrack-volume-extras')==='1';
  const fromKV=layers && s.prepared?.version===2;
  let layerMs=0;
  // A new plan may still have a v1 page before conversion. An unavailable or
  // damaged KV page uses the original PDF, never another registry lookup.
  const preparedRead=preparedRequested ? (layers && fromKV
    ? readPlanLayers(client,s.prepared,asset,projectId,planId,canonical,request.signal,layers,extras)
    : readPrepared(client,s.prepared,asset,projectId,planId,canonical))
    .catch(()=>undefined).finally(()=>{layerMs=Date.now()-loaded;}) : undefined;
  const url=await signAuthorizedObject(client,asset,180);
  check(typeof url==='string' && url.startsWith('https://'),'UNAVAILABLE');
  check(!request.signal.aborted,'NETWORK');
  const assetId = String(asset.asset_id);
  const signed=Date.now();
  // Match the exact selection in volume-launch.media(), including a legacy
  // reference and the uploaded revision. No object key is sent to the viewer.
  const sheet=joint ? createHash('sha256').update(JSON.stringify([owner,projectId,planId,ref,
    JSON.stringify([plan.uploaded_at,plan.revision_number]),assetId])).digest('hex') : undefined;
  const accessTiming = 'auth;dur='+(authenticated-started)+', plan;dur='+(loaded-authenticated)+
    ', visibility;dur='+visibilityMs+', resolver;dur='+resolverMs+', sign;dur='+(signed-loaded);
  // Only release the exact private URL after both current access checks,
  // client policy, registry match, signature and revision binding.
  if(sheet && extras && asset.provider==='r2')ready?.({url,assetId,sheet},accessTiming);
  const allowed=(flag:unknown)=>flag===undefined||flag===true;
  const editor=['admin','super_admin','conducteur'].includes(a.role)&&
    allowed(a.permissions_override?.canCreate)&&allowed(a.permissions_override?.canEdit);
  let heightsMs=0, checksMs=0, shapesMs=0;
  const [prepared,volumeElevation,volumeChecks,volumeShapes]=await Promise.all([
    preparedRead,
    withHeights?import('./volume-elevation-store').then(({initialElevation})=>
      initialElevation({owner,projectId,planId,assetId,page},v.org,editor,request.signal))
      .catch(()=>undefined).finally(()=>{heightsMs=Date.now()-signed;}):undefined,
    (extras||sheet)&&checkRateLimit('volume-profile:'+owner,45,60000).allowed
      ?import('./volume-opening-checks').then(({openingChecks})=>
        openingChecks(owner,projectId,v.org,request.signal))
        .catch(()=>undefined).finally(()=>{checksMs=Date.now()-signed;}):undefined,
    extras&&checkRateLimit('volume-shapes:read:'+owner,30,60000).allowed
      ?import('./volume-opening-shapes').then(({openingShapes})=>
        openingShapes(owner,projectId,v.org,request.signal))
        .catch(()=>undefined).finally(()=>{shapesMs=Date.now()-signed;}):undefined,
  ]);
  check(!request.signal.aborted,'NETWORK');
  const renderVersion = canonical && typeof plan.uploaded_at === 'string' && plan.uploaded_at
    ? JSON.stringify([plan.uploaded_at,plan.revision_number]) : undefined;
  const reviews = firstReviews(s.review,v.plans,owner,input,assetId,page);
  // A file open consumes no AI. The optional balance is still verified
  // by the model route before every inference, never inferred here.
  const picker = request.headers.get('x-buildtrack-plan-catalog') === '1' ? {
    ...catalog({site:v.site,plans:v.plans,reserves:[],tasks:[],visits:[],lots:[],companies:[],documents:[]},lang),
    enabled:s.enabled === true && modelConfigured(),
    canCreate:a.role === 'super_admin' || a.permissions_override?.canCreate !== false,
    canExport:a.role === 'super_admin' || (a.permissions_override?.canExport ?? a.role !== 'chef_equipe'),
  } : undefined;
  if (comparison && prepared) {
    // Full pixels and feature contours are needed for zooming into a
    // difference. OCR passages, training and construction layers are not.
    const {images,pageCount,analysis:{width,height,features,partial}}=prepared.part;
    prepared.part={images,pageCount,pages:[],analysis:{width,height,features,partial,lines:[]}};
  }
  const timing = accessTiming+
    (layers?', layers;dur='+layerMs+';desc='+(fromKV?(prepared?'kv':'original'):'unconverted'):'')+
    (withHeights?', heights;dur='+heightsMs+';desc='+(volumeElevation?'bundled':'fallback'):'')+
    ((extras||sheet)?', checks;dur='+checksMs+';desc='+(volumeChecks?'bundled':'fallback'):'')+
    (extras?', shapes;dur='+shapesMs+';desc='+(volumeShapes?'bundled':'fallback'):'');
  if (prepared || Date.now()-started > 1000) console.info('plan-open-ms',comparison?'compare':prepared?'prepared':'original',timing);
  return {data:{assetId,url,renderVersion,...previewPins(v.pins,planId),catalog:picker,reviews,prepared,
    ...(volumeElevation?{volumeElevation}:{}),...(sheet?{sheet}:{}),...(volumeChecks?{volumeChecks}:{}),
    ...(volumeShapes?{volumeShapes}:{})},timing};
}
