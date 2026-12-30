// Private command helper only. The signed request names an assigned reserve,
// never a plan, company, status target, comment author or media attachment.
import {randomBytes} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {identifyPlanSession} from './plan-authority-v3.mjs';
import {readProjectedAccount,createAccountDirectory} from './plan-d1-accounts-v3.mjs';
import {assignedHead,assignedCompany,validSubcontractorPin} from './plan-subcontractor-v3.mjs';
import {id,uuid} from './plan-photo-types-v3.mjs';
import {createD1Source} from './plan-d1-source-v3.mjs';
import {createPlanCoordinator} from './plan-coordinator-v3.mjs';
import {d1MutationRequest,bindSubject} from './plan-mutations-v3.mjs';
import {commitReserveD1,commitSiteLiftD1} from './plan-journal-v3.mjs';
import {siteLiftRequest,siteLiftTargetSql} from './plan-site-lift-v3.mjs';
import {syncCapacityD1} from './plan-d1-capacity-v3.mjs';

const check=x=>{if(!x)throw Error('LIFT_DISABLED');};
const exact=(obj,keys)=>obj&&typeof obj==='object'&&Object.getPrototypeOf(obj)===Object.prototype&&
  Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
const live=n=>Number.isSafeInteger(n)&&n>Date.now();

function admission(pilot,raw,actor){
  check(pilot.accountMode==='projection-v1'&&pilot.publication==='directory'&&
    typeof raw==='string'&&raw.length<=5120);
  const roster=JSON.parse(raw);
  check(JSON.stringify(roster)===raw&&exact(roster,['org','site','baseline','issuer','subcontractors'])&&
    ['org','site','baseline','issuer'].every(k=>roster[k]===pilot[k])&&
    Array.isArray(roster.subcontractors)&&roster.subcontractors.every(p=>
      validSubcontractorPin(p)&&!pilot.admissions.some(a=>a.actor===p.actor))&&
    new Set(roster.subcontractors.map(p=>p.actor)).size===roster.subcontractors.length);
  const pin=roster.subcontractors.find(p=>p.actor===actor);
  check(pin?.scope==='assigned-reserves-v1'&&live(pin.expires));
  return pin;
}

// This path is projection-only, even if an older account pool can SET ROLE.
// Do not mint a staff principal or select business data from PostgreSQL.
async function resolve({auth,pool,pilot},token,pin){
  const identity=await identifyPlanSession(auth,{token},pilot.issuer);
  check(identity.actor===pin.actor);
  const conn=await pool.connect();
  let discard=true;
  try {
    await conn.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await conn.query("SET LOCAL statement_timeout='5s'");
    const row=await readProjectedAccount(conn,pilot,identity);
    check(row.role==='sous_traitant'&&row.company_id===pin.companyId&&id(row.actor_name)&&
      (row.role_version===pin.roleVersion||row.role_version===String(pin.roleVersion))&&
      row.permissions?.canEditOwn===true&&
      (!Object.hasOwn(row.permissions_override,'canEditOwn')||row.permissions_override.canEditOwn===true));
    const deadline=Math.min(pin.expires,identity.expires,Number(row.not_after_ms));
    check((await conn.query('COMMIT')).command==='COMMIT'&&live(deadline));
    discard=false;
    return {user:{...identity,actorName:row.actor_name},deadline};
  }finally{
    if(discard)try{await conn.query('ROLLBACK');}catch{/* discard connection */}
    conn.release(discard);
  }
}

// The journal belongs to the authenticated site. The latest row alone can
// authorize an operation or an idempotent acknowledgement. Do not fetch a
// full reserve, a grant, a sync page or any unassigned company's receipt.
const targetSql=`SELECT r.revision,json_extract(r.body,'$.plan_id') AS plan,
    CASE WHEN ${siteLiftTargetSql} THEN 1 ELSE 0 END AS site_only,
    json_extract(r.body,'$.version') AS version,json_extract(r.body,'$.status') AS status,
    CASE WHEN b.ref IS NULL THEN NULL
      WHEN b.org=r.org AND b.site=r.site AND json_extract(b.body,'$.actor')=?
        AND json_extract(b.body,'$.reserve')=r.ref THEN b.body ELSE '' END AS prior
  FROM bt_journal_log r JOIN bt_journal_commits j USING(org,site,revision)
  LEFT JOIN bt_journal_log b ON b.kind='receipts' AND b.ref=?
  WHERE r.org=? AND r.site=? AND r.kind='reserves' AND r.ref=? AND j.sealed=1 AND r.revision<=?
    AND json_extract(r.body,'$.id')=r.ref AND json_extract(r.body,'$.organization_id')=r.org
    AND json_extract(r.body,'$.chantier_id')=r.site
    AND coalesce(json_type(r.body,'$.company'),'null') IN ('text','null')
    AND coalesce(json_type(r.body,'$.companies'),'null') IN ('array','null')
    AND (json_type(r.body,'$.companies') IS NOT 'array' OR NOT EXISTS(
      SELECT 1 FROM json_each(r.body,'$.companies') item WHERE item.type!='text'))
    AND json_extract(r.body,'$.deleted_at') IS NULL AND json_extract(r.body,'$.archived_at') IS NULL
    AND NOT EXISTS(SELECT 1 FROM bt_journal_log later WHERE later.org=r.org AND later.site=r.site
      AND later.kind='reserves' AND later.ref=r.ref AND later.revision>r.revision)
    AND ((json_type(r.body,'$.company')='text' AND trim(json_extract(r.body,'$.company'))=?)
      OR (json_type(r.body,'$.companies')='array' AND EXISTS(
        SELECT 1 FROM json_each(r.body,'$.companies') k WHERE k.type='text' AND k.value IN (?,?))))`;

