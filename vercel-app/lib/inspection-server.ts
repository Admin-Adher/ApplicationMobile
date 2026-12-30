import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthenticatedRequest } from './server-auth';
import { createUserScopedClient } from './server-auth';
import { resolveAuthorizedMediaRefs } from './private-media-server';
import { analyzeInspection, isInspectionAIConfigured, InspectionAIError, inspectionMaxNeurons } from './inspection-ai';
import { storeInspectionFrame } from './inspection-media';
import { InspectionError, requireInspection as check, validId, readStart, readItems, verifyUpload, sameCapture } from './inspection-validation';
import type { InspectionStart, InspectionContext, InspectionSummary, InspectionDetail, InspectionItem, CreatedInspectionReserve, InspectionAIBudget } from './inspection-types';

const bucket = 'inspection-videos';
const uploadSeconds = 2 * 60 * 60; // Fixed by Supabase Storage for signed uploads.
const signingMargin = 5; // Allow for subsecond rounding and the remote signing call.
type AnyRow = Record<string, any>;
type Row = {
  id:string; organization_id:string; owner_id:string; chantier_id:string; plan_id:string; revision:string; source_ref:string;
  start_data:InspectionStart; status:InspectionSummary['status']; version:number; items:InspectionItem[];
  error:string; frames:Record<string,string>; attempts:number; created_reserves:CreatedInspectionReserve[];
  created_at:string; updated_at:string; expires_at:string;
};
type Session = { auth:AuthenticatedRequest; user:SupabaseClient; admin:SupabaseClient; userId:string; org:string };
type Scope = Session & { plan:AnyRow; ai:boolean; manualIds:string[] };
type Schedule = (task:()=>Promise<void>)=>void;
type Notify = (ids:string[])=>Promise<void>;
function unavailable(): never {
  throw new InspectionError(503, 'UNAVAILABLE', 'Inspection temporairement indisponible.');
}
function conflict(): never {
  throw new InspectionError(409, 'CONFLICT', 'Inspection modifiée. Rouvrez-la avant de continuer.');
}
function remainingSeconds(row:Row) {
  const seconds=Math.floor((Date.parse(row.expires_at)-Date.now())/1000);
  check(Number.isFinite(seconds) && seconds>0,'FORBIDDEN',403,'Cette vidéo a expiré.');
  return seconds;
}
function authorized(ok: unknown): asserts ok {
  check(ok, 'FORBIDDEN', 403, 'Accès à cette inspection indisponible.');
}
function active(s:Session) {
  return s.admin.from('video_inspections').select('*').eq('organization_id',s.org)
    .eq('owner_id',s.userId).gt('expires_at',new Date().toISOString()).is('video_deleted_at',null);
}
function revision(plan:AnyRow) { return String(String(plan.revision_code || '').trim() || plan.revision_number || ''); }
function unchanged(s: Scope, row: Row) {
  authorized(row.owner_id === s.userId && row.organization_id === s.org && row.chantier_id === s.plan.chantier_id && row.plan_id === s.plan.id);
  check(row.source_ref === s.plan.uri && row.revision === revision(s.plan), 'REVISION', 409, 'La révision du plan a changé.');
}
function checkList(signal?:AbortSignal) {
  if(signal?.aborted) unavailable();
}

