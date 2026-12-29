// Separate internal Worker and secret. Scope, eligibility and all opaque
// revision tokens come from the publisher. Known IDs are hints, never ACLs.
import {signedBytes} from './plan-reader-v3.mjs';

const path='/private/plan-v3/sync';
const reportPath='/private/plan-v3/reserve-report';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const version=/^\d+\/\d+\/\(\d+,\d+\)$/;
const validId=s=>typeof s==='string' && s.length>0 && s.length<=255 && s.trim()===s &&
  !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(s);
const validRev=s=>typeof s==='string' && s.length<=64 && version.test(s);
const record=x=>x!==null && typeof x==='object' && !Array.isArray(x);
const text=new TextDecoder('utf-8',{fatal:true});
const reply=(status,data=null)=>new Response(data,{status,headers:{
  'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store',
  'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin',
}});
function input(bytes) {
  const raw=text.decode(bytes),x=JSON.parse(raw);
  if(!record(x)||JSON.stringify(x)!==raw||Object.keys(x).length!==5||
     typeof x.actor!=='string'||!uuid.test(x.actor)||typeof x.org!=='string'||!uuid.test(x.org)||
     !validId(x.site)||x.site==='*'||!['site_plans','reserves'].includes(x.kind)||
     !record(x.known)||Object.keys(x.known).length>2000||
     Object.entries(x.known).some(([k,v])=>!validId(k)||!validRev(v)))return;
  return x;
}

// The server supplies account permissions, never a row snapshot, file,
// project name or a recipient. Only an exact selection can be exported.
function reportInput(bytes) {
  const raw=text.decode(bytes),x=JSON.parse(raw);
  if(!record(x)||JSON.stringify(x)!==raw||Object.keys(x).length!==8||
     !['individual_reserve','global_reserves','csv_reserves'].includes(x.format)||
     typeof x.actor!=='string'||!uuid.test(x.actor)||typeof x.org!=='string'||!uuid.test(x.org)||
     !validId(x.site)||x.site==='*'||!['admin','conducteur','chef_equipe'].includes(x.role)||
     !record(x.permissions)||!Object.values(x.permissions).every(v=>typeof v==='boolean')||
     !(x.generation===null||(typeof x.generation==='string'&&uuid.test(x.generation)))||
     !Array.isArray(x.selection)||!x.selection.length||x.selection.length>2000||
     (x.format==='individual_reserve'&&x.selection.length!==1)||
     x.selection.some(e=>!Array.isArray(e)||e.length!==2||!validId(e[0])||!Number.isSafeInteger(e[1])||e[1]<1)||
     new Set(x.selection.map(e=>e[0])).size!==x.selection.length)return;
  return {actor:x.actor,org:x.org,site:x.site,kind:'reserves',known:{},report:x};
}

// Reduce data on the Worker before transport. Global and CSV exports
// never need photo references, history, comments, signatures or locations
// from the handset. Only the single sheet can request evidence.
const reportFields=['organization_id','chantier_id','id','version','archived_at','deleted_at',
  'title','description','building','zone','level','company','deadline','status','priority',
  'created_at','closed_at','closed_by','plan_id','plan_number','kind'];
