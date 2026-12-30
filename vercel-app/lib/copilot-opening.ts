import { isDeepStrictEqual } from 'node:util';
import { planReaderSite, readPlanProjection } from './plan-reader-v3';
import { planStorageV2Enabled, readPreparedV2 } from './plan-storage-v2';
import { planMediaType } from '../../lib/copilot/plan-wire';
import type { Input } from '../../lib/copilot/contracts';
import type { PlanMemory } from '../../lib/copilot/plan-intelligence';
import type { Row } from './copilot-data';
import { takeSurveyPlan, type Survey } from './copilot-batch';
import { catalog } from './copilot-evidence';
import { check } from './copilot-input';
import { groupExamples } from './copilot-memory';
import { modelConfigured } from './copilot-model';
import { readPrepared } from './prepared-response';
import { previewPins } from './copilot-plan';
import { signAuthorizedObject } from './private-media-server';
import {euEnabled,readVerifiedReplica,readEuManifest} from './eu-replica';
import {splitIdentity,validSessionSnapshot} from './split-session';
import {sheetDigest} from './cloudflare-sheet';
import {beginVolumeChecks} from './volume-profile-store';
import { checkRateLimit } from './rateLimit';
import { checkPrivateMediaClient, createUserScopedClient, verifiedBearer } from './server-auth';

