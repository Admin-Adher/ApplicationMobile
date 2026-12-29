import { addPlanWrite, legacyPlanBatch, transitionPlanStatus, type PlanWriteKind, type WebQueuedOperation } from './web-outbox';
import { sheetCommand } from './web-plan-sheet';

type Session = { access_token: string; user: { id: string; is_anonymous?: boolean } };
type Access = {
  owner: string; org: string; canEdit: boolean;
  canMovePins?: boolean; canCreate?: boolean; canDelete?: boolean; canEditOwn?: boolean;
  role?: string;
  companyId?: string | null;
  assignedReserve?: (id: string) => Record<string,unknown> | null | undefined;
  // undefined while hydrating, null once a fresh list excludes this reserve.
  commentReserve?: (id: string) => Record<string,unknown> | null | undefined;
  getSession: () => Promise<Session | null>;
  current: () => boolean;
};
type Outcome = 'held' | 'refused' | 'unavailable' | 'published' | 'pending';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const record = (v: unknown): v is Record<string,unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

export function planStatusEnabled(org?: string | null) {
  const pilot = process.env.NEXT_PUBLIC_PLAN_WRITES_V3_ORG;
  return !!pilot && uuid.test(pilot) && org === pilot;
}

// Delegating reads without enabling commands makes the pilot read-only.
// Losing eligibility for a D1 command must never re-enable SQL mutations.
export function webPlanWriteScope(org?: string | null) {
  return !!org && org !== '*' && org.trim() === org &&
    (org === process.env.NEXT_PUBLIC_PLAN_SYNC_V3_ORG || org === process.env.NEXT_PUBLIC_PLAN_WRITES_V3_ORG);
}

const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 255 &&
  v.trim() === v && !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(v);
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const point = (v: unknown) => typeof v === 'number' && v >= 0 && v <= 100 && !String(v).includes('e');
const iso = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const fields = ['title','description','building','zone','level','priority','deadline','plan_x','plan_y','history'];
const createFields = [...fields,'kind','status','created_at','company','companies'];
const links = ['building_id','level_id','lot_id'];

function checkCreateLinks(row: Record<string,unknown>) {
  for (const key of links) if (Object.hasOwn(row,key) && (!id(row[key]) || row[key] === '*'))
    throw Error('Vérifiez les identifiants du bâtiment, du niveau et du lot.');
  if ((row.building_id && !id(row.building)) || (row.level_id && (!row.building_id || !id(row.level))))
    throw Error('Le niveau doit correspondre au bâtiment sélectionné.');
}

const locationKeys=['building_id','level_id','building','level'];
function validRelink(value:unknown,plan:unknown){
  if(!record(value)||!id(plan)||value.plan!==plan||plan==='*'||
      Object.keys(value).some(k=>!['plan','lot_id',...locationKeys].includes(k)))return false;
  const key=(x:unknown)=>id(x)&&x!=='*';
  const lot=Object.hasOwn(value,'lot_id');
  if(lot&&value.lot_id!==null&&!key(value.lot_id))return false;
  return locationKeys.some(k=>Object.hasOwn(value,k))?locationKeys.every(k=>key(value[k])):lot;
}

// Reconstruct the complete selected pair from the form even when its
// building or level happens to have the same display name as before.
export function planEditFields(patch:Record<string,unknown>,form:Record<string,unknown>){
  if(!links.some(k=>Object.hasOwn(patch,k)))return patch;
  const next={...patch},relink:Record<string,unknown>={plan:form.plan_id};
  if(locationKeys.some(k=>Object.hasOwn(patch,k)))for(const k of locationKeys){
    relink[k]=form[k];
    delete next[k];
  }
  if(Object.hasOwn(patch,'lot_id')){
    relink.lot_id=patch.lot_id;
    delete next.lot_id;
  }
  if(!validRelink(relink,form.plan_id))throw Error('Sélectionnez un bâtiment et un niveau du chantier ou vérifiez le lot.');
  return {...next,relink};
}

export function canWritePlanComment(role?: string, edit?: boolean, create?: boolean) {
  return ['admin','conducteur','chef_equipe'].includes(role ?? '') && edit === true && create === true;
}

const exact = (obj: Record<string,unknown>, keys: string[]) =>
  Object.keys(obj).length === keys.length && keys.every(k=>Object.hasOwn(obj,k));
const commentText = (x: unknown): x is string =>
  typeof x === 'string' && x.length > 0 && x.length <= 500 && !/[\0\ud800-\udfff]/u.test(x);