function pick(item,keys) {
  if(!record(item))throw Error('REPORT_FIELD');
  const fields={};
  for(const key of keys){
    if(!Object.hasOwn(item,key))continue;
    const value=item[key];
    if(value!=null&&typeof value!=='string'&&typeof value!=='number')throw Error('REPORT_VALUE');
    fields[key]=value;
  }
  return fields;
}
function annotations(items) {
  return items?.map(a=>({
    ...pick(a,['tool','label','text','x','y','strokeWidth']),
    coordSpace:a.coordSpace==='image'?'image':undefined,
    color:typeof a.color==='string'&&/^#(?:[a-f0-9]{3}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(a.color)?a.color:undefined,
    points:a.points?.map(p=>pick(p,['x','y'])),
  }));
}
function reportRow(row,plans,sheet) {
  const item=pick(row,reportFields);
  if(row.companies!=null){
    if(!Array.isArray(row.companies)||!row.companies.every(x=>typeof x==='string'))throw Error('REPORT_COMPANIES');
    item.companies=row.companies;
  }
  // An older revision may have left the current menu. Keep the original
  // ID and pin, never relabel it with the name of the replacement drawing.
  const current=plans.get(row.plan_id);
  if(current)[item.plan_name,item.plan_revision]=current;
  if(sheet){
    item.history=row.history?.map(h=>pick(h,['createdAt','author','oldValue','newValue','action']));
    if(row.photo_uri!=null&&typeof row.photo_uri!=='string')throw Error('REPORT_PHOTO');
    item.photo_uri=row.photo_uri;
    item.photo_annotations=annotations(row.photo_annotations);
    // A cover mark has no reliable position on an arbitrary gallery image.
    if(item.photo_annotations?.length&&!item.photo_uri?.trim())throw Error('REPORT_COVER');
    // Match the gallery reader on older records. Project only the same
    // approved fields, regardless of which spelling carried the marks.
    item.photos=row.photos?.map(p=>({...pick(p,['uri','kind']),
      annotations:annotations(p.annotations??p.photo_annotations??p.photoAnnotations)}));
  }
  return item;
}

export function reportData({gen,deadline,site_name,role,permissions,expected_plans,catalog},control,items,report) {
  const grants=JSON.parse(permissions);
  if(!record(grants)||typeof gen!=='string'||!uuid.test(gen)||!validId(site_name)||role!==report.role||
     Object.keys(grants).length!==Object.keys(report.permissions).length||
     Object.entries(grants).some(([k,v])=>!Object.hasOwn(report.permissions,k)||report.permissions[k]!==v)||
     !(Object.hasOwn(grants,'canExport')?grants.canExport===true:role==='admin'||role==='conducteur')||
     control.enabled!==true||control.photos_private!==true||control.documents_private!==true||
     (control.details!=null&&!record(control.details))||
     !Number.isSafeInteger(control.details?.minimum_media_protocol??1)||
     (control.details?.minimum_media_protocol??1)<0||
     (report.generation!==null&&gen!==report.generation))return;
  const menu=JSON.parse(catalog);
  if(!Array.isArray(menu)||menu.length!==expected_plans)return;
  const plans=new Map();
  for(const [plan,name,revision] of menu){
    if(!validId(plan)||plans.has(plan)||(name!=null&&typeof name!=='string')||
       (revision!=null&&typeof revision!=='string'&&!Number.isSafeInteger(revision)))return;
    plans.set(plan,[name,revision==null?null:String(revision)]);
  }
  const rows=new Map(items.map(([id,,row])=>[id,row]));
  const selected=[];
  for(const [id,version] of report.selection) {
    const row=rows.get(id);
    if(!row||row.version!==version||row.archived_at!==null||row.deleted_at!==null)return;
    const sheet=report.format==='individual_reserve';
    // Site visibility authorizes the text. A sheet carrying evidence also
    // needs a current plan. Stop before extracting any media reference.
    if(sheet&&!plans.has(row.plan_id)&&(
      (row.photo_uri!=null&&row.photo_uri!=='')||
      [row.photos,row.photo_annotations].some(v=>v!=null&&(!Array.isArray(v)||v.length!==0))))return;
    if(report.generation===null)selected.push(reportRow(row,plans,sheet));
  }
  // The final confirmation carries no row bodies or media references.
  return {owner:report.actor,org:report.org,site:report.site,name:site_name,
    generation:gen,format:report.format,deadline,rows:selected};
}