async function scope(s:Session, planId:string, signal?:AbortSignal): Promise<Scope|null> {
  checkList(signal);
  // Both reads use the caller's RLS. A failed read is not a revocation.
  const [permission, lookup] = await Promise.all([
    s.user.rpc('can_create_video_inspection',{p_plan_id:planId}),
    s.user.from('site_plans')
      .select('id,organization_id,chantier_id,building,building_id,level,level_id,name,revision_code,revision_number,uri,file_type')
      .eq('id',planId).eq('organization_id',s.org).is('deleted_at',null).maybeSingle(),
  ]);
  checkList(signal);
  if (permission.error || lookup.error) unavailable();
  const plan=lookup.data;
  if (permission.data !== true || !plan) return null;
  const { data: config, error } = await s.admin.from('inspection_projects').select('enabled,ai_enabled,manual_company_ids')
    .eq('organization_id',s.org).eq('chantier_id',plan.chantier_id).maybeSingle();
  if (error) unavailable();
  if (!config?.enabled) return null;
  return { ...s,plan,ai:config.ai_enabled === true && isInspectionAIConfigured(),
    manualIds:Array.isArray(config.manual_company_ids) ? config.manual_company_ids : [] };
}
// Historical refusals (including the old three-launch quota) are not a
// measurement. Only a current balance can disable a new manual request.
type SummaryRow=Pick<Row,'id'|'plan_id'|'status'|'revision'|'created_at'|'updated_at'|'start_data'|'items'|'error'>;
function currentError(row:SummaryRow,budget?:InspectionAIBudget) {
  if(row.error==='ai_quota' || (row.error==='ai_budget' && !budget?.blocked)) return 'ai_deferred';
  return row.error;
}
function info(row:SummaryRow,budget?:InspectionAIBudget):InspectionSummary {
  return {id:row.id,planId:row.plan_id,status:row.status,revision:row.revision,createdAt:row.created_at,
    duration:row.start_data.duration,language:row.start_data.language,count:row.items.length,
    ...(budget?.remaining===0 && ['ready','review','failed'].includes(row.status) ? {aiQuota:true} : {})};
}
async function load(s:Session,id:string):Promise<Row|null> {
  const {data,error} = await active(s).eq('id',id).maybeSingle();
  if (error) unavailable();
  return data as Row|null;
}
async function update(s:Scope,row:Row,patch:Partial<Row>,increment = true) {
  const {data,error} = await s.admin.from('video_inspections').update({...patch,
    updated_at:new Date().toISOString(),version:row.version + (increment ? 1 : 0)})
    .eq('id',row.id).eq('organization_id',s.org).eq('owner_id',s.userId).eq('plan_id',s.plan.id)
    .eq('version',row.version).eq('updated_at',row.updated_at).eq('status',row.status)
    .gt('expires_at',new Date().toISOString()).is('video_deleted_at',null).select('*').maybeSingle();
  if (error) unavailable();
  if (!data) conflict();
  return data as Row;
}
function storageKey(row:Row) { return [row.organization_id,row.owner_id,row.id,'video'].join('/'); }