function validComment(value: unknown, operation: unknown): value is Record<string,unknown> {
  if (!record(value) || !id(value.id) || value.id.length > 128 || /[\s\x00-\x1f\x7f-\x9f]/.test(value.id)) return false;
  if (value.action === 'delete') return exact(value,['action','id']);
  if (!commentText(value.content) || value.content !== value.content.trim()) return false;
  if (value.action === 'add') return value.id === operation && exact(value,['action','id','content']);
  return value.action === 'edit' && exact(value,['action','id','content','previousContent']) &&
    commentText(value.previousContent);
}

function validLift(value: unknown, plan: unknown): value is Record<string,unknown> {
  if (!record(value) || !exact(value,['action','plan','fromStatus','reason']) ||
      !id(plan) || value.plan !== plan || !commentText(value.reason) || value.reason !== value.reason.trim()) return false;
  const {action,fromStatus,reason} = value;
  if (action === 'request') return (fromStatus === 'open' || fromStatus === 'in_progress' || fromStatus === 'waiting') &&
    ('Demande de levée — ' + reason).length <= 500;
  return action === 'reject' && fromStatus === 'verification' && ('Levée refusée — ' + reason).length <= 500;
}

export function assignedLiftMatches(row: unknown, payload: Record<string,unknown>) {
  return record(row) && row.assigned_lift_eligible === true && !row.plan_id && !row.archived_at && !row.deleted_at &&
    row.id === payload.reserveId && row.version === payload.baseVersion && row.status === payload.fromStatus &&
    row.chantier_id === payload.chantier_id && row.organization_id === payload.organization_id;
}

// Check the confirmed row, never a projected edit or an author display name.
// A lift carries a server-authored comment and requires the same live rights.
export function planCommentMatches(actor: string, row: unknown, payload: Record<string,unknown>) {
  const {patch,baseVersion,organization_id,chantier_id,plan,reserveId} = payload;
  if (!actor || !record(row) || row.id !== reserveId || row.organization_id !== organization_id ||
      row.chantier_id !== chantier_id || row.plan_id !== plan || row.deleted_at ||
      !positive(baseVersion) || row.version !== baseVersion || !record(patch)) return false;
  if (exact(patch,['lift'])) return validLift(patch.lift,plan) && !row.archived_at &&
    row.status === patch.lift.fromStatus && [row.comments ?? [],row.history ?? []].every(entries =>
      Array.isArray(entries) && !entries.some(entry => entry?.id === payload.id));
  if (!exact(patch,['comment']) || !validComment(patch.comment,payload.id)) return false;
  const change = patch.comment;
  const comments = row.comments ?? [];
  if (!Array.isArray(comments)) return false;
  const matches = comments.filter(c=>c?.id === change.id);
  if (change.action === 'add') return matches.length === 0;
  return matches.length === 1 && matches[0].authorId === actor &&
    (change.action === 'delete' || matches[0].content === change.previousContent);
}

// Scope and the plan are bound separately. The D1 service initializes
// empty comments and photos. Never omit a user-selected relation.
export function planCreateFields(row: Record<string,unknown>, photoCount: number) {
  if (photoCount) throw Error('Les photos ne sont pas prises en charge pour cette création sur plan.');
  const allowed = [...createFields,...links,'id','reserveId','plan','plan_id','organization_id','chantier_id'];
  if (Object.entries(row).some(([key,value]) => !allowed.includes(key) && value != null &&
      !(Array.isArray(value) && !value.length)))
    throw Error('La création sur plan ne peut pas conserver cette pièce jointe, visite ou autre donnée liée.');
  const result = Object.fromEntries([...createFields,...links.filter(key=>row[key]!=null)].map(name=>[name,row[name]]));
  checkCreateLinks(result);
  return result;
}

