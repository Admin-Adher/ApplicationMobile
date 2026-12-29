// The journal attests to full snapshots. A handset's known revisions are
// applied only after both primary observations and never cross this boundary.
import {createHash} from 'node:crypto';
import {id,uuid,localFile} from './plan-photo-types-v3.mjs';
const check=ok=>{if(!ok)throw Error('PLAN_JOURNAL_CLOSED');};
const plain=x=>x!==null&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype;
const exact=(x,fields)=>plain(x)&&Object.keys(x).length===fields.length&&fields.every(k=>Object.hasOwn(x,k));
const stamp=x=>typeof x==='string'&&/^0\/[0-9]{1,10}\/\([0-9]{1,10},[0-9]{1,5}\)$/.test(x);
export const syncBounded=s=>typeof s==='string'&&s.length>0&&s.length<=4194304&&Buffer.byteLength(s)<=4194304;
export function syncSelection(h,q){
  check(exact(q,['actor','org','site','kind'])&&uuid(q.actor)&&q.actor!=='00000000-0000-0000-0000-000000000000'&&
    q.org===h.org&&q.site===h.site&&['site_plans','reserves'].includes(q.kind));
  return createHash('sha256').update(JSON.stringify(['/private/plan-v3/sync',q.actor,q.org,q.site,q.kind])).digest('hex');
}
export function syncProjection(q,payload){
  check(syncBounded(payload));
  const result=JSON.parse(payload);
  const {control,data}=result;
  check(exact(result,['control','data'])&&JSON.stringify(result)===payload&&plain(control)&&control.enabled===true&&
    control.documents_private===true&&control.photos_private===true&&exact(data,['owner','kind','org','count','items'])&&
    data.owner===q.actor&&data.kind===q.kind&&data.org===q.org&&Array.isArray(data.items)&&
    data.count===data.items.length&&data.count<=2000);
  const seen=new Set();
  for(const entry of data.items){
    check(Array.isArray(entry)&&entry.length===3);
    const [key,rev,row]=entry;
    check(id(key)&&!seen.has(key)&&stamp(rev)&&plain(row)&&row.id===key&&
      row.organization_id===q.org&&row.chantier_id===q.site);
    if(q.kind==='reserves')check(!localFile(row.photo_uri)&&
      (row.photos==null||Array.isArray(row.photos)&&row.photos.every(p=>!localFile(p?.uri))));
    seen.add(key);
  }
  return result;
}