export async function assignedLift(options,token,data,transportDeadline,isCurrent,supported,rebuild){
  const {db,pilot,assignedRoster}=options,{actor,org,site,input}=data;
  check(org===pilot.org&&site===pilot.site&&['web','android'].includes(data.client)&&options.assignedMode==='assigned-text-v1'&&
    exact(input,['operation','reserve','baseVersion','fromStatus','reason']));
  const pin=admission(pilot,assignedRoster,actor);
  const {companyId}=pin,{baseline}=pilot;
  const {operation,reserve,baseVersion,fromStatus,reason}=input;
  const fresh=()=>live(transportDeadline)&&isCurrent();
  check(fresh()&&uuid(operation)&&id(reserve)&&Number.isSafeInteger(baseVersion)&&baseVersion>=1&&
    ['open','waiting','in_progress'].includes(fromStatus)&&typeof reason==='string'&&
    reason.length>0&&reason.length<=500&&reason.trim()===reason);
  const before=await resolve(options,token,pin);
  const source=createD1Source({...options,directory:createAccountDirectory(options)});
  const prove=()=>source.fence({org,site,operation:'authorize',nonce:randomBytes(16).toString('hex')});
  const first=await prove();
  const head=await assignedHead(db,pilot,actor);
  const control=JSON.parse(head.media);
  check(control?.enabled===true&&control.photos_private===true&&control.documents_private===true&&
    (control.details==null||Object.getPrototypeOf(control.details)===Object.prototype)&&
    JSON.stringify(control)===head.media&&supported(control,data));
  const primary=db.withSession('first-primary');
  const name=await assignedCompany(primary,pilot,companyId,pin.scope);
  const target=await primary.prepare(targetSql)
    .bind(actor,operation,org,site,reserve,head.revision,name,companyId,name).first();
  const siteOnly=target?.site_only===1&&target.plan===null;
  check((siteOnly||id(target?.plan))&&target.prior!=='');
  const {plan,revision}=target;
  const mutation=siteOnly
    ?siteLiftRequest({org,site,operation,reserve,companyId,baseVersion,fromStatus,reason})
    :d1MutationRequest('edit',{org,site,operation,reserve,baseVersion,patch:{lift:{action:'request',plan,fromStatus,reason}}});
  const change=bindSubject(mutation,{...before.user,org,site,reserve,allowed:true});
  const deadline=Math.min(before.deadline,first,head.deadline,transportDeadline);
  if(target.prior!==null){
    // Identical retries never claim a writer, advance the journal or reissue
    // the event. Recheck the live assignment, authority and fence first.
    const {receipt,requestHash}=JSON.parse(target.prior);
    check(requestHash===change.requestHash&&receipt?.status==='ok'&&receipt.reserve_id===reserve&&
      Number.isSafeInteger(receipt.version)&&receipt.version>=1);
    const after=await resolve(options,token,pin);
    const end=await prove();
    check(same(before.user,after.user)&&same(head,await assignedHead(db,pilot,actor))&&
      [deadline,end,after.deadline].every(live)&&fresh());
    return {refresh:'published',result:{status:'ok',reserve_id:reserve,version:receipt.version}};
  }
  check(target.version===baseVersion&&target.status===fromStatus);
  await source.preflight({org,site,operation:'authorize',nonce:randomBytes(16).toString('hex')});
  check(live(deadline)&&fresh());
  const coordinator=createPlanCoordinator({db,source});
  const evidence={reserve,revision,baseVersion,fromStatus,name,companyId,operation,deadline};
  const grant=siteOnly?{siteLift:evidence}:{assignedLift:{...evidence,plan}};
  const result=await coordinator.mutateSite({org,site},async claim=>{
    const after=await resolve(options,token,pin);
    const validUntil=Math.min(deadline,after.deadline,await source.fence(claim));
    check(same(before.user,after.user)&&live(validUntil)&&fresh());
    const held={...claim,validUntil};
    if(siteOnly)return commitSiteLiftD1(db,held,change,after.user.actorName,syncCapacityD1(db,held,baseline),evidence);
    return commitReserveD1(db,held,change,after.user.actorName,syncCapacityD1(db,held,baseline));
  },{actor,gen:head.gen,...grant});
  try{await rebuild();return {refresh:'published',result};}
  catch{return {refresh:'pending',result};}
}