function command(kind: WebQueuedOperation['kind'], payload: Record<string,unknown>) {
  const {id:operation,reserveId:reserve,organization_id:org,chantier_id:site,plan,event,
    fields:data,patch,baseVersion,deletedAt} = payload;
  if (id(org) && webPlanWriteScope(org) &&
      (!planStatusEnabled(org) || process.env.NEXT_PUBLIC_PLAN_SYNC_V3_ORG !== org))
    throw Error('Les plans de cette organisation sont en lecture seule. La modification n’a pas été envoyée.');
  if (!id(org) || !planStatusEnabled(org) || process.env.NEXT_PUBLIC_PLAN_SYNC_V3_ORG !== org ||
      !id(site) || site === '*' || process.env.NEXT_PUBLIC_PLAN_WRITES_V3_SITE !== site)
    throw Error('Vérifiez le chantier pilote et synchronisez le plan avant de modifier cette réserve.');
  if (kind !== 'reserve_edit' && record(patch) && (Object.hasOwn(patch,'comment') || Object.hasOwn(patch,'lift')))
    throw Error('Envoyez le commentaire séparément des autres modifications.');
  if (kind === 'plan_progress' || kind === 'plan_annotation') return sheetCommand(kind,payload);
  if (kind === 'reserve_assigned_lift') {
    const {companyId,fromStatus,reason} = payload;
    if (process.env.NEXT_PUBLIC_PLAN_SUBCONTRACTOR_LIFTS !== 'assigned-text-v1' ||
        !exact(payload,['id','organization_id','chantier_id','companyId','reserveId','baseVersion','fromStatus','reason']) ||
        !id(reserve) || reserve === '*' || !id(operation) || !uuid.test(operation) || !id(companyId) || companyId === '*' ||
        !positive(baseVersion) || !Number.isSafeInteger(baseVersion + 2) ||
        (fromStatus !== 'open' && fromStatus !== 'in_progress' && fromStatus !== 'waiting'))
      throw Error('Vérifiez votre compte et synchronisez la réserve avant de demander la levée.');
    if (!commentText(reason) || reason !== reason.trim() || ('Demande de levée — ' + reason).length > 500)
      throw Error('Ajoutez un commentaire de 1 à 481 caractères pour demander la levée.');
    // The local company binds the queued item to its owner. The server
    // independently resolves the company and plan from live records.
    return {path:'assigned-lift',body:{operation,reserve,baseVersion,fromStatus,reason}};
  }
  if (!id(plan) || !id(reserve) || !id(operation) || !uuid.test(operation)) throw Error('Identifiant de réserve ou d’opération invalide.');
  if (kind === 'reserve_status' && record(event) && event.reserve_id === reserve && record(event.history_entry))
    return {path:'status',body:{reserve,operation,event}};
  if (kind === 'reserve_delete' && positive(baseVersion) && iso(deletedAt))
    return {path:'delete',body:{reserve,operation,baseVersion,deletedAt}};
  const creating = kind === 'create_reserve';
  const values = creating ? data : patch;
  if ((!creating && (kind !== 'reserve_edit' || !positive(baseVersion))) || !record(values))
    throw Error('Synchronisez la version de la réserve avant de réessayer.');
  const keys = Object.keys(values);
  if (!creating && Object.hasOwn(values,'lift')) {
    if (!exact(payload,['id','organization_id','chantier_id','plan','reserveId','baseVersion','patch']) ||
        !exact(values,['lift']) || !validLift(values.lift,plan))
      throw Error('Vérifiez le statut et le texte de la levée avant de réessayer.');
    return {path:'edit',body:{reserve,operation,baseVersion,patch}};
  }
  if (!creating && Object.hasOwn(values,'comment')) {
    if (!exact(payload,['id','organization_id','chantier_id','plan','reserveId','baseVersion','patch']) ||
        !exact(values,['comment']) || !validComment(values.comment,operation))
      throw Error('Vérifiez le commentaire et envoyez-le séparément des autres modifications.');
    return {path:'edit',body:{reserve,operation,baseVersion,patch}};
  }
  if (!keys.some(k => k !== 'history')) throw Error('Aucun champ modifié.');
  if (creating) checkCreateLinks(values);
  if (!creating && Object.hasOwn(values,'relink') && (!validRelink(values.relink,plan) ||
      !Object.hasOwn(values,'history') || 'level' in values || 'building' in values))
    throw Error('Vérifiez les rattachements de la réserve au plan.');
  if (keys.some(key => !(creating ? [...createFields,...links] : [...fields,'relink']).includes(key)))
    throw Error('Le pilote ne permet pas de modifier les rattachements, le type ou les entreprises de la réserve.');
  for (const [k,v] of Object.entries(values)) {
    if (k === 'relink') continue;
    if (k === 'plan_x' || k === 'plan_y') {
      if (v !== null && !point(v)) throw Error('Position d’épingle invalide.');
    } else if (k === 'history') {
      const entry = Array.isArray(v) && v.length === 1 ? v[0] : null;
      if (!record(entry) || !id(entry.id) || !id(entry.action) || !id(entry.author) || !iso(entry.createdAt) ||
          Object.keys(entry).some(k => !['id','action','author','createdAt'].includes(k)))
        throw Error('Vérifiez le nom du compte et la nouvelle entrée d’historique.');
    } else if (k === 'companies') {
      if (!Array.isArray(v) || !v.length || v.length > 100 || !v.every(id))
        throw Error('Vérifiez les entreprises sélectionnées.');
    } else if (v !== null && (typeof v !== 'string' || /[\0\ud800-\udfff]/u.test(v) ||
        v.length > (k === 'description' ? 65536 : 4096))) throw Error('Champ de réserve invalide ou trop long.');
  }
  if (values.priority != null && !['low','medium','high','critical'].includes(String(values.priority)))
    throw Error('Priorité de réserve invalide.');
  if (!creating) return {path:'edit',body:{reserve,operation,baseVersion,patch}};
  if (values.status !== 'open') throw Error('Créez la réserve ouverte, puis modifiez son statut séparément.');
  if (!point(values.plan_x) || !point(values.plan_y)) throw Error('Placez une épingle sur le plan avant de créer la réserve.');
  if (typeof values.title !== 'string' || !values.title.trim() || !['reserve','observation'].includes(String(values.kind)) ||
      !Array.isArray(values.companies) || values.company !== values.companies[0] ||
      !iso(String(values.created_at)+'T00:00:00.000Z')) throw Error('Vérifiez le titre, le type, la date et les entreprises.');
  return {path:'create',body:{reserve,operation,plan,fields:data}};
}

