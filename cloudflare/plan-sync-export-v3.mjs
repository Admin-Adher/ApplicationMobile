// Server-only. Run once under the verified user's RLS in the publisher's
// repeatable-read transaction. The drawing catalog omits older revisions,
// unplaced pins and archived rows: it cannot establish mobile completeness.
import { Buffer } from 'node:buffer';

const kinds=['reserves','site_plans'];
const pageLimit=96*1024;
const check=(ok,code='SYNC_LIST')=>{if(!ok) throw Error(code);};
const id=x=>typeof x==='string' && x.length>0 && x.length<=255 && x.trim()===x &&
  x.isWellFormed() && !/[\x00-\x1f\x7f]/.test(x);
const uuid=x=>typeof x==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const revision=x=>typeof x==='string' && /^[0-9]{1,10}\/[0-9]{1,10}\/\([0-9]{1,10},[0-9]{1,5}\)$/.test(x);

// Both exact, empty-known RPC results and the independent RLS inventories
// belong to the same snapshot. Match the complete bodies, tuple tokens and
// PostgreSQL ordering, not just totals. Never silently filter another site.
// Check the size of the *next* known-token map with PostgreSQL's own measure.
const syncSql=`with snapshots as materialized (
    select public.mobile_sync_visible_v2('reserves',$1::uuid,$2::text,'{}'::jsonb) as reserves,
      public.mobile_sync_visible_v2('site_plans',$1::uuid,$2::text,'{}'::jsonb) as site_plans
    where current_user='authenticated' and auth.uid()=$1::uuid
      and public.auth_user_org()=$2::text::uuid
  )
  select s.reserves,s.site_plans,
    (select coalesce(jsonb_agg(jsonb_build_array(v.id,v.rev,v.body)
          order by v.created_at desc,v.id),'[]'::jsonb)=(s.reserves->'items')
        and coalesce(bool_and(v.site is not distinct from $3::text),true)
        and pg_column_size(coalesce(jsonb_object_agg(v.id,v.rev),'{}'::jsonb))<=262144
      from (select r.id::text id,r.created_at,r.chantier_id site,r as body,
          r.tableoid::text || '/' || r.xmin::text || '/' || r.ctid::text as rev
        from public.reserves r where r.organization_id::text=$2::text limit 2001) v
    ) as exact_reserves,
    (select coalesce(jsonb_agg(jsonb_build_array(v.id,v.rev,v.body)
          order by v.created_at desc,v.id),'[]'::jsonb)=(s.site_plans->'items')
        and coalesce(bool_and(v.site is not distinct from $3::text),true)
        and pg_column_size(coalesce(jsonb_object_agg(v.id,v.rev),'{}'::jsonb))<=262144
      from (select p.id::text id,p.created_at,p.chantier_id site,p as body,
          p.tableoid::text || '/' || p.xmin::text || '/' || p.ctid::text as rev
        from public.site_plans p where p.organization_id::text=$2::text limit 2001) v
    ) as exact_site_plans
  from snapshots s`;

export async function readMobileSnapshots(conn,{actor,org,site}) {
  check(uuid(actor) && uuid(org) && id(site) && site!=='*','SYNC_SCOPE');
  const {rows}=await conn.query(syncSql,[actor,org,site]);
  const result=rows[0];
  check(rows.length===1 && result?.exact_reserves===true && result.exact_site_plans===true,'SYNC_INVENTORY');
  return {reserves:result.reserves,site_plans:result.site_plans};
}

// The trusted publisher calls this only after checking BOTH visible plan
// modes and copying the returned JSON. The generation is bound by put().
// Each page contains the original, ordered triples, never deltas or tokens
// from the request. Terminal metadata is repeated even for an empty list.
export function mobilePages(lists,{actor,org,site,control}) {
  check(typeof control?.enabled==='boolean','SYNC_SCOPE');
  check(uuid(actor) && uuid(org) && id(site) && site!=='*','SYNC_SCOPE');
  check(lists && Object.keys(lists).length===2 && kinds.every(k=>Object.hasOwn(lists,k)));
  const pages=[];
  for(const kind of kinds) {
    const data=lists[kind];
    check(data && data.kind===kind && data.owner===actor && data.org===org &&
      Object.keys(data).length===5 && Array.isArray(data.items) &&
      data.count===data.items.length && data.count<=2000,'SYNC_SCOPE');
    // The signed Worker bounds the complete cold reply, including its
    // policy envelope, and the next request containing all known tokens.
    const known=Object.create(null),parts=[];
    // A flat jsonb object uses two 4-byte headers and two JEntries per
    // pair of strings. Also enforce the exact database-side limit above.
    let buffer=[],bytes=2,knownBytes=8;
    for(const item of data.items) {
      check(Array.isArray(item) && item.length===3);
      const [key,rev,body]=item;
      check(id(key) && !Object.hasOwn(known,key) && revision(rev) && body?.id===key &&
        body.organization_id===org && body.chantier_id===site,'SYNC_ROW');
      known[key]=rev;
      const row=JSON.stringify(item),size=Buffer.byteLength(row);
      knownBytes+=8+Buffer.byteLength(key)+Buffer.byteLength(rev);
      check(size+2<=pageLimit && knownBytes<=262144,'SYNC_SIZE');
      if(bytes+size+(buffer.length?1:0)>pageLimit) {
        parts.push('['+buffer.join(',')+']');
        buffer=[];
        bytes=2;
      }
      bytes+=size+(buffer.length?1:0);
      buffer.push(row);
    }
    parts.push('['+buffer.join(',')+']');
    check(parts.length<=64 && Buffer.byteLength(JSON.stringify({control,data}))<=4194304 &&
      Buffer.byteLength(JSON.stringify({actor,org,site,kind,known}))<=270336,'SYNC_SIZE');
    parts.forEach((rows,page)=>pages.push({kind,page,rows,pageCount:parts.length,rowCount:data.count}));
  }
  return pages;
}
