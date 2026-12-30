import {createHash} from 'node:crypto';
import {id,uuid} from './plan-photo-types-v3.mjs';
import {liftComment} from './plan-mutations-v3.mjs';

// SQL fragment for a reserve (alias r) that has never been assigned a plan
// number. Missing fields are not evidence of null. Check the permanent
// assignment ledger too, including moved and deleted pins.
export const siteLiftTargetSql=`(
    json_type(r.body,'$.plan_id')='null' AND json_type(r.body,'$.plan_number')='null'
    AND json_type(r.body,'$.plan_x')='null' AND json_type(r.body,'$.plan_y')='null'
    AND NOT EXISTS(SELECT 1 FROM bt_journal_log assigned
      WHERE assigned.kind='assignments' AND json_extract(assigned.body,'$.reserve')=r.ref)
  )`;

// Internal command only. Neither the generic edit/status validator nor
// the client can select this path by omitting a plan or supplying null.
export function siteLiftRequest(input){
  const {org,site,operation,reserve,companyId,baseVersion,fromStatus,reason}=input;
  if(Object.keys(input).length!==8||!uuid(org)||!uuid(operation)||![site,reserve,companyId].every(id)||
    !Number.isSafeInteger(baseVersion)||baseVersion<1||baseVersion>Number.MAX_SAFE_INTEGER-2||
    !['open','waiting','in_progress'].includes(fromStatus)||typeof reason!=='string'||
    !reason.length||reason.trim()!==reason||!reason.isWellFormed()||reason.includes('\0')||
    liftComment({action:'request',reason}).length>500)throw Error('SITE_LIFT');
  const intent={kind:'assignedSiteLift',org,site,operation,reserve,companyId,baseVersion,fromStatus,reason};
  const requestHash=createHash('sha256').update(JSON.stringify(intent)).digest('hex');
  return Object.freeze({...intent,requestHash});
}