function prepare(kind: WebQueuedOperation['kind'], payload: Record<string,unknown>) {
  const data = command(kind,payload);
  const body = JSON.stringify(data.body);
  if (new TextEncoder().encode(body).length > (data.path === 'delete' || data.path === 'assigned-lift' ? 4096 : data.path === 'progress' ? 1024000 : 65536))
    throw Error('La modification est trop volumineuse. Réduisez le texte de la réserve.');
  return {body,path:data.path,changes:'changes' in data.body ? data.body.changes : undefined};
}

// Reject unsupported fields before closing the form or creating a local claim.
export async function queueWebPlanWrite(owner: string, kind: PlanWriteKind, payload: Record<string,unknown>) {
  const {changes}=prepare(kind,payload);
  if (kind==='plan_progress') payload={...payload,changes};
  await addPlanWrite(owner,kind,payload);
}

// Existing unmarked work may already have reached the previous server.
// Never convert it to a new command, split a form or send it again as SQL.
export function touchesReserveStatus(row: WebQueuedOperation) {
  const {kind,payload} = row;
  return kind === 'reserve_status' || kind === 'reserve_lift' || kind === 'reserve_assigned_lift' ||
    (kind === 'reserve_workflow' && ['sign_lift','reject_lift'].includes(String(payload.action))) ||
    ((kind === 'reserve_edit' || kind === 'reserve_edit_full') &&
      (!!payload.event || (record(payload.patch) && (Object.hasOwn(payload.patch,'status') || Object.hasOwn(payload.patch,'lift')))));
}

export function touchesPlanReserve(row: WebQueuedOperation) {
  return legacyPlanBatch(row.kind, row.payload) || touchesReserveStatus(row) ||
    ['create_reserve','reserve_edit','reserve_edit_full','reserve_delete','reserve_pin','reserve_comment',
      'reserve_workflow','visit_reserves'].includes(row.kind) ||
    (row.kind === 'terrain_action' && record(row.payload.change) && row.payload.change.action === 'reserve_archive');
}

export function holdLegacyPlanWrite(org: string | null | undefined, row: WebQueuedOperation) {
  if (row.planStatus) return false;
  const target = row.payload.organization_id;
  return (webPlanWriteScope(org) || (typeof target === 'string' && webPlanWriteScope(target))) &&
    (touchesPlanReserve(row) || row.kind === 'plan_annotation' || row.kind === 'plan_progress');
}

