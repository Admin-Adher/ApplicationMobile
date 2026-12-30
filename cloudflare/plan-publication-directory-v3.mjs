// Server-only. A publication proof is never an authenticated app session.
import {principal} from './plan-d1-accounts-v3.mjs';
import {id,uuid} from './plan-photo-types-v3.mjs';
import {networkIsolated} from './plan-network-access-v3.mjs';

const check=ok=>{if(!ok) throw Error('PUBLICATION_DIRECTORY');};
const exact=(x,fields)=>x!==null&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype&&
  Object.keys(x).length===fields.length&&fields.every(k=>Object.hasOwn(x,k));
const fields=['org','site','baseline','nonce','actor','actor_name','role','company_id','role_version',
  'permissions_override','permissions','approved_until_ms'];
const sql=`select * from plan_publication_api_v3.plan_v3_publication_directory($1::uuid,$2::text,$3::uuid,$4::text) where ${networkIsolated}`;

export function createPublicationDirectory({pool,pilot}={}) {
  const {org,site,baseline,admissions}=pilot??{};
  check(typeof pool?.connect==='function'&&pilot?.enabled===true&&pilot.dataStore==='d1'&&
    pilot.publication==='directory'&&uuid(org)&&id(site)&&uuid(baseline)&&
    Array.isArray(admissions)&&admissions.length>0);
  const pins=new Map();
  for(const entry of admissions){
    check(exact(entry,['actor','companyId','roleVersion'])&&uuid(entry.actor)&&!pins.has(entry.actor)&&
      (entry.companyId===null||id(entry.companyId))&&Number.isSafeInteger(entry.roleVersion)&&entry.roleVersion>0);
    pins.set(entry.actor,{companyId:entry.companyId,roleVersion:entry.roleVersion});
  }

  async function resolveAll(scope){
    check(exact(scope,['org','site','baseline','nonce'])&&scope.org===org&&scope.site===site&&
      scope.baseline===baseline&&typeof scope.nonce==='string'&&/^[a-f0-9]{32}$/.test(scope.nonce));
    const {nonce}=scope;
    // Include pool acquisition, query and commit in the proof's time budget.
    const deadline=Date.now()+60000;
    let conn,discard=true;
    try {
      conn=await pool.connect();
      await conn.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await conn.query("SET LOCAL statement_timeout='5s'");
      const {rows}=await conn.query(sql,[org,site,baseline,nonce]);
      check(Array.isArray(rows)&&rows.length===pins.size);
      const byActor=new Map();
      for(const row of rows){
        check(exact(row,fields)&&row.site===site&&row.baseline===baseline&&row.nonce===nonce&&
          pins.has(row.actor)&&!byActor.has(row.actor));
        const until=row.approved_until_ms;
        check((typeof until==='number'||typeof until==='string')&&/^[1-9]\d*$/.test(String(until))&&
          Number.isSafeInteger(Number(until)));
        const approvedUntil=Number(until),pin=pins.get(row.actor);
        const user=principal(row,{actor:row.actor,approvedUntil},org,site,Math.min(approvedUntil,deadline));
        check(user.companyId===pin.companyId&&user.roleVersion===pin.roleVersion);
        byActor.set(user.actor,user);
      }
      check((await conn.query('COMMIT'))?.command==='COMMIT');
      discard=false;
      const result=Array.from(pins.keys(),actor=>byActor.get(actor));
      check(result.every(user=>user.expires>Date.now()));
      return Object.freeze(result);
    } catch {
      if(conn&&discard)try{await conn.query('ROLLBACK');}catch{}
      throw Error('PUBLICATION_DIRECTORY');
    } finally {
      try{conn?.release(discard);}catch{throw Error('PUBLICATION_DIRECTORY');}
    }
  }
  return Object.freeze({resolveAll});
}
