// One primary snapshot for the catalog, file binding, pins, policy and the
// caller's review. No access decisions from KV or the client's local cache.
function projectionQuery(group){
  const mode=group?'variant.compare_mode':'?6';
  return `
SELECT ${group?'entry.key AS ordinal, variant.compare_mode AS mode,':''} g.site_name, g.ai, g.expected_plans, g.valid_until AS deadline,
       a.role, a.permissions, a.control, a.valid_until AS access_deadline,
       c.selection, c.candidate, c.prepared, r.review,
       CASE WHEN ${mode} THEN '[]' ELSE c.pins END AS pins,
       (SELECT json_group_array(json(x.entry)) FROM (
          SELECT CASE WHEN ${mode} THEN json_object('id',p.plan,
            'revision_number',json_extract(p.meta,'$.revision_number'),
            'file_type',json_extract(p.meta,'$.file_type')) ELSE p.meta END AS entry
          FROM bt_catalog p WHERE p.gen=g.gen ORDER BY p.menu_position,p.plan
       ) x) AS plans
FROM bt_generations g
JOIN bt_grants a ON a.gen=g.gen AND a.actor=?3
${group?'JOIN json_each(?4) entry ON 1 CROSS JOIN (SELECT 0 AS compare_mode UNION ALL SELECT 1) variant':''}
JOIN bt_catalog c ON c.gen=g.gen AND c.plan=${group?'entry.value':'?4'}
JOIN bt_review r ON r.gen=g.gen AND r.actor=a.actor AND r.plan=c.plan
WHERE g.org=?1 AND g.site=?2 AND g.state='active'
 AND g.valid_until>?5 AND a.valid_until>?5
 AND g.expected_plans=(SELECT count(*) FROM bt_review e WHERE e.gen=g.gen AND e.actor=a.actor)
${group?' AND g.gen=?6 ORDER BY entry.key,variant.compare_mode':''}`;
}
export const readSql=projectionQuery(false);
const groupSql=projectionQuery(true);

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const id = value => typeof value === 'string' && value.length > 0;
const safeRef = value => id(value) && !/[?#]/.test(value);
export async function readProjection(db, {actor,org,site,plan,compare}, now = Date.now(), generation) {
  if (![actor,org,site,plan].every(id) || typeof compare !== 'boolean' || !Number.isSafeInteger(now)) return null;
  const sql=db.withSession('first-primary');
  const args=[org,site,actor,plan,now,Number(compare)];
  if(generation!==undefined)args.push(generation);
  const row=await sql.prepare(readSql+(generation===undefined?'':' AND g.gen=?7')).bind(...args).first();
  return decodeProjection(row,{actor,org,site,plan,compare});
}

// Private publication scans only. Use the same SQL expressions and validator
// as one live read, but consume both views of each requested plan in a single
// primary snapshot. A partial, extra or unordered row aborts the entire scan.
export async function readProjectionGroup(db,{actor,org,site,plans,generation}){
  if(![actor,org,site,generation].every(id)||!Array.isArray(plans)||!plans.length||plans.length>8||
    !plans.every(id)||new Set(plans).size!==plans.length)return null;
  const ids=[...plans];
  const r=await db.withSession('first-primary').prepare(groupSql)
    .bind(org,site,actor,JSON.stringify(ids),Date.now(),generation).all();
  if(!r?.success||!Array.isArray(r.results)||r.results.length!==ids.length*2)return null;
  const group=[];
  for(let i=0;i<r.results.length;i++){
    const row=r.results[i],index=Math.floor(i/2);
    if(row?.ordinal!==index||row.mode!==i%2)return null;
    const query={actor,org,site,plan:ids[index],compare:!!row.mode};
    const value=decodeProjection(row,query);
    if(!value)return null;
    group.push({query,value});
  }
  return group;
}

function decodeProjection(row,{actor,org,site,plan,compare}){
  if (!row || !Number.isSafeInteger(row.deadline) || !Number.isSafeInteger(row.access_deadline) ||
      Math.min(row.deadline,row.access_deadline) <= Date.now()) return null;

  const sheet=JSON.parse(row.selection), plans=JSON.parse(row.plans), pins=JSON.parse(row.pins);
  const asset=JSON.parse(row.candidate), prepared=JSON.parse(row.prepared), review=JSON.parse(row.review);
  const permissions=JSON.parse(row.permissions), control=JSON.parse(row.control);
  if (!object(permissions) || Object.values(permissions).some(x => typeof x!=='boolean') ||
      typeof control?.enabled!=='boolean' || !['admin','super_admin','conducteur','chef_equipe'].includes(row.role) ||
      !Array.isArray(plans) || plans.length!==row.expected_plans || plans.length>500 ||
      !plans.every(p => id(p?.id) && ['pdf','image'].includes(p.file_type)) ||
      !Array.isArray(pins) || pins.length>500 || !pins.every(p => p?.plan_id===plan) ||
      sheet?.id!==plan || !safeRef(sheet.uri) ||
      !plans.some(p => p.id===plan && p.revision_number===sheet.revision_number)) return null;
  if (asset?.organization_id!==org || asset.resource_type!=='site_plans' || asset.resource_id!==plan ||
      asset.provider!=='r2' || !['ready','legacy'].includes(asset.status) || !id(asset.asset_id) ||
      !safeRef(asset.object_key) || (asset.legacy_url!=null && /[?#]/.test(asset.legacy_url)) ||
      prepared?.version!==2 || prepared.assetId!==asset.asset_id || !id(prepared.etag) ||
      prepared.manifest?.version!==2 ||
      (sheet.uri.startsWith('btmedia://') ? sheet.uri!=='btmedia://'+asset.asset_id :
       sheet.uri!==asset.legacy_url && sheet.uri.replace(/^\/?(photos|documents)\//i,'')!==asset.object_key)) return null;

  const ids=new Set(plans.map(p=>p.id));
  if (review?.asset!==asset.asset_id || review.page!==1 || !Array.isArray(review.examples) ||
      review.examples.length>512 || !review.examples.every(e=>ids.has(e?.source_plan) && id(e.source_asset)) ||
      !Array.isArray(review.references) || !review.references.every(r=>ids.has(r?.source_plan) && Array.isArray(r.features)) ||
      !Number.isSafeInteger(review.memory?.version) || review.memory.version<0 || review.memory.code ||
      !Array.isArray(review.memory.revisions)) return null;
  return {
    visible:{actor,org,site:compare ? {id:site} : {id:site,name:row.site_name},plan:sheet,plans,pins},
    service:{
      authority:{user_id:actor,organization_id:org,membership_status:'active',role:row.role,permissions_override:permissions},
      control,project:site,plan,uri:sheet.uri,uploaded_at:sheet.uploaded_at,revision_number:sheet.revision_number,
      candidates:[asset],enabled:row.ai===1,prepared,review:compare ? {...review,examples:[]} : review,
    },
  };
}

// Internal writer only. Reserve a generation BEFORE exporting its source.
// Invalidate even unfinished exports, never just the current generation.
// Keep writer exclusivity until the mutation and replacement seal finish.
export async function invalidateSite(db,org,site) {
  if (!id(org) || !id(site)) throw Error('SCOPE');
  const result=await db.prepare("UPDATE bt_generations SET state='blocked' WHERE org=? AND site=? AND state IN ('staging','active')")
    .bind(org,site).run();
  if (!result.success) throw Error('INVALIDATION');
  return result.meta.changes;
}
