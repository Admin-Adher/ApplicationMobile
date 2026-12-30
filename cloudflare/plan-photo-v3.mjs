// Private Worker. Only a short signed envelope is accepted. A URL, object
// key or image metadata received from a device is never an R2 capability.
import {signedBytes} from './plan-reader-v3.mjs';
import {id,uuid,ref,safeKey,okSize,validTag,validDate,formats} from './plan-photo-types-v3.mjs';
const path='/private/plan-v3/photo';
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
  'Cross-Origin-Resource-Policy':'same-origin'};
const deny=(status=403)=>new Response(null,{status,headers});
const active=time=>Math.abs(Date.now()-Number(time))<=20000;
const object=o=>!!o&&typeof o==='object'&&!Array.isArray(o);
function parse(bytes){
  const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const {actor,org,site,reserve,ref:value,client,protocol,build}=JSON.parse(raw);
  if(!uuid(actor)||!uuid(org)||!id(site)||!id(reserve)||!ref(value)||
    !['web','android','ios'].includes(client)||!Number.isSafeInteger(protocol)||protocol<1||
    (client==='android'?(!Number.isSafeInteger(build)||build<1):build!==null))return;
  const input={actor,org,site,reserve,ref:value,client,protocol,build};
  if(JSON.stringify(input)===raw)return input;
}
// Authorize using the actor's current immutable list and current visible pin,
// plus the exact photo link from a separately sealed immutable registry.
// Publication may change the generation while R2 is returning the object.
const sql=`WITH allowed AS MATERIALIZED (
  SELECT g.gen,g.org,g.site,a.actor,a.control,min(a.valid_until,g.valid_until,base.valid_until) until_ms,
    i.reserve,i.plan,i.ref,i.asset,i.object_key,i.bytes,i.etag,i.modified,i.format
  FROM bt_generations g JOIN bt_grants a ON a.gen=g.gen
    JOIN bt_plan_reservations res ON res.gen=g.gen
    JOIN bt_plan_writers w ON w.nonce=res.nonce AND w.org=g.org AND w.site=g.site
    JOIN bt_photo_sets s ON s.baseline=w.d1_baseline AND s.org=g.org AND s.site=g.site AND s.sealed=1
    JOIN bt_generations base ON base.gen=s.baseline AND base.org=s.org AND base.site=s.site AND base.state='blocked'
    JOIN bt_photo_items i ON i.baseline=s.baseline
    JOIN bt_catalog c ON c.gen=g.gen AND c.plan=i.plan
    JOIN bt_review r ON r.gen=g.gen AND r.actor=a.actor AND r.plan=c.plan
  WHERE g.state='active' AND g.org=? AND g.site=? AND a.actor=? AND i.reserve=? AND i.ref=?
    AND w.status='released' AND w.operation='publish' AND min(a.valid_until,g.valid_until,base.valid_until)>?
    AND a.role IN ('admin','conducteur','chef_equipe')
    AND length(CAST(a.control AS BLOB))<=16384
    AND NOT EXISTS(SELECT key FROM json_each(a.control) GROUP BY key HAVING count(*)>1)
    AND NOT EXISTS(SELECT key FROM json_each(a.control,'$.details') GROUP BY key HAVING count(*)>1)
    AND EXISTS(SELECT 1 FROM json_each(c.pins) pin WHERE json_extract(pin.value,'$.id') IS i.reserve
      AND json_extract(pin.value,'$.plan_id') IS i.plan)
)
SELECT a.* FROM allowed a JOIN bt_sync_pages p ON p.gen=a.gen AND p.actor=a.actor AND p.kind='reserves',
  json_each(p.rows_json) x
WHERE json_extract(x.value,'$[0]') IS a.reserve
  AND json_extract(x.value,'$[2].id') IS a.reserve AND json_extract(x.value,'$[2].plan_id') IS a.plan
  AND json_extract(x.value,'$[2].organization_id') IS a.org AND json_extract(x.value,'$[2].chantier_id') IS a.site
  AND json_extract(x.value,'$[2].deleted_at') IS NULL AND json_extract(x.value,'$[2].archived_at') IS NULL
  AND NOT EXISTS(SELECT key FROM json_each(x.value,'$[2]') GROUP BY key HAVING count(*)>1)
  AND (json_extract(x.value,'$[2].photo_uri') IS a.ref OR
    (json_type(x.value,'$[2].photos')='array' AND EXISTS(
      SELECT 1 FROM json_each(x.value,'$[2].photos') pic WHERE pic.type='object'
      AND (SELECT count(*) FROM json_each(pic.value) WHERE key='uri')=1
      AND json_extract(pic.value,'$.uri') IS a.ref)))
LIMIT 2`;

async function authorize(db,{org,site,actor,reserve,ref,protocol,build}){
  const r=await db.withSession('first-primary').prepare(sql).bind(org,site,actor,reserve,ref,Date.now()).all();
  if(!r.success||r.results.length!==1)return;
  const row=r.results[0],policy=JSON.parse(row.control);
  if(!object(policy)||policy.enabled!==true||policy.photos_private!==true||policy.documents_private!==true||
    (policy.details!=null&&!object(policy.details)))return;
  const min=policy.details?.minimum_media_protocol??1,android=policy.details?.minimum_android_build??0;
  if(!Number.isSafeInteger(min)||min<0||!Number.isSafeInteger(android)||android<0||
    protocol<min||(build!==null&&build<android))return;
  if(!uuid(row.gen)||!uuid(row.asset)||row.org!==org||row.site!==site||row.actor!==actor||
    row.reserve!==reserve||row.ref!==ref||!safeKey(row.object_key)||!okSize(row.bytes)||
    !validTag(row.etag)||!validDate(row.modified)||!formats.includes(row.format)||
    !Number.isSafeInteger(row.until_ms)||row.until_ms<=Date.now())return;
  return row;
}
export const createReader=verify=>({
  async fetch(request,env){
    try{
      const proof=await verify(request,env.PLAN_PHOTO_SECRET,path,16384);
      if(!proof||request.signal.aborted)return deny();
      let q;
      try{q=parse(proof.body);}catch{return deny();}
      if(!q||!active(proof.time))return deny();
      if(!env.PLAN_DB)return deny(503);
      const row=await authorize(env.PLAN_DB,q);
      if(!row||request.signal.aborted)return deny();
      const journal=proof.journalGeneration!==undefined;
      if(journal&&(row.gen!==proof.journalGeneration||!id(row.plan)))return deny();
      if(!active(proof.time))return deny();
      // This metadata never reaches a device. Vercel reads R2 using its own
      // account credentials, then checks the primary again before replying.
      return Response.json({...q,...(journal?{plan:row.plan}:{}),gen:row.gen,asset:row.asset,key:row.object_key,etag:row.etag,
        modified:row.modified,bytes:row.bytes,format:row.format,until:Math.min(row.until_ms,proof.expires??Infinity)},
        {headers:{...headers,'X-BT-Photo-Nonce':request.headers.get('x-bt-nonce')}});
    }catch{return deny(503);}
  },
});
export default createReader(signedBytes);