// Read only the active level. The project may contain hundreds of other levels.
function editorZones(raw: unknown, plan: AnyRow): string[] {
  let tree = raw;
  if (typeof raw === 'string') {
    try { tree = JSON.parse(raw); } catch { return []; }
  }
  function resolve(nodes: unknown, id: unknown, label: unknown) {
    if (!Array.isArray(nodes)) return;
    const matches = nodes.filter(n => n && (id ? n.id === id : label && n.name === label));
    if (matches.length === 1) return matches[0];
  }
  const building = resolve(tree, plan.building_id, plan.building);
  const level = resolve(building?.levels, plan.level_id, plan.level);
  if (!Array.isArray(level?.zones)) return [];
  const names = new Set<string>();
  for (const zone of level.zones) {
    const name = typeof zone === 'string' ? zone : zone?.name;
    if (typeof name === 'string' && name.trim() && name.trim().length <= 120) names.add(name.trim());
  }
  return [...names];
}
async function context(s:Scope, forReview = false): Promise<InspectionContext> {
  const {user,plan,org,admin}=s;
  const project = user.from('chantiers');
  const site = forReview ? project.select('company_ids,name,buildings') : project.select('company_ids');
  const [ch,co,lt,rr,res,progress] = await Promise.all([
    site.eq('id',plan.chantier_id).eq('organization_id',org).is('deleted_at',null).maybeSingle(),
    user.from('companies').select('id,name').eq('organization_id',org).order('name'),
    user.from('lots').select('id,name,company_id').eq('organization_id',org).eq('chantier_id',plan.chantier_id).order('name'),
    admin.from('inspection_responsibilities').select('lot_id,company_id,building,level,zone,responsible')
      .eq('organization_id',org).eq('chantier_id',plan.chantier_id),
    user.from('reserves').select('id,title,plan_x,plan_y,lot_id,plan_number,zone')
      .eq('organization_id',org).eq('chantier_id',plan.chantier_id).eq('plan_id',plan.id).is('deleted_at',null)
      .is('archived_at',null).neq('status','closed').order('created_at',{ascending:false}).limit(1000),
    user.from('site_plan_progress').select('document').eq('organization_id',org).eq('plan_id',plan.id)
      .eq('source_ref',plan.uri).maybeSingle(),
  ]);
  if (!ch.data || co.error || lt.error || rr.error || res.error) unavailable();
  const ids = ch.data.company_ids;
  // Extra companies are visible only for a manual choice. Never use them for a suggestion.
  const companySet = new Set((co.data || []).filter(r=>!Array.isArray(ids) || !ids.length || ids.includes(r.id)).map(r=>r.id));
  const companies = (co.data || []).filter(r=>companySet.has(r.id) || s.manualIds.includes(r.id));
  const names = new Map<string, number>();
  if (forReview) for (const row of co.data || []) names.set(row.name, (names.get(row.name) ?? 0) + 1);
  const lots = (lt.data || []).map(r=>({id:r.id,name:r.name,companyId:companySet.has(r.company_id)?r.company_id:undefined}));
  const lotSet = new Set(lots.map(r=>r.id));
  const elements = progress.data?.document?.elements;
  return {
    plan:{id:plan.id, name:plan.name, building:plan.building || '',level:plan.level || '',revision:revision(plan),fileType:plan.file_type},
    companies,lots,
    ...(forReview ? {
      siteName: 'name' in ch.data ? String(ch.data.name ?? '') : '',
      zoneNames: editorZones('buildings' in ch.data ? ch.data.buildings : null, plan),
      manualCompanyIds: companies.filter(c=>!companySet.has(c.id)).map(c=>c.id),
      ambiguousCompanyIds: companies.filter(c=>(names.get(c.name) ?? 0)>1).map(c=>c.id),
    } : {}),
    rules:(rr.data||[]).filter(r=>lotSet.has(r.lot_id)&&companySet.has(r.company_id)).map(r=>({
      lotId:r.lot_id,companyId:r.company_id,building:r.building,level:r.level,zone:r.zone,responsible:r.responsible,
    })),
    existing:(res.data||[]).filter(r=>r.plan_x!=null && r.plan_y!=null).map(r=>({
      id:r.id,title:r.title,zone:typeof r.zone==='string'?r.zone.slice(0,120):undefined,x:Number(r.plan_x),y:Number(r.plan_y),number:r.plan_number,lotId:r.lot_id || undefined,
    })),
    mep:(Array.isArray(elements) ? elements : []).filter((el:AnyRow)=>el?.mep && el.id).slice(0,1000)
      .map((el:AnyRow)=>({ id:String(el.id),label:String(el.label||el.name||el.mep?.tag||'').slice(0,120),
        status:String(el.status||el.mep?.status||'').slice(0,50) })),
  };
}
async function captureQuota(s:Scope) {
  const {data,error}=await s.admin.rpc('claim_inspection_quota',{p_organization_id:s.org,p_action:'start',p_limit:20});
  if (error) unavailable();
  return data === true;
}
async function start(s:Scope, capture:InspectionStart, resume?: Schedule) {
  check(capture.revision===revision(s.plan),'REVISION',409,'Vérifiez l’indice du plan.');
  let row=await load(s,capture.id);
  if (!row) {
    check(await captureQuota(s),'QUOTA',429,'Limite de captures atteinte. Réessayez plus tard.');
    const {error}=await s.admin.from('video_inspections').insert({id:capture.id,plan_id:capture.planId,
      organization_id:s.org,owner_id:s.userId,chantier_id:s.plan.chantier_id,revision:capture.revision,start_data:capture});
    if (error && error.code!=='23505') unavailable();
    row=await load(s,capture.id);
  }
  if (!row || !sameCapture(row.start_data,capture)) conflict();
  unchanged(s,row);
  const result={id:row.id,status:row.status};
  if(row.status!=='uploading') return resume ? {...result,confirmed:true} : result;
  const store=s.admin.storage.from(bucket);
  const path=storageKey(row);
  const uploaded=await store.info(path);
  if (uploaded.data) {
    verifyUpload(uploaded.data,capture);
    if (!resume) return result;
    const next=await processClip(s,row,resume,false,true);
    return {id:row.id,status:next.status,confirmed:true};
  }
  // A transient storage outage must not schedule another PUT for an existing file.
  if (uploaded.error) {
    const failure=uploaded.error as {status?:unknown;statusCode?:unknown;code?:unknown};
    const status=Number(failure.statusCode ?? failure.status);
    if (status!==404 && status!==400 && !['NoSuchKey','not_found'].includes(String(failure.code))) unavailable();
  }
  // An existing object can still be acknowledged, even when there is too
  // little time left to issue a fresh two-hour upload ticket.
  check(remainingSeconds(row)>uploadSeconds+signingMargin,'UPLOAD',409,'Le délai d’envoi de cette vidéo est dépassé.');
  const {data,error}=await store.createSignedUploadUrl(path,{upsert:false});
  if(error || !data?.signedUrl) unavailable();
  check(remainingSeconds(row)>uploadSeconds,'UPLOAD',409,'Le délai d’envoi de cette vidéo est dépassé.');
  return {...result,uploadUrl:data.signedUrl};
}
// The stored provenance is authoritative. Never infer the origin of old
// observations from consent, or let a client relabel an existing suggestion.
const observationFields = ['title','description','action','at','x','y','zone','trade','priority','lotId'] as const;
function withOrigin(row:Row, items:InspectionItem[], input?:unknown[]):InspectionItem[] {
  const prior=new Map(row.items.map(item=>[item.id,item]));
  return items.map((item,i)=>{
    const original=prior.get(item.id);
    if(!original) return {...item,source:'manual'};
    if(original.source!=='ai') return {...item,source:original.source ?? 'legacy'};
    // The device can explicitly decline or reopen an AI draft. It cannot
    // manufacture evidence, erase a previous edit or promote itself to AI.
    const raw=input?.[i] as {decision?:unknown}|undefined;
    const wasEdited=original.wasEdited===true || original.decision==='edited' ||
      observationFields.some(key=>original[key]!==item[key]);
    const rejected=!item.selected && (raw?.decision==='rejected' ||
      (raw?.decision===undefined && original.decision==='rejected'));
    return {...item,source:'ai',wasEdited,...(original.evidence ? {evidence:original.evidence}:{}),
      confirmed:!rejected && item.confirmed,
      decision:rejected?'rejected':wasEdited?'edited':item.selected?'accepted':'pending'};
  });
}
function appendSuggestions(row:Row, suggestions:InspectionItem[]) {
  const items=row.items.slice();
  const title=(value:string)=>value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase().replace(/\s+/g,' ');
  for(const candidate of suggestions) {
    if(items.length>=20) break;
    // Keep distinct observations at the same marker. Broader similarities
    // are shown for comparison in the editor and never auto-merged.
    if(items.some(saved=>saved.id===candidate.id ||
      (Math.abs(saved.at-candidate.at)<=0.5 && Math.hypot(saved.x-candidate.x,saved.y-candidate.y)<0.1 &&
       (!saved.lotId || !candidate.lotId || saved.lotId===candidate.lotId) &&
       (!saved.zone || !candidate.zone || title(saved.zone)===title(candidate.zone)) &&
       title(saved.title)===title(candidate.title) && !!title(candidate.title)))) continue;
    items.push({...candidate,source:'ai',selected:false,confirmed:false});
  }
  return items;
}
// A single ledger covers every project using this Workers AI account. Only
// the server can supply a reservation ID or settle a receipt.
async function aiBudget(s:Scope, duration:number, reservation?:string) {
  if(!s.ai) return undefined;
  try {
    const neurons=inspectionMaxNeurons(duration);
    const {data,error}=await s.admin.rpc('inspection_ai_budget',{
      p_operation:reservation?'reserve':'read',p_neurons:neurons,
      ...(reservation ? {p_reservation:reservation} : {}),
    });
    if(error || !data || typeof data.ok!=='boolean' || typeof data.blocked!=='boolean' ||
       (data.limit!==10_000 && data.limit!==8_000) || !Number.isFinite(data.used) || data.used<0 ||
       !Number.isFinite(data.remaining) || data.remaining<0 || data.remaining>data.limit) return undefined;
    const budget:InspectionAIBudget={
      used:data.used,limit:data.limit,remaining:data.remaining,blocked:data.blocked || data.remaining<neurons,
      measuredAt:typeof data.measuredAt==='string'?data.measuredAt:undefined,estimated:data.estimated!==false,
    };
    // A successful last reservation can leave a zero post-debit balance.
    return {ok:data.ok as boolean,budget};
  } catch {
    // A ledger outage blocks spending, not manual review or draft saves.
    return undefined;
  }
}
async function dailyAllowance(s:Scope,duration:number) {
  const result=await aiBudget(s,duration);
  return result?.ok ? result.budget : undefined;
}
async function runAnalysis(s:Scope, claimed:Row, explicit:boolean, reservation:string) {
  let items:InspectionItem[]|undefined;
  let failure='';
  let neurons:number|undefined;
  try {
    const current=await scope(s,claimed.plan_id);
    const fresh=await load(s,claimed.id);
    if(!current?.ai || !fresh || fresh.status!=='analyzing' || !(explicit || fresh.start_data.allowAI) || fresh.version!==claimed.version) throw Error();
    unchanged(current,fresh);
    const [ctx,clip]=await Promise.all([context(current),s.admin.storage.from(bucket).download(storageKey(claimed))]);
    if(!clip.data || clip.data.size!==claimed.start_data.size) throw Error();
    const video=new Uint8Array(await clip.data.arrayBuffer());
    // A slow download can cross expiry or a revocation. Check the original
    // plan revision, lease and owner again before sending bytes to the model.
    const [permitted,lease]=await Promise.all([scope(s,claimed.plan_id),load(s,claimed.id)]);
    if(!permitted?.ai || !lease || lease.status!=='analyzing' || lease.version!==claimed.version ||
       lease.updated_at!==claimed.updated_at || !(explicit || lease.start_data.allowAI)) throw Error();
    unchanged(permitted,lease);
    remainingSeconds(lease);
    // A one-time consent does not change the original upload receipt.
    const start={...claimed.start_data,allowAI:explicit || fresh.start_data.allowAI};
    const suggestions=await analyzeInspection({start,video,context:ctx},value=>{neurons=value;});
    // readItems strips all client metadata. Restore only server-normalized evidence.
    const normalized=readItems(suggestions,start.duration,false);
    items=appendSuggestions(fresh,normalized.map((item,i)=>suggestions[i].evidence
      ? {...item,evidence:suggestions[i].evidence,decision:'pending'} : item));
  } catch(e) { failure=e instanceof InspectionAIError ? e.code : 'ai_failed'; }
  // An absent receipt, ambiguous failure or failed settlement leaves the
  // entire hold intact. Never resend a generation to obtain a receipt.
  if(neurons!==undefined && Number.isFinite(neurons) && neurons>0) {
    try {
      await s.admin.rpc('inspection_ai_budget',{p_operation:'settle',p_reservation:reservation,p_neurons:neurons});
    } catch { /* The ledger still holds the pre-authorized amount. */ }
  }
  // An expired lease cannot overwrite an analyst's more recent edit.
  await update(s,claimed,items ? {status:'review',error:'',items} : {status:'failed',error:failure}).catch(()=>undefined);
}
async function processClip(s:Scope, row:Row, schedule:Schedule, explicit:boolean, verified=false) {
  if (explicit && !['failed','ready','review'].includes(row.status)) conflict();
  // A receipt for an already recovered recording never schedules analysis.
  if (!explicit && row.status!=='uploading') return row;
  if(!verified && (row.status==='uploading' || explicit)) {
    const checkFile=await s.admin.storage.from(bucket).info(storageKey(row));
    check(checkFile.data,'UPLOAD',409,'Vidéo pas encore reçue.');
    verifyUpload(checkFile.data,row.start_data);
  }
  if (!explicit && (!row.start_data.allowAI || !s.ai)) return update(s,row,{status:'review'});
  check(s.ai && row.attempts<3,'UNAVAILABLE',409,'Analyse indisponible pour cette vidéo.');
  check(row.items.length<20,'LIMIT',409,'Limite de 20 constats atteinte.');
  // Acquire the versioned lease before reserving neurons. Simultaneous
  // requests for one draft cannot both reserve or start inference.
  const claimed=await update(s,row,{status:'analyzing',error:'',attempts:row.attempts+1});
  const reservation=randomUUID();
  const hold=await aiBudget(s,row.start_data.duration,reservation);
  if(!hold?.ok) return update(s,claimed,{status:'failed',
    error:hold?.budget.blocked?'ai_budget':'ai_unavailable',attempts:row.attempts});
  schedule(()=>runAnalysis(s,claimed,explicit,reservation));
  return claimed;
}

