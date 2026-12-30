// The mobile projection carries [[id,revision,fullRow]], not just the changed
// text. Reserve space for the largest accepted token so future revision
// increments never overflow a previously accepted page. Count UTF-8 bytes.
import {Buffer} from 'node:buffer';
import {mobilePages} from './plan-sync-export-v3.mjs';

const revision='0/1234567890/(1234567890,12345)';
const triple=row=>[row.id,revision,row];
export function fitsMobileRow(row) {
  return Buffer.byteLength(JSON.stringify([triple(row)]))<=96*1024;
}

// The writer supplies this callback under the SAME held mutation claim.
// Check the projected list, including other rows and each baseline control,
// before sealing a successful journal delta. A rejected edit may be recorded
// as a business failure. A failed authority/storage check must still throw.
export function syncCapacityD1(db,claim,baseline) {
  const {org,site,nonce}=claim;
  return async (kind,row,load)=>{
    if(!['reserves','site_plans'].includes(kind)||row.organization_id!==org||row.chantier_id!==site)
      throw Error('SCOPE');
    const r=await db.withSession('first-primary').prepare(`SELECT a.actor,a.control
      FROM bt_generations g JOIN bt_grants a ON a.gen=g.gen
      JOIN bt_journal_fenced f ON f.org=g.org AND f.site=g.site
      WHERE g.org=? AND g.site=? AND g.gen=? AND g.state='blocked' AND f.nonce=?`)
      .bind(org,site,baseline,nonce).all();
    if(!r?.success||!r.results?.length) throw Error('FENCE');
    const rows=await load();
    const index=rows.findIndex(x=>x.id===row.id);
    if(index>=0) rows[index]=row;
    else {
      if(kind!=='reserves') throw Error('INVENTORY');
      rows.push(row);
      // Match the journal's created_at DESC, ref (SQLite BINARY) ordering.
      const compare=(x,y)=>Buffer.compare(Buffer.from(x),Buffer.from(y));
      rows.sort((a,b)=>compare(b.created_at??'',a.created_at??'')||compare(a.id,b.id));
    }
    if(rows.length>2000) return false;
    if(kind==='reserves'&&rows.filter(x=>x.plan_id===row.plan_id&&!x.deleted_at&&!x.archived_at).length>500)
      return false;
    const changed=rows.map(triple);
    // Same D1 collection, UUID envelope size and server on every account.
    // Check every account and control, but serialize a given control once.
    const tested=new Set();
    for(const {actor,control} of r.results) {
      if(typeof actor!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(actor))
        throw Error('SYNC_SCOPE');
      if(tested.has(control))continue;
      const list=k=>{
        const items=k===kind?changed:[];
        return {owner:actor,org,kind:k,items,count:items.length};
      };
      try {
        mobilePages({reserves:list('reserves'),site_plans:list('site_plans')},
          {actor,org,site,control:JSON.parse(control)});
        tested.add(control);
      } catch(error) {
        if(error.message==='SYNC_SIZE') return false;
        throw error;
      }
    }
    return true;
  };
}
