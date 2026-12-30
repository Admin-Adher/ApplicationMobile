// The private certificate covers the complete source, even prices removed
// from the editable view. No unredacted bytes cross the live reader boundary.
import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {id,uuid,ref,localFile} from './plan-photo-types-v3.mjs';
import {boundedSheetRow,editorProgressDocument,standardLotIds} from './plan-d1-sheet-v3.mjs';

const check=x=>{if(!x)throw Error('PLAN_PROGRESS_CLOSED');};
const stride=49152,limit=80;
const sha=x=>createHash('sha256').update(x).digest('hex');
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const object=x=>x!==null&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype;
const exact=(x,keys)=>object(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const fields=['actor','org','site','plan','sourceRef'];
const empty=()=>({elements:[],calibrations:{},billed:{}});
const uid=x=>uuid(x)&&x!=='00000000-0000-0000-0000-000000000000';
export function progressSelection(scope,q){
  check(exact(q,fields)&&uid(q.actor)&&uid(q.org)&&q.org===scope.org&&id(q.site)&&q.site===scope.site&&
    id(q.plan)&&ref(q.sourceRef)&&!localFile(q.sourceRef));
  return sha(JSON.stringify(['/private/plan-v3/read-progress',...fields.map(k=>q[k])]));
}
function selection(query,value){
  const {actor,org,site,plan}=query,{visible:v,service:s}=value;
  const menu=v.plans.filter(o=>o.id===plan);
  check(query.compare===false&&v.actor===actor&&v.org===org&&v.site.id===site&&v.plan.id===plan&&
    menu.length===1&&menu[0].file_type==='pdf'&&menu[0].revision_number===v.plan.revision_number&&
    s.project===site&&s.plan===plan&&s.uri===v.plan.uri&&s.revision_number===v.plan.revision_number&&
    s.uploaded_at===v.plan.uploaded_at&&s.authority.user_id===actor&&s.authority.organization_id===org&&
    s.authority.membership_status==='active'&&['admin','conducteur','chef_equipe'].includes(s.authority.role));
  const q={actor,org,site,plan,sourceRef:v.plan.uri};
  progressSelection(query,q);
  return q;
}
function sheet(q,p,service){
  check(p.revision_number===service.revision_number&&p.uploaded_at===service.uploaded_at&&p.id===q.plan&&p.uri===q.sourceRef&&p.organization_id===q.org&&p.chantier_id===q.site&&
    p.file_type==='pdf'&&p.deleted_at===null&&p.file_deleted_at===null&&p.replaced_by_plan_id===null&&
    p.is_latest_revision!==false);
}
function certificate(q,row){
  if(row===null)return null;
  check(row.plan_id===q.plan&&row.source_ref===q.sourceRef&&row.organization_id===q.org);
  const bytes=Buffer.from(JSON.stringify(row));
  check(bytes.length>0&&bytes.length<=stride*limit);
  const hashes=[];
  for(let i=0;i<bytes.length;i+=stride)hashes.push(sha(bytes.subarray(i,i+stride)));
  return {bytes:bytes.length,digest:sha(bytes),hashes};
}
export function progressProjection(query,payload){
  check(typeof payload==='string'&&payload.length<=4194304&&Buffer.byteLength(payload)<=4194304);
  const data=JSON.parse(payload);
  check(JSON.stringify(data)===payload&&exact(data,[...fields,'document','parts','control','binding'])&&hash(data.binding)&&
    fields.every(k=>query[k]===data[k]));
  const {document:d,parts:p,control:c}=data;
  check(object(c)&&c.enabled===true&&c.documents_private===true&&c.photos_private===true);
  if(p===null)check(JSON.stringify(d)===JSON.stringify(empty()));
  else check(exact(p,['bytes','digest','hashes'])&&Number.isSafeInteger(p.bytes)&&p.bytes>0&&
    p.bytes<=stride*limit&&hash(p.digest)&&Array.isArray(p.hashes)&&p.hashes.length===Math.ceil(p.bytes/stride)&&
    p.hashes.every(hash)&&(p.hashes.length!==1||p.digest===p.hashes[0]));
  check(exact(d,['elements','calibrations','billed'])&&exact(d.billed,[])&&object(d.calibrations)&&
    Object.entries(d.calibrations).every(([k,n])=>k.startsWith(query.plan+':')&&Number.isFinite(n)&&n>=1e-9&&n<=1e9)&&
    Array.isArray(d.elements)&&d.elements.length<=10000&&d.elements.every(e=>object(e)&&
      e.docId===query.plan&&!Object.hasOwn(e,'price')&&!e.mep?.responsibleId&&
      (e.blockers===undefined||Array.isArray(e.blockers)&&e.blockers.length===0)));
  return {document:d,control:c};
}
export function progressView(q,{row,document},service){
  const {authority,control,revision_number,uploaded_at}=service;
  const {role,permissions_override:permissions}=authority;
  check(['admin','conducteur','chef_equipe'].includes(role)&&object(permissions)&&
    Object.values(permissions).every(v=>typeof v==='boolean')&&id(uploaded_at)&&
    (revision_number===null||Number.isSafeInteger(revision_number)));
  const binding=sha(JSON.stringify([role,Object.entries(permissions).sort(([a],[b])=>a<b?-1:a>b?1:0),
    revision_number,uploaded_at]));
  progressSelection(q,q);
  const {actor,org,site,plan,sourceRef}=q;
  const payload=JSON.stringify({actor,org,site,plan,sourceRef,document,parts:certificate(q,row),control,binding});
  progressProjection(q,payload);
  return {query:q,payload};
}

// Use the independently frozen transfer only. An absent current revision is
// certified as an empty sheet, never inferred from a failed or partial read.
export function progressViewFromSource(sheets,query,value,approval){
  const q=selection(query,value);
  const {site,plans,companies,lots,progress,expected}=sheets;
  check(['plans','companies','lots','progress'].every(k=>Array.isArray(sheets[k])&&sheets[k].length===expected[k])&&
    site.id===q.site&&site.organization_id===q.org&&site.deleted_at===null&&approval.actor===q.actor&&
    approval.role===value.service.authority.role&&(site.company_ids===null||Array.isArray(site.company_ids))&&
    (approval.role!=='chef_equipe'||!site.company_ids?.length||site.company_ids.includes(approval.companyId)));
  const matches=plans.filter(p=>p.id===q.plan);
  check(matches.length===1);
  sheet(q,matches[0],value.service);
  const rows=progress.filter(r=>r.plan_id===q.plan&&r.source_ref===q.sourceRef);
  check(rows.length<=1);
  const row=rows[0]??null;
  const info={companies:companies.map(c=>c.id),pairs:[...lots.map(l=>[l.id,l.company_id]),
    ...standardLotIds(sheets).map(k=>[k,null])]};
  return progressView(q,{row,document:editorProgressDocument(row,q.plan,info)},value.service);
}

// Publication only. Call while holding the journal fence. The source of
// authority is the separate expected checkpoint, never this D1 candidate.
export async function progressViewFromMirror(db,query,value){
  const q=selection(query,value),d=db.withSession('first-primary');
  const info=await boundedSheetRow(d,q,'scope',q.site);
  check(info.allowed.includes(q.plan)||info.readOnly?.includes(q.plan));
  sheet(q,await boundedSheetRow(d,q,'plan',q.plan),value.service);
  const row=await boundedSheetRow(d,q,'progress',JSON.stringify([q.plan,q.sourceRef]));
  return progressView(q,{row,document:editorProgressDocument(row,q.plan,info)},value.service);
}