// One snapshot across all pages. Never issue several eventually consistent
// queries or a delta based on a client-supplied generation or row list.
const sql=report=>`SELECT p.page,p.page_count,p.row_count,p.rows_json,g.gen,a.control,
            ${report?`g.site_name,a.role,a.permissions,g.expected_plans,
            CASE WHEN p.page=0 THEN (
              SELECT json_group_array(json_array(c.plan,json_extract(c.meta,'$.name'),
                coalesce(nullif(json_extract(c.meta,'$.revision_code'),''),json_extract(c.meta,'$.revision_number'))))
              FROM bt_catalog c JOIN bt_review r ON r.gen=c.gen AND r.plan=c.plan
              WHERE c.gen=g.gen AND r.actor=a.actor) END AS catalog,`:''}
            min(g.valid_until,a.valid_until) AS deadline
  FROM bt_generations g JOIN bt_grants a ON a.gen=g.gen
  JOIN bt_sync_pages p ON p.gen=g.gen AND p.actor=a.actor
  WHERE g.state='active' AND g.org=? AND g.site=? AND a.actor=? AND p.kind=?
    AND a.role IN ('admin','conducteur','chef_equipe')
    AND min(g.valid_until,a.valid_until)>?
    ${report?`AND NOT EXISTS(SELECT key FROM json_each(a.permissions) GROUP BY key HAVING count(*)>1)
      AND NOT EXISTS(SELECT key FROM json_each(a.control) GROUP BY key HAVING count(*)>1)
      AND NOT EXISTS(SELECT key FROM json_each(a.control,'$.details') GROUP BY key HAVING count(*)>1)`:''}
  ORDER BY p.page LIMIT 65`;
async function read(db,{org,site,actor,kind,known,report},expires=Infinity,required) {
  const session=db.withSession('first-primary');
  const {results:pages,success}=await session.prepare(sql(report)).bind(org,site,actor,kind,Date.now()).all();
  if(!success||!Array.isArray(pages)||!pages.length||pages.length>64)return;
  const {gen,deadline,row_count:count}=pages[0];
  if(required!==undefined&&(gen!==required||report||Object.keys(known).length!==0))return;
  if(!Number.isSafeInteger(count)||count<0||count>2000||!Number.isSafeInteger(deadline))return;
  const ids=new Set(),items=[];
  for(const [index,p] of pages.entries()) {
    if(p.page!==index||p.page_count!==pages.length||p.row_count!==count||
       p.gen!==gen||p.deadline!==deadline||p.rows_json.length>98304)return;
    const rows=JSON.parse(p.rows_json);
    if(!Array.isArray(rows)||(!rows.length&&pages.length!==1)||(report&&JSON.stringify(rows)!==p.rows_json))return;
    for(const entry of rows) {
      if(!Array.isArray(entry)||entry.length!==3||items.length>=count)return;
      const [id,rev,body]=entry;
      if(!validId(id)||ids.has(id)||!validRev(rev)||!record(body)||body.id!==id||
        body.organization_id!==org||body.chantier_id!==site)return;
      ids.add(id);
      items.push(Object.hasOwn(known,id)&&known[id]===rev?[id,rev,null]:entry);
    }
  }
  if(items.length!==count)return;
  const control=JSON.parse(pages[0].control);
  if(!record(control)||typeof control.enabled!=='boolean')return;
  const data=report?reportData({...pages[0],deadline:Math.min(deadline,expires)},control,items,report):{owner:actor,kind,org,count,items};
  if(!data)return;
  const output=JSON.stringify({control,data});
  if(new TextEncoder().encode(output).byteLength>4194304||deadline<=Date.now())return;
  return output;
}
export async function fullSyncProjection(db,{org,site,actor,kind},generation){
  if(typeof generation!=='string'||!uuid.test(generation))return;
  return read(db,{org,site,actor,kind,known:{}},Infinity,generation);
}
export const createReader=verify=>({
  async fetch(request,env) {
    try {
      const report=new URL(request.url).pathname===reportPath;
      const mac=await verify(request,env.PLAN_SYNC_SECRET,report?reportPath:path,270336);
      if(!mac)return reply(403);
      let fields;
      try{fields=report?reportInput(mac.body):input(mac.body);}catch{return reply(403);}
      if(!fields||Math.abs(Date.now()-Number(mac.time))>20000)return reply(403);
      if(!env.PLAN_DB)return reply(503);
      const payload=await read(env.PLAN_DB,fields,mac.expires,mac.journalGeneration);
      return payload?reply(200,payload):reply(403);
    }catch{return reply(503);}
  },
});
export default createReader(signedBytes);