async function signedVideo(s:Scope,row:Row) {
  const ttl=Math.min(1800,remainingSeconds(row)-signingMargin);
  authorized(ttl>0);
  const video=await s.admin.storage.from(bucket).createSignedUrl(storageKey(row),ttl);
  if(video.error || !video.data?.signedUrl) unavailable();
  // The issuer's interval starts during the request, not when ttl was
  // calculated. Never return the link if signing took the remaining margin.
  authorized(remainingSeconds(row)>ttl);
  return video.data.signedUrl;
}
async function detail(s:Scope,row:Row):Promise<InspectionDetail> {
  const [ctx,video,plans,budget]=await Promise.all([
    context(s,true),signedVideo(s,row),
    resolveAuthorizedMediaRefs(s.auth,[s.plan.uri],900),row.status==='committed'?undefined:dailyAllowance(s,row.start_data.duration),
  ]);
  remainingSeconds(row);
  return {...info(row,budget),version:row.version,zones:row.start_data.zones,context:ctx,
    items:row.items,videoUrl:video,planUrl:plans[0]?.url || '',error:currentError(row,budget),
    created:row.created_reserves,aiAvailable:s.ai && row.attempts<3 && budget?.blocked===false,
    aiBudget:budget,aiAttemptsRemaining:Math.max(0,3-row.attempts)};
}

