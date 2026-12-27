// Separate internal Worker and secret. Scope, eligibility and all opaque
// revision tokens come from the publisher. Known IDs are hints, never ACLs.
import {signedBytes} from './plan-reader-v3.mjs';

const path='/private/plan-v3/sync';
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

// One snapshot across all pages. Never issue several eventually consistent
// queries or a delta based on a client-supplied generation or row list.
const sql=`SELECT p.page,p.page_count,p.row_count,p.rows_json,g.gen,a.control,
            min(g.valid_until,a.valid_until) AS deadline
  FROM bt_generations g JOIN bt_grants a ON a.gen=g.gen
  JOIN bt_sync_pages p ON p.gen=g.gen AND p.actor=a.actor
  WHERE g.state='active' AND g.org=? AND g.site=? AND a.actor=? AND p.kind=?
    AND a.role IN ('admin','conducteur','chef_equipe')
    AND min(g.valid_until,a.valid_until)>?
  ORDER BY p.page LIMIT 65`;
async function read(db,{org,site,actor,kind,known}) {
  const session=db.withSession('first-primary');
  const {results:pages,success}=await session.prepare(sql).bind(org,site,actor,kind,Date.now()).all();
  if(!success||!Array.isArray(pages)||!pages.length||pages.length>64)return;
  const {gen,deadline,row_count:count}=pages[0];
  if(!Number.isSafeInteger(count)||count<0||count>2000||!Number.isSafeInteger(deadline))return;
  const ids=new Set(),items=[];
  for(const [index,p] of pages.entries()) {
    if(p.page!==index||p.page_count!==pages.length||p.row_count!==count||
       p.gen!==gen||p.deadline!==deadline||p.rows_json.length>98304)return;
    const rows=JSON.parse(p.rows_json);
    if(!Array.isArray(rows)||(!rows.length&&pages.length!==1))return;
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
  const output=JSON.stringify({control,data:{owner:actor,kind,org,count,items}});
  if(new TextEncoder().encode(output).byteLength>4194304||deadline<=Date.now())return;
  return output;
}
export default {
  async fetch(request,env) {
    try {
      const mac=await signedBytes(request,env.PLAN_SYNC_SECRET,path,270336);
      if(!mac)return reply(403);
      let fields;
      try{fields=input(mac.body);}catch{return reply(403);}
      if(!fields||Math.abs(Date.now()-Number(mac.time))>20000)return reply(403);
      if(!env.PLAN_DB)return reply(503);
      const payload=await read(env.PLAN_DB,fields);
      return payload?reply(200,payload):reply(403);
    }catch{return reply(503);}
  },
};
