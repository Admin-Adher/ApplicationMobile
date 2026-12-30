// Separate private Worker. The upstream server authenticates the live session,
// enforces client policy and signs the approved R2 candidates. Never cache an
// authorization or sign an object key supplied by the requester.
import {signedBytes} from './plan-reader-v3.mjs';

const path='/private/plan-v3/media';
const encoder=new TextEncoder();
const uuid=s=>typeof s==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
const object=x=>!!x && typeof x==='object' && !Array.isArray(x);
const text=(s,n)=>typeof s==='string' && s.length>0 && s.length<=n && s.trim()===s &&
  !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(s);
const id=s=>text(s,255) && s!=='*';
const ref=s=>text(s,4096) && !/[?#]/.test(s);
const fresh=time=>Math.abs(Date.now()-Number(time))<=20000;
const reply=(status,body=null)=>new Response(body,{status,headers:{
  'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store',
  'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin',
}});

function parse(bytes) {
  const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const {actor,org,site,plans}=JSON.parse(raw);
  if(!uuid(actor)||!uuid(org)||!id(site)||!Array.isArray(plans)||!plans.length||plans.length>100)return;
  const ids=new Set();
  for(const entry of plans) {
    if(!object(entry)||!id(entry.id)||ids.has(entry.id)||!ref(entry.ref))return;
    ids.add(entry.id);
  }
  // Rebuild every object to reject extra fields, duplicate keys and alternate
  // encodings at both levels, even when JSON.parse discarded the first key.
  const input={actor,org,site,plans:plans.map(({id,ref})=>({id,ref}))};
  if(JSON.stringify(input)===raw)return input;
}

// Publishing clips bt_grants.valid_until to the verified account/session
// expiry. The generation may expire sooner. Check the full grant and menu in
// the same primary snapshot as all requested revisions. Only scalar evidence
// and the signing candidates leave D1, never pins, reviews or prepared files.
const sql=`
WITH authority AS MATERIALIZED (
  SELECT g.gen,g.org,g.expected_plans,a.actor,a.role,a.control,a.permissions,min(g.valid_until,a.valid_until) AS deadline
  FROM bt_generations g JOIN bt_grants a ON a.gen=g.gen
  WHERE g.state='active' AND g.org=? AND g.site=? AND a.actor=?
    AND a.role IN ('admin','conducteur','chef_equipe')
    AND min(g.valid_until,a.valid_until)>?
    AND g.expected_plans BETWEEN 1 AND 500
    AND g.expected_plans=(SELECT count(*) FROM bt_review r WHERE r.gen=g.gen AND r.actor=a.actor)
    AND json_type(a.permissions)='object'
    AND NOT EXISTS(SELECT 1 FROM json_each(a.permissions) WHERE type NOT IN ('true','false'))
    AND length(CAST(a.control AS BLOB))<=16384
    AND NOT EXISTS(SELECT key FROM json_each(a.control) GROUP BY key HAVING count(*)>1)
), menu AS MATERIALIZED (
  SELECT c.plan,json_extract(c.selection,'$.uri') AS uri,json_extract(c.candidate,'$.asset_id') AS asset,
    json_extract(c.candidate,'$.object_key') AS object_key,json_extract(c.candidate,'$.bucket') AS bucket,
    json_extract(c.prepared,'$.etag') AS etag
  FROM authority a JOIN bt_catalog c ON c.gen=a.gen
  WHERE length(c.plan)>0 AND json_extract(c.meta,'$.id') IS c.plan
    AND json_extract(c.meta,'$.file_type') IN ('pdf','image')
    AND json_type(c.candidate,'$.asset_id')='text' AND length(json_extract(c.candidate,'$.asset_id'))>0
    AND json_extract(c.candidate,'$.organization_id') IS a.org
    AND json_extract(c.candidate,'$.resource_type')='site_plans'
    AND json_extract(c.candidate,'$.resource_id') IS c.plan
    AND json_extract(c.candidate,'$.provider')='r2' AND json_extract(c.candidate,'$.status') IN ('ready','legacy')
  LIMIT 501
), requested AS (
  SELECT key AS pos,json_extract(value,'$.id') AS plan,json_extract(value,'$.ref') AS uri FROM json_each(?)
)
SELECT q.pos,a.role,a.deadline,CASE WHEN q.pos=0 THEN a.control END AS control,
  a.gen AS generation,CASE WHEN q.pos=0 THEN a.permissions END AS permissions,
  c.plan,m.uri,c.candidate,m.etag,
  json_extract(c.selection,'$.uploaded_at') uploaded,json_extract(c.selection,'$.revision_number') revision,json_extract(c.prepared,'$.manifest.binding') AS binding
FROM authority a JOIN requested q JOIN menu m ON m.plan=q.plan AND m.uri=q.uri
JOIN bt_catalog c ON c.gen=a.gen AND c.plan=q.plan
JOIN bt_review r ON r.gen=c.gen AND r.actor=a.actor AND r.plan=c.plan
WHERE a.expected_plans=(SELECT count(*) FROM menu)
  AND a.expected_plans=(SELECT count(DISTINCT asset) FROM menu)
  AND NOT EXISTS(SELECT 1 FROM menu other WHERE other.uri=m.uri AND
    (other.bucket IS NOT m.bucket OR other.object_key IS NOT m.object_key OR other.etag IS NOT m.etag))
  AND json_extract(c.meta,'$.file_type')='pdf'
  AND json_extract(c.selection,'$.id') IS c.plan
  AND json_type(c.selection,'$.uploaded_at')='text' AND length(json_extract(c.selection,'$.uploaded_at'))>0
  AND json_type(c.selection,'$.revision_number') IN ('integer','null')
  AND json_type(c.meta,'$.revision_number') IS json_type(c.selection,'$.revision_number')
  AND json_extract(c.meta,'$.revision_number') IS json_extract(c.selection,'$.revision_number')
  AND NOT EXISTS(SELECT key FROM json_each(c.meta) GROUP BY key HAVING count(*)>1)
  AND NOT EXISTS(SELECT key FROM json_each(c.selection) GROUP BY key HAVING count(*)>1)
  AND NOT EXISTS(SELECT key FROM json_each(c.prepared) GROUP BY key HAVING count(*)>1)
  AND NOT EXISTS(SELECT key FROM json_each(c.prepared,'$.manifest') GROUP BY key HAVING count(*)>1)
  AND NOT EXISTS(SELECT key FROM json_each(r.review) GROUP BY key HAVING count(*)>1)
  AND NOT EXISTS(SELECT key FROM json_each(r.review,'$.memory') GROUP BY key HAVING count(*)>1)
  AND length(CAST(c.candidate AS BLOB))<=24576 AND (SELECT count(*) FROM json_each(c.candidate))=9
  AND json_extract(c.prepared,'$.version')=2 AND json_extract(c.prepared,'$.assetId') IS m.asset
  AND json_extract(c.prepared,'$.manifest.version')=2 AND length(m.etag) BETWEEN 1 AND 1024
  AND length(json_extract(c.prepared,'$.manifest.binding'))=64
  AND json_type(c.pins)='array' AND json_array_length(c.pins)<=500
  AND NOT EXISTS(SELECT 1 FROM json_each(c.pins) p WHERE p.type IS NOT 'object'
    OR json_extract(p.value,'$.plan_id') IS NOT c.plan)
  AND json_extract(r.review,'$.asset') IS m.asset
  AND json_type(r.review,'$.page')='integer' AND json_extract(r.review,'$.page')=1
  AND json_type(r.review,'$.memory.version')='integer'
  AND json_extract(r.review,'$.memory.version') BETWEEN 0 AND 9007199254740991
  AND coalesce(json_extract(r.review,'$.memory.code'),'') IN ('',0)
  AND json_type(r.review,'$.memory.revisions')='array'
  AND json_type(r.review,'$.examples')='array' AND json_array_length(r.review,'$.examples')<=512
  AND NOT EXISTS(SELECT 1 FROM json_each(r.review,'$.examples') e
    LEFT JOIN menu src ON src.plan=json_extract(e.value,'$.source_plan')
    WHERE e.type IS NOT 'object' OR src.plan IS NULL OR src.asset IS NOT json_extract(e.value,'$.source_asset'))
  AND json_type(r.review,'$.references')='array'
  AND NOT EXISTS(SELECT 1 FROM json_each(r.review,'$.references') f
    LEFT JOIN menu src ON src.plan=json_extract(f.value,'$.source_plan')
    WHERE f.type IS NOT 'object' OR src.plan IS NULL OR json_type(f.value,'$.features') IS NOT 'array'
      OR coalesce(json_extract(f.value,'$.source_asset'),src.asset) IS NOT src.asset)
ORDER BY q.pos LIMIT 101`;

const fields=['asset_id','organization_id','provider','bucket','object_key','status','legacy_url','resource_type','resource_id'];
async function bound(row,org,site) {
  const c=JSON.parse(row.candidate);
  if(!object(c)||Object.keys(c).length!==fields.length||!fields.every(key=>Object.hasOwn(c,key))||
     !uuid(c.asset_id)||c.organization_id!==org||c.resource_type!=='site_plans'||c.resource_id!==row.plan||
     c.provider!=='r2'||c.bucket!=='documents'||!['ready','legacy'].includes(c.status)||
     !ref(c.object_key)||/(?:^|\/)\.{1,2}(?:\/|$)|\\/.test(c.object_key)||
     (c.legacy_url!==null&&!ref(c.legacy_url))||!text(row.etag,1024))return;
  if(row.uri.startsWith('btmedia://') ? row.uri!=='btmedia://'+c.asset_id :
    row.uri!==c.legacy_url && row.uri.replace(/^\/?(photos|documents)\//i,'')!==c.object_key)return;
  const value=JSON.stringify([2,org,site,row.plan,c.asset_id,row.etag,1]);
  const digest=await crypto.subtle.digest('SHA-256',encoder.encode(value));
  const binding=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  if(binding===row.binding)return c;
}

async function read(db,{actor,org,site,plans},expires=Infinity,pin=false,generation) {
  const result=await db.withSession('first-primary').prepare(sql)
    .bind(org,site,actor,Date.now(),JSON.stringify(plans)).all();
  if(!result?.success||!Array.isArray(result.results))throw Error('D1');
  const rows=result.results;
  if(rows.length!==plans.length)return;
  const {role,deadline:validUntil}=rows[0],control=JSON.parse(rows[0].control);
  if(!Number.isSafeInteger(validUntil)||validUntil<=Date.now()||!object(control)||
     control.enabled!==true||control.documents_private!==true||control.photos_private!==true)return;
  const assets=[];
  for(const [pos,row] of rows.entries()) {
    if(generation!==undefined&&(!pin||row.generation!==generation))return;
    const {id,ref}=plans[pos];
    if(row.pos!==pos||row.plan!==id||row.uri!==ref||row.role!==role||row.deadline!==validUntil)return;
    const candidate=await bound(row,org,site);
    if(!candidate)return;
    if(pin){
      const value=JSON.stringify([1,row.binding,row.uploaded,row.revision]);
      const digest=await crypto.subtle.digest('SHA-256',encoder.encode(value));
      const revision=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
      assets.push({id,ref,candidate,revision});
    }else assets.push({id,ref,candidate});
  }
  const journal=generation===undefined?{}:{generation,grantUntil:validUntil,permissions:JSON.parse(rows[0].permissions)};
  const output=JSON.stringify({actor,org,site,role,control,validUntil:Math.min(validUntil,expires),assets,...journal});
  if(encoder.encode(output).byteLength<=1048576 && validUntil>Date.now())return output;
}

export const createReader=verify=>({
  async fetch(request,env) {
    try {
      const proof=await verify(request,env.PLAN_MEDIA_SECRET,path,65536);
      if(!proof)return reply(403);
      let input;
      try {input=parse(proof.body);} catch {return reply(403);}
      if(!input||!fresh(proof.time))return reply(403);
      if(!env.PLAN_DB)return reply(503);
      const output=await read(env.PLAN_DB,input,proof.expires,
        env.PLAN_PDF_EU_MODE==='active'||env.PLAN_PDF_EU_MODE==='inventory-v1',proof.journalGeneration);
      return output&&fresh(proof.time)?reply(200,output):reply(403);
    } catch {return reply(503);}
  },
});
export default createReader(signedBytes);