export async function inspectVideo(auth:AuthenticatedRequest, body:AnyRow, schedule:Schedule, notify:Notify, signal?:AbortSignal) {
  const {organizationId:org,userId,membershipStatus}=auth.authority;
  const user=createUserScopedClient(auth.token);
  authorized(user && org && userId && membershipStatus==='active');
  if(body.owner!==undefined) authorized(body.owner===userId+'/'+org);
  const session:Session={auth,user,org,userId,admin:auth.supabase};
  const action=body.action;
  if (action==='list' || action==='start') {
    check(typeof body.planId==='string' && body.planId.length>0 && body.planId.length<=255);
    const s=await scope(session,body.planId,action==='list'?signal:undefined);
    if(!s && action==='list') return {enabled:false,inspections:[],aiAvailable:false};
    authorized(s);
    if(action==='start') return start(s,readStart(body), body.resumeIfReceived===true ? schedule : undefined);
    checkList(signal);
    const {data,error}=await s.admin.from('video_inspections')
      .select('id,plan_id,status,revision,created_at,updated_at,start_data,items,error')
      .eq('organization_id',s.org).eq('owner_id',s.userId)
      .gt('expires_at',new Date().toISOString()).is('video_deleted_at',null)
      .eq('plan_id',s.plan.id).eq('chantier_id',s.plan.chantier_id)
      .eq('revision',revision(s.plan)).eq('source_ref',s.plan.uri).order('created_at',{ascending:false}).limit(100);
    if(error) unavailable();
    checkList(signal);
    // A single ledger read covers the entire catalog.
    const budget=await dailyAllowance(s,1);
    return {enabled:true,inspections:((data||[]) as SummaryRow[]).map(row=>info(row,budget)),
      aiAvailable:s.ai && budget?.blocked===false};
  }
  check(['complete','analyze','get','frame','save','commit','discard'].includes(action));
  const id=validId(body.id);
  let row=await load(session,id);
  authorized(row);
  const s=await scope(session,row.plan_id);
  authorized(s);
  unchanged(s,row);
  if(action==='complete'||action==='analyze') {
    if(action==='analyze') {
      check(body.allowAI===true,'CONSENT');
      // Older viewers only sent unversioned requests for pristine ready/failed clips.
      if(body.version!==row.version && (body.version!==undefined || row.status==='review' || row.items.length)) conflict();
    }
    const next=await processClip(s,row,schedule,action==='analyze');
    return {id,status:next.status};
  }
  if(action==='get') {
    if(row.status==='analyzing' && Date.parse(row.updated_at)<Date.now()-180_000) {
      row=await update(s,row,{status:'failed',error:'ai_timeout'});
    }
    check(row.status!=='uploading','UPLOAD',409,'Terminez l’envoi de cette vidéo.');
    if (row.status==='analyzing') return {...info(row),version:row.version};
    return detail(s,row);
  }
  if(action==='discard') {
    check(!['committed','analyzing'].includes(row.status),'LOCKED',409,'Cette inspection est verrouillée.');
    await update(s,row,{expires_at:new Date().toISOString(),status:'uploading'});
    // Keep an expired tombstone for a second pass after the upload ticket expires.
    await s.admin.storage.from(bucket).remove([storageKey(row)]).catch(()=>undefined);
    return {ok:true};
  }
  if(action==='commit' && row.status==='committed') return {created:row.created_reserves,replayed:true};
  if(body.version!==row.version) conflict();
  if(action==='save' && ['ready','review','failed'].includes(row.status)) {
    // Older viewers sent an empty save to enter manual mode. Never let
    // that transition clear an existing draft, even after a failed analysis.
    if(row.items.length && Array.isArray(body.items) && !body.items.length && body.clearDraft!==true) conflict();
    if(row.status==='ready' && body.items?.length && body.editDraft!==true) conflict();
    const items=withOrigin(row,readItems(body.items,row.start_data.duration,false),body.items);
    const next=await update(s,row,{items,status:'review',error:''});
    return {version:next.version};
  }
  if(!['review','failed'].includes(row.status)) conflict();
  if(action==='frame') {
    const itemId=validId(body.itemId);
    check(typeof body.jpeg==='string' && body.jpeg.length<=2_100_000);
    check(Object.keys(row.frames).length<60 || row.frames[itemId]);
    const photoRef=await storeInspectionFrame(auth,id,itemId,body.jpeg);
    await update(s,row,{frames:{...row.frames,[itemId]:photoRef}},false);
    return {photoRef};
  }
  if(row.status!=='review') conflict();
  const items=withOrigin(row,readItems(body.items,row.start_data.duration,true,row.frames));
  const {data,error}=await s.user.rpc('commit_video_inspection',{p_id:id,p_version:row.version,p_items:items});
  if (error || !Array.isArray(data?.created)) {
    if(error?.code==='42501') throw new InspectionError(403,'ASSIGNMENT','Vérifiez les droits et les entreprises du chantier.');
    conflict();
  }
  if(data.replayed===false && data.created.length) {
    const ids=data.created.map((r:CreatedInspectionReserve)=>r.id);
    schedule(()=>notify(ids));
  }
  return data;
}