// No callback for SQL, no network retry and no optimistic success. The
// operation remains quarantined if we lose certainty after claiming it.
export async function sendWebPlanStatus(op: WebQueuedOperation, access: Access): Promise<Outcome> {
  const {reserveId, organization_id, patch} = op.payload;
  const {org,owner} = access;
  const bound = () => planStatusEnabled(org) && op.owner === owner && access.current();
  if (op.planStatus !== 'queued' || !bound() || organization_id !== org || op.files || op.prepared) return 'unavailable';
  let command;
  try { command = prepare(op.kind,op.payload); } catch { return 'unavailable'; }
  const {body,path} = command;
  const session = await access.getSession().catch(() => null);
  if (!bound() || !session?.access_token || !session.user?.id || session.user.is_anonymous ||
      session.user.id + ':' + org !== owner) return 'unavailable';
  const comment = path === 'edit' && record(patch) && (Object.hasOwn(patch,'comment') || Object.hasOwn(patch,'lift'));
  const canComment = () => canWritePlanComment(access.role,access.canEdit,access.canCreate);
  const assigned = path === 'assigned-lift';
  const canRequest = () => access.role === 'sous_traitant' && access.companyId === op.payload.companyId &&
    access.canEditOwn === true && process.env.NEXT_PUBLIC_PLAN_SUBCONTRACTOR_LIFTS === 'assigned-text-v1';
  // On reconnect the outbox may wake before the first V3 list is available.
  if (assigned && canRequest() && access.assignedReserve?.(String(reserveId)) === undefined) return 'unavailable';
  if (comment && canComment() && access.commentReserve?.(String(reserveId)) === undefined) return 'unavailable';
  if (!await transitionPlanStatus(op,'uncertain')) return 'held';
  const refuse = async (): Promise<Outcome> =>
    await transitionPlanStatus(op,'denied') ? 'refused' : 'held';
  if (!bound()) return 'held';
  const move = path === 'edit' && record(patch) && ('plan_x' in patch || 'plan_y' in patch);
  const allowed = assigned ? canRequest() && assignedLiftMatches(access.assignedReserve?.(String(reserveId)),op.payload) :
    comment ? canComment() &&
    planCommentMatches(session.user.id,access.commentReserve?.(String(reserveId)),op.payload) :
    path === 'progress' ? access.canEditOwn || (access.canCreate && access.canEdit) :
    path === 'create' || path === 'annotate' ? access.canCreate : path === 'delete' ? access.canDelete :
    access.canEdit && (!move || access.canMovePins);
  if (allowed !== true) return refuse();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const response = await fetch('/api/plan-command/'+path, {
      method:'POST', mode:'same-origin', credentials:'omit', cache:'no-store', redirect:'error',
      signal:controller.signal, body,
      headers:{
        'Content-Type':'application/json', Accept:'application/json',
        Authorization:'Bearer ' + session.access_token, 'X-BuildTrack-Client':'web',
        'X-BuildTrack-Client-Version':'web-current', 'X-BuildTrack-Media-Protocol':'1',
      },
    });
    if (response.redirected || controller.signal.aborted) return 'held';
    if (response.status === 401 || response.status === 403) return await refuse();
    if (response.status !== 200 || response.headers.get('content-type')?.split(';')[0]
        .trim().toLowerCase() !== 'application/json') return 'held';
    const ack: unknown = await response.json();
    if (controller.signal.aborted || !record(ack) || ack.error || ack.fallback || !record(ack.result) ||
        ack.result.reserve_id !== reserveId || (ack.refresh !== 'published' && ack.refresh !== 'pending')) return 'held';
    if (path === 'annotate' || path === 'progress') {
      if (Object.keys(ack.result).some(key=>key!=='status' && !(path==='progress' && key==='replayed'))) return 'held';
      if (typeof ack.result.status === 'string' && ['forbidden','not_found','invalid_or_stale'].includes(ack.result.status))
        return await refuse();
      if (ack.result.status !== 'ok' || path === 'progress' && typeof ack.result.replayed !== 'boolean') return 'held';
      return await transitionPlanStatus(op,'acknowledged') ? ack.refresh : 'held';
    }
    if (typeof ack.result.status === 'string' &&
        ['forbidden','conflict','version_conflict','invalid_payload','deleted','not_found'].includes(ack.result.status))
      return await refuse();
    if (ack.result.status !== 'ok' || !positive(ack.result.version) ||
        (assigned && (ack.result.version !== Number(op.payload.baseVersion) + 2 ||
          Object.keys(ack).length !== 2 || Object.keys(ack.result).length !== 3)) ||
        (path === 'create' && !positive(ack.result.plan_number))) return 'held';
    // The durable receipt belongs to the original owner, even if a different
    // account is active now. The caller must recheck ownership for UI updates.
    return await transitionPlanStatus(op,'acknowledged') ? ack.refresh : 'held';
  } catch {
    return 'held';
  } finally { clearTimeout(timer); }
}