// Compare only the authority fields replicated for this reader. Every
// other field, including the full client policy, must match exactly.
function comparableService(service:Row) {
  const {user_id,organization_id,role,permissions_override,membership_status}=service.authority;
  return {...service,authority:{user_id,organization_id,role,permissions_override,membership_status}};
}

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
export async function openPlanBundle(request: Request, input: Input, page: number, survey?: Survey) {
  check(!request.signal.aborted,'NETWORK');
  const member = survey === undefined ? undefined : takeSurveyPlan(survey,request,input,page);
  return resolvePlanBundle(request,input,page,false,member);
}
type Bundle = {data:Row;timing:string;transportV2:boolean;surveyIdentity?:string};
async function resolvePlanBundle(request:Request,input:Input,page:number,recovering:boolean,
    member?:ReturnType<typeof takeSurveyPlan>): Promise<Bundle|undefined> {
  const started = Date.now();
  check(!request.signal.aborted,'NETWORK');
  const {projectId,planId,lang} = input;
  check(input.task === 'plan' && planId && !input.assetId && !input.ductScanRef &&
    Number.isSafeInteger(page) && page >= 1 && page <= 9999);
  check(!request.signal.aborted,'NETWORK');
  const keys = {p_site:projectId,p_plan:planId};
  const preparedRequested=page===1 && request.headers.get('x-buildtrack-prepared')==='1';
  const comparison=preparedRequested && request.headers.get('x-buildtrack-compare')==='1' &&
    request.headers.get('x-buildtrack-plan-catalog')!=='1';
  const transportV2=preparedRequested && !recovering && request.headers.get('accept')===planMediaType && planStorageV2Enabled();
  const mode=process.env.PLAN_READER_V3_MODE;
  const site=planReaderSite();
  // An incomplete journal rollout must never turn a protected opening into
  // a direct SQL read, even when the generic reader mode is unset or shadow.
  if(process.env.PLAN_JOURNAL_READ_MODE!==undefined||process.env.PLAN_JOURNAL_READ_MINIMUM!==undefined||
      process.env.PLAN_JOURNAL_READ_PG!==undefined){
    let pinned;
    try{pinned=JSON.parse(process.env.PLAN_JOURNAL_READ_MINIMUM??'');}catch{pinned=null;}
    check(site&&pinned?.site===site&&pinned.org===process.env.PLAN_READER_V3_ORG&&
      mode==='active'&&process.env.PLAN_JOURNAL_READ_MODE==='primary-v1','UNAVAILABLE');
  }
  // An absent pilot scope must never silently re-enable SQL in active mode.
  if (mode==='active') check(site,'UNAVAILABLE');
  const delegated=mode==='active' && projectId===site;
  const org=process.env.PLAN_READER_V3_ORG;
  const eu=euEnabled(request.headers.get('x-buildtrack-client'));
  const split=eu && transportV2 && !delegated && !comparison && !member && !recovering &&
    process.env.VERCEL_ENV==='preview' && process.env.VERCEL_GIT_COMMIT_REF==='perf/mobile-drawing-refresh-pressure' &&
    request.headers.get('x-buildtrack-client')==='web' && request.headers.get('x-buildtrack-split')==='1';
  const binding=request.headers.get('x-buildtrack-binding');
  const bound=split && (binding==='r2-v2'||binding==='r2-v3') &&
    !request.headers.has('x-buildtrack-plan-catalog') && !request.headers.has('x-buildtrack-compare');
  const liveSession=bound && binding==='r2-v3';
  let session;
  try {
    session = member ?? (liveSession ? await splitIdentity(request) :
      await verifiedBearer(request,undefined,{reportUnavailable:true,cancelAuthOnDisconnect:true}));
  } finally {
    // Auth can reject or resolve with an SDK error when fetch is aborted.
    check(!request.signal.aborted,'NETWORK');
  }
  check(session,'SESSION');
  const {client,token,authUser:{id:owner}} = session;
  const lease='lease' in session ? session.lease : undefined;
  if(liveSession)check(lease,'SESSION');
  const authenticated = Date.now();
  if (!recovering && !member) check(checkRateLimit('copilot:'+owner,45,60000).allowed,'RATE');
  if(split){
    check(!('is_anonymous' in session.authUser && session.authUser.is_anonymous),'FORBIDDEN');
    check(checkRateLimit('storage-resolve:'+owner,180,60000).allowed,'RATE');
  }
  let v:Row, s:Row;
  let visibilityMs=0, resolverMs=0;
  if (delegated) {
    check(transportV2 && !recovering && org,'UNAVAILABLE');
    const projection=await readPlanProjection(owner,projectId,planId,comparison,request.signal,token).catch(()=>null);
    check(!request.signal.aborted,'NETWORK');
    check(projection,'UNAVAILABLE');
    v=projection.visible; s=projection.service;
    check(v.org===org && s.authority?.organization_id===org,'FORBIDDEN');
  } else {
    const caller = createUserScopedClient(token);
    check(caller,'UNAVAILABLE');
    const shadow=mode==='shadow' && projectId===site && transportV2
      ? readPlanProjection(owner,projectId,planId,comparison,request.signal,token).catch(()=>null) : undefined;
    check(!request.signal.aborted,'NETWORK');
    const resolveName=comparison ? 'server_compare_prepared_plan' :
      preparedRequested ? 'server_open_prepared_plan' : 'server_plan_open';
    const readVisibility=async()=>{
      const start=Date.now();
      const visibility=caller.rpc(comparison?'plan_compare_visible':'plan_open_visible',keys);
      const result=await (visibility.abortSignal?.(request.signal) ?? visibility);
      visibilityMs=Date.now()-start;
      return result;
    };
    const readRegistry=async()=>{
      const start=Date.now();
      const params={...keys,p_actor:owner,p_page:page};
      const resolver=lease ? client.rpc('server_cloudflare_session_v3',{...keys,p_actor:owner,p_session:lease.sessionId})
        : bound ? client.rpc('server_cloudflare_binding_v2',{...keys,p_actor:owner})
        : split ? client.rpc('server_cloudflare_sheet_v1',{...keys,p_actor:owner})
        : transportV2
        ? client.rpc('server_plan_read_v2',{...params,p_compare:comparison})
        : client.rpc(resolveName,params);
      const result=await (resolver.abortSignal?.(request.signal) ?? resolver);
      resolverMs=Date.now()-start;
      return result;
    };
    // Let a fast registry check finish alone. A slow check gets a 400 ms
    // head start, but the deadline never substitutes for either decision.
    const queuedSplit=async()=>{
      const registry=readRegistry().then(service=>{
        check(!request.signal.aborted,'NETWORK');
        check(!service.error,'UNAVAILABLE');
        check(service.data?.registryVerified===true,'FORBIDDEN');
        return service;
      });
      let wake!:()=>void;
      const delay=new Promise<void>(resolve=>{wake=resolve;});
      const timer=setTimeout(wake,400);
      request.signal.addEventListener('abort',wake,{once:true});
      try {
        if(request.signal.aborted)wake();
        await Promise.race([registry,delay]);
      } finally {
        clearTimeout(timer);
        request.signal.removeEventListener('abort',wake);
      }
      check(!request.signal.aborted,'NETWORK');
      return Promise.all([readVisibility(),registry]);
    };
    // The smaller registry resolver and live caller RLS can overlap after Auth.
    // Neither response alone can release a file, an edge read or a signature.
    const [visible,service] = await (split && !bound ? queuedSplit() : Promise.all([readVisibility(),readRegistry()]));
    check(!request.signal.aborted,'NETWORK');
    const errors = [visible.error,service.error].filter(Boolean);
    if(bound&&errors.length)console.info('binding-v2','live-error');
    if(split) check(!errors.length,'UNAVAILABLE');
    if(lease)check(validSessionSnapshot(lease,service.data),'FORBIDDEN');
    if(bound){
      if(!service.data?.registryVerified||!visible.data)console.info('binding-v2','live-denied');
      check(service.data?.registryVerified===true,'FORBIDDEN');
    }
    if (transportV2 && !visible.error && service.error?.code==='PGRST202')
      return resolvePlanBundle(request,input,page,true,member);
    if (errors.length && errors.every(e => e?.code === 'PGRST202')) return;
    check(!errors.length,'UNAVAILABLE');
    v=visible.data; s=service.data;
    // Shadow is advisory. Never block a response or log plan contents,
    // tenant or user identifiers, even on a mismatch.
    if (shadow && org && v?.org===org && s?.authority?.organization_id===org) {
      void shadow.then(candidate=>{
        if (request.signal.aborted) return;
        const match=candidate && isDeepStrictEqual(candidate.visible,v) &&
          isDeepStrictEqual(comparableService(candidate.service),comparableService(s));
        console.info('plan-v3-shadow',!candidate?'miss':match?'match':'different');
      }).catch(()=>{});
    }
  }
  const loaded = Date.now();
  if(bound)console.info('binding-v2','snapshot',!!v,!!s, v?.plan?.uploaded_at===s?.uploaded_at, v?.plan?.revision_number===s?.revision_number);
  const a = s?.authority;
  check(v && s && v.actor === owner && a?.user_id === owner && a.organization_id &&
    a.organization_id === v.org && (!member || member.organizationId === v.org) && a.membership_status === 'active' &&
    ['admin','super_admin','conducteur','chef_equipe'].includes(a.role),'FORBIDDEN');
  const gate = checkPrivateMediaClient(request,s.control);
  check(gate.allowed,gate.status === 503 ? 'UNAVAILABLE' : 'FORBIDDEN');
  check(v.site?.id === projectId && s.project === projectId && s.plan === planId,'FORBIDDEN');
  check(Array.isArray(v.plans) && Array.isArray(v.pins) && Array.isArray(s.candidates),'UNAVAILABLE');
  if (v.plans.length > 500 || v.pins.length > 500) {
    check(!delegated && !bound,'UNAVAILABLE');
    return;
  }
  const plan = v.plan;
  check(plan?.id === planId && plan.uri && plan.uri === s.uri &&
    plan.revision_number === s.revision_number && plan.uploaded_at === s.uploaded_at &&
    v.plans.some((p:Row) => p.id === planId && p.revision_number === plan.revision_number) &&
    v.pins.every((r:Row) => r.plan_id === planId),'FORBIDDEN');
  if (!s.candidates.length) {
    check(!delegated && !bound,'UNAVAILABLE');
    return;
  }
  const [asset] = s.candidates;
  const ref = plan.uri as string;
  const path = ref.split('?')[0];
  const canonical = ref === 'btmedia://'+asset.asset_id;
  check(s.candidates.length === 1 && asset.asset_id && asset.object_key &&
    asset.organization_id === v.org && asset.resource_type === 'site_plans' && asset.resource_id === planId &&
    (asset.status === 'ready' || asset.status === 'legacy') &&
    (canonical || (!ref.startsWith('btmedia://') && (path === asset.legacy_url ||
      path.replace(/^\/?(photos|documents)\//i,'') === asset.object_key))),'FORBIDDEN');

  const separate=transportV2 && s.prepared?.version===2;
  const assetId = String(asset.asset_id);
  const reviews = firstReviews(s.review,v.plans,owner,input,assetId,page);
  if (delegated) {
    check(asset.provider==='r2','FORBIDDEN');
    check(separate && reviews,'UNAVAILABLE');
  }
  // Single fresh read for the web split view. The approved EU inventory,
  // the live source and the KV manifest must all identify the same bytes.
  const joint=split && separate &&
    asset.provider==='r2' && asset.bucket==='documents' && (bound
      ? s.prepared.assetId===assetId && !!s.prepared.proof && s.prepared.manifest===undefined
      : s.prepared.manifest?.store==='kv') &&
    typeof plan.uploaded_at==='string' && !!plan.uploaded_at && typeof s.prepared.etag==='string' &&
    /^[a-f0-9]{32}$/.test(s.prepared.etag);
  const revision={...plan,organization_id:v.org,chantier_id:projectId};
  if(bound){
    if(!joint)console.info('binding-v2','missing-proof');
    check(joint,'UNAVAILABLE');
  }
  const preparedPage=async()=>{
    if(!separate)return preparedRequested ? readPrepared(client,s.prepared,asset,projectId,planId,canonical) : undefined;
    let stored=s.prepared;
    if(bound){
      const manifest=await readEuManifest(stored.proof,request.signal);
      check(manifest && !request.signal.aborted,'UNAVAILABLE');
      stored={assetId,version:2,etag:stored.etag,manifest};
    }
    return readPreparedV2(delegated ? null : client,stored,asset,projectId,planId,canonical,comparison,request.signal);
  };
  const objects=Promise.all([
    joint ? readVerifiedReplica(asset,lease?120:180,revision,s.prepared.etag)
      : eu ? signAuthorizedObject(client,asset,180,{revision})
      : signAuthorizedObject(client,asset,180),
    preparedPage(),
  ]);
  // The joint route has already verified the live bearer, membership, role,
  // media policy and caller-visible site. The service RPC also requires
  // inspection_projects.enabled. Share only this request's verified scope.
  const checks=joint && reviews ? beginVolumeChecks(request,v.org,owner,projectId) : undefined;
  const [url,prepared]=await (checks?objects.finally(checks.stop):objects).catch(error=>{
    if(bound)console.info('binding-v2',request.signal.aborted?'cancelled':'object-denied');
    throw error;
  });
  check(url?.startsWith('https://'),'UNAVAILABLE');
  check(!request.signal.aborted,'NETWORK');
  if(lease)check(validSessionSnapshot(lease,s),'FORBIDDEN');
  if (delegated) check(prepared,'UNAVAILABLE');
  // During KV propagation, repeat the complete authorized v1 flow exactly
  // once. Neither a rejected session nor a failed policy may take this path.
  if(bound&&!prepared)console.info('binding-v2','layers-denied');
  if (joint) check(prepared,'UNAVAILABLE');
  if (separate && !prepared) return resolvePlanBundle(request,input,page,true,member);
  const renderVersion = canonical && typeof plan.uploaded_at === 'string' && plan.uploaded_at
    ? JSON.stringify([plan.uploaded_at,plan.revision_number]) : undefined;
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
  // A Cloudflare round trip includes transport and verification. It
  // cannot be reported as two SQL calls or as the pure D1 execution time.
  const loading = delegated ? ', cfprojection;dur='+(loaded-authenticated) :
    ', plan;dur='+(loaded-authenticated)+', visibility;dur='+visibilityMs+', resolver;dur='+resolverMs;
  const timing = 'auth;dur='+(authenticated-started)+loading+', sign;dur='+(Date.now()-loaded);
  if (prepared || Date.now()-started > 1000) console.info('plan-open-ms',comparison?'compare':prepared?'prepared':'original',timing);
  if(delegated) console.info('plan-v3-source','d1-parts');
  else if(transportV2) console.info('plan-v2-source',separate?'parts':prepared?'inline':'original');
  // Server-only identity for coverage reporting. Never include a storage
  // identifier in the client response or use it to bypass a plan lookup.
  const sheet=joint && prepared ? sheetDigest(owner,projectId,plan,assetId) : undefined;
  if(sheet) console.info('plan-cloudflare',lease?'eu-r2+kv binding=v3':bound?'eu-r2+kv binding=v2':'eu-r2+kv',timing,checks?.masks?'checks=joint':'checks=separate');
  const surveyIdentity=member&&prepared&&typeof s.prepared?.etag==='string'?
    s.prepared.etag.replaceAll('"',''):undefined;
  return {data:{assetId,url,...(sheet?{sheet}:{}),...(sheet&&checks?.masks?{volumeChecks:checks.masks}:{}),
    renderVersion,...previewPins(v.pins,planId),catalog:picker,reviews,prepared},timing,transportV2,
    ...(surveyIdentity?{surveyIdentity}:{})};
}
