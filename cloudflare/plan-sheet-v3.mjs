// Fixed server operations. Source changes are allowed only after the same
// D1 barrier and receipt checks as reservations. No generic SQL/RPC adapter.
import {buildAuthority,transaction,verified,authenticated} from './plan-authority-v3.mjs';
import {createPlanPostgresSource} from './plan-postgres-v3.mjs';
import {createPlanCoordinator} from './plan-coordinator-v3.mjs';

const check=(ok,message='INPUT')=>{if(!ok) throw Error(message);};
const id=(s,n)=>typeof s==='string' && s.length>0 && s.length<=n && s.trim()===s &&
  !/[\x00-\x1f\x7f]/.test(s) && s.isWellFormed();
const list=(x,n)=>Array.isArray(x)&&x.length<=n;
const record=x=>x!==null&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype;
function snapshot(input,progress) {
  const keys=progress?['operation','sourceRef','changes']:['added','removed'];
  check(record(input)&&Object.keys(input).every(k=>['org','site','plan',...keys].includes(k)));
  const x=structuredClone(input);
  check(id(x.plan,255));
  if(progress) {
    check(id(x.operation,36)&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x.operation));
    check(id(x.sourceRef,4096)&&list(x.changes,500)&&x.changes.length>0&&x.changes.every(record));
    check(Buffer.byteLength(JSON.stringify(x.changes))<=1000000);
  } else {
    check(list(x.added,2000)&&list(x.removed,20000)&&x.added.length+x.removed.length>0);
    check(x.added.every(a=>record(a)&&id(a.id,128))&&x.removed.every(v=>id(v,128)));
    check(Buffer.byteLength(JSON.stringify(x.added))<=4000000);
  }
  return x;
}
const allowed=`select p.id from public.site_plans p
  join public.chantiers c on c.organization_id=p.organization_id and c.id=p.chantier_id
  where p.organization_id=$1 and p.chantier_id=$2 and p.id=$3 and c.deleted_at is null
    and p.deleted_at is null and p.file_deleted_at is null and p.replaced_by_plan_id is null
    and p.is_latest_revision is not false and auth.uid()=$4 and public.auth_user_org()=$1
    and case when $5::boolean then (p.uri=$6 and
         (public.auth_user_has_permission('canEditOwn') or
          (public.auth_user_has_permission('canCreate') and public.auth_user_has_permission('canEdit'))))
        else public.auth_user_has_permission('canCreate') end`;

// Both RPCs enforce their own finer-grained permissions as authenticated.
// In particular, keep the progress RPC's per-company and price protections.
export function createSheetWriter(options,rebuild) {
  const {db,pool,loader}=options;
  const {authority,scope,validate}=buildAuthority(options);
  const source=createPlanPostgresSource({pool,authority,loader});
  check(source.d1Baseline===undefined&&options.pilot?.dataStore!=='d1','DISABLED');
  const writer=createPlanCoordinator({db,source});
  check(typeof rebuild==='function','DISABLED');
  async function write(session,input,progress) {
    const x=snapshot(input,progress);
    const identity=await validate(session,x);
    const {org,site,plan}=x;
    const {actor}=identity;
    const permitted=async conn=>{
      await authenticated(conn,identity);
      const {rows}=await conn.query(allowed,[org,site,plan,actor,progress,progress?x.sourceRef:null]);
      return rows.length===1 && rows[0].id===plan && Date.now()<identity.expires;
    };
    await transaction(pool,async conn=>{
      await verified(conn,scope,identity);
      check(await permitted(conn),'FORBIDDEN');
    });
    const result=await writer.mutateSite(scope,async claim=>{
      const value=await transaction(pool,async conn=>{
        await verified(conn,scope,identity);
        await conn.query('SAVEPOINT before_sheet');
        const undo=async status=>{
          await conn.query('ROLLBACK TO SAVEPOINT before_sheet');
          return {status};
        };
        const receipt=await conn.query('select private.plan_v3_admit_sheet($1,$2,$3,$4) as nonce',
          [org,site,plan,claim.nonce]);
        check(receipt.rows.length===1,'RECEIPT');
        if(receipt.rows[0].nonce===null)return undo('not_found');
        check(receipt.rows[0].nonce===claim.nonce,'RECEIPT');
        if(!await permitted(conn))return undo('forbidden');
        let response;
        try {
          response=progress
            ? await conn.query('select public.apply_plan_progress($1::uuid,$2,$3,$4::jsonb) as data where auth.uid()=$5',
              [x.operation,plan,x.sourceRef,JSON.stringify(x.changes),actor])
            : await conn.query('select public.apply_web_plan_annotations($1,$2::uuid,$3::jsonb,$4::text[]) as data where auth.uid()=$5',
              [plan,org,JSON.stringify(x.added),x.removed,actor]);
        } catch(error) {
          if(error?.code==='42501')return undo('forbidden');
          if(error?.code==='22023')return undo('invalid_or_stale');
          if(error?.code==='P0002')return undo('not_found');
          throw error;
        }
        check(response.rows.length===1,'RESULT');
        const row=response.rows[0].data;
        if(progress) {
          check(row?.applied===true&&typeof row.replayed==='boolean','RESULT');
          return {status:'ok',replayed:row.replayed};
        }
        check(row?.id===plan&&row.organization_id===org&&row.chantier_id===site,'RESULT');
        return {status:'ok'};
      });
      return {committed:true,nonce:claim.nonce,value};
    });
    try {
      const {gen}=await rebuild(org,site);
      return {result,refresh:'published',generation:gen};
    } catch {return {result,refresh:'pending'};}
  }
  return Object.freeze({
    annotatePlan:(session,input)=>write(session,input,false),
    applyProgress:(session,input)=>write(session,input,true),
  });
}
