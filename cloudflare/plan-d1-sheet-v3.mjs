// Internal writer only. The caller verifies the exact live actor, effective
// permissions and external writer/media exclusion before acquiring the claim.
// The sealed company/lot catalogue and media bindings must remain fenced.
import {businessTimestamp} from './plan-journal-time-v3.mjs';
import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {isDeepStrictEqual as same} from 'node:util';
import {fitsMobileRow} from './plan-d1-capacity-v3.mjs';

const id=(s,n=255)=>typeof s==='string' && s.length>0 && s.length<=n && s.trim()===s &&
  !/[\x00-\x1f\x7f]/.test(s) && s.isWellFormed();
const uuid=s=>id(s,36) && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
const obj=x=>x!==null && typeof x==='object' && Object.getPrototypeOf(x)===Object.prototype;
const fields=(x,keys)=>obj(x) && Object.keys(x).every(k=>keys.includes(k));
const range=(n,min,max)=>Number.isFinite(n) && n>=min && n<=max;
const array=(x,n)=>Array.isArray(x) && x.length<=n;
const size=x=>Buffer.byteLength(JSON.stringify(x));
const digest=x=>createHash('sha256').update(x).digest('hex');
const key=(plan,source)=>JSON.stringify([plan,source]);
const tag=(kind,ref,body)=>({kind,ref,body});
const planTag=p=>tag('plan',p.id,p);
const progressTag=p=>tag('progress',key(p.plan_id,p.source_ref),p);
const operationTag=o=>tag('operation',o.id,o);
const isActive=p=>p && p.deleted_at===null && p.file_deleted_at===null && p.replaced_by_plan_id===null &&
  p.is_latest_revision!==false && ['pdf','image'].includes(p.file_type) && id(p.uri,4096) && !/[?#]/.test(p.uri);
function check(ok,code='INPUT') {if(!ok) throw Error(code);}

function scope(claim,read=false,expires) {
  const {org,site,nonce,operation,validUntil}=claim??{};
  check(uuid(org)&&id(site)&&site!=='*'&&id(nonce,32)&&/^[a-f0-9]{32}$/.test(nonce)&&
    (operation==='mutate'||(read&&operation==='publish')),'SCOPE');
  const limits=[validUntil,expires].filter(v=>v!==undefined);
  check(limits.every(v=>Number.isSafeInteger(v)&&v>Date.now()),'FENCE');
  return {org,site,nonce,operation,deadline:limits.length?Math.min(...limits):null};
}
async function head(db,c) {
  const h=await db.prepare(`SELECT j.revision,j.sealed,j.nonce FROM bt_plan_writers w
    LEFT JOIN bt_sheet_commits j ON j.org=w.org AND j.site=w.site
    WHERE w.org=? AND w.site=? AND w.nonce=? AND w.operation=? AND w.status='held'
      AND (w.operation='publish' OR EXISTS(SELECT 1 FROM bt_journal_fenced f WHERE f.nonce=w.nonce))
    ORDER BY j.revision DESC LIMIT 1`).bind(c.org,c.site,c.nonce,c.operation).first();
  check(h && (h.revision===null || h.sealed===1) && (c.deadline===null || c.deadline>Date.now()),'FENCE');
  return h;
}

// Split a large document on bytes. An individual progress document may
// exceed the D1 row limit. Do not fetch it using an unbounded JSON aggregate.
function pages(documents) {
  const parts=[];
  for(const {kind,ref,body} of documents) {
    const bytes=Buffer.from(JSON.stringify(body)),sha=digest(bytes);
    const stride=49152,n=Math.ceil(bytes.length/stride);
    check(n>0&&n<=256,'CAPACITY');
    for(let i=0;i<n;i++)
      parts.push([kind,ref,i,n,sha,bytes.subarray(i*stride,(i+1)*stride).toString('base64')]);
  }
  return parts;
}
async function commit(db,c,revision,documents,value) {
  const {nonce,org,site,deadline}=c;
  check(Number.isSafeInteger(revision)&&revision>=0,'REVISION');
  const parts=pages(documents);
  const batch=[db.prepare(`INSERT INTO bt_sheet_commits
    (nonce,org,site,revision,documents,pages,deadline,result) VALUES(?,?,?,?,?,?,?,?)`)
    .bind(nonce,org,site,revision,documents.length,parts.length,deadline,JSON.stringify(value))];
  const sql=`INSERT INTO bt_sheet_parts(org,site,revision,kind,ref,part,parts,digest,payload)
    SELECT ?,?,?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),
      json_extract(value,'$[3]'),json_extract(value,'$[4]'),json_extract(value,'$[5]') FROM json_each(?)`;
  let chunk=[],length=2;
  const flush=()=>batch.push(db.prepare(sql).bind(org,site,revision,'['+chunk.join(',')+']'));
  for(const p of parts) {
    const raw=JSON.stringify(p),n=Buffer.byteLength(raw)+1;
    check(n<=98302,'CAPACITY');
    if(length+n>98304) {flush();chunk=[];length=2;}
    chunk.push(raw);length+=n;
  }
  if(chunk.length) flush();
  batch.push(db.prepare('UPDATE bt_sheet_commits SET sealed=1 WHERE nonce=?').bind(nonce));
  check(deadline===null||deadline>Date.now(),'FENCE');
  const ack=await db.batch(batch);
  check(ack?.length===batch.length&&ack.every(a=>a?.success===true),'COMMIT_UNKNOWN');
  const seen=await head(db,c);
  check(seen.nonce===nonce&&seen.revision===revision,'COMMIT_UNKNOWN');
  return {committed:true,nonce,value};
}
// Shared by the held reader and the offline restoration verifier.
export function decodeSheetBody(parts) {
  const first=parts[0];
  check(Number.isSafeInteger(first?.parts)&&range(first.parts,1,256)&&parts.length===first.parts,'SNAPSHOT');
  const data=parts.map((row,j)=>{
    check(row.part===j&&row.ref===first.ref&&row.parts===first.parts&&row.digest===first.digest,'SNAPSHOT');
    const bytes=Buffer.from(row.payload,'base64');
    check(bytes.toString('base64')===row.payload,'SNAPSHOT');
    return bytes;
  });
  const raw=Buffer.concat(data);
  check(digest(raw)===first.digest,'SNAPSHOT');
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
}
// The live journal path accepts a single bounded document only. Slice on
// the same byte boundaries as pages(), require all parts of one sealed
// revision and refuse alternative encodings, including JSON duplicate keys.
export async function boundedSheetRow(d,c,kind,ref){
  check(['scope','plan','progress'].includes(kind)&&id(ref,9000),'SCOPE');
  const r=await d.prepare(`SELECT p.ref,p.part,p.parts,
    CASE WHEN length(CAST(p.digest AS BLOB))=64 THEN p.digest END AS digest,
    CASE WHEN length(CAST(p.payload AS BLOB)) BETWEEN 4 AND 65536 THEN p.payload END AS payload,
    EXISTS(SELECT 1 FROM bt_sheet_commits j WHERE j.org=p.org AND j.site=p.site
      AND j.revision=p.revision AND j.sealed=1) AS sealed
    FROM bt_sheet_parts p WHERE p.org=? AND p.site=? AND p.kind=? AND p.ref=?
    AND p.revision=(SELECT max(q.revision) FROM bt_sheet_parts q WHERE q.org=p.org AND
      q.site=p.site AND q.kind=p.kind AND q.ref=p.ref) ORDER BY p.part LIMIT 81`)
    .bind(c.org,c.site,kind,ref).all();
  check(r?.success===true&&array(r.results,80),'SNAPSHOT');
  const rows=r.results;
  if(!rows.length&&kind==='progress')return null;
  check(rows.length&&rows.every((x,i)=>x.sealed===1&&x.ref===ref&&typeof x.payload==='string'&&
    x.payload.length<=65536&&x.payload.length>0&&
    (i===rows.length-1||x.payload.length===65536&&!x.payload.includes('='))),'SNAPSHOT');
  const value=decodeSheetBody(rows);
  check(obj(value)&&digest(JSON.stringify(value))===rows[0].digest,'SNAPSHOT');
  return value;
}

async function read(db,c,kind,ref) {
  const query=`SELECT ref,part,parts,digest,payload FROM bt_sheet_parts p
    WHERE p.org=? AND p.site=? AND p.kind=?`+(ref===undefined?'':' AND p.ref=?')+`
      AND p.revision=(SELECT max(q.revision) FROM bt_sheet_parts q WHERE q.org=p.org AND
        q.site=p.site AND q.kind=p.kind AND q.ref=p.ref) ORDER BY ref,part`;
  const r=await db.prepare(query).bind(c.org,c.site,kind,...(ref===undefined?[]:[ref])).all();
  check(r?.success && Array.isArray(r.results),'SNAPSHOT');
  const rows=[];
  for(let i=0;i<r.results.length;) {
    const end=i+r.results[i].parts;
    rows.push(decodeSheetBody(r.results.slice(i,end)));
    i=end;
  }
  return ref===undefined?rows:rows[0];
}

// The site hierarchy is optional on older exports. Never infer it from
// labels on a pin. Count every level from the same frozen source snapshot.
export function reserveLocations({site,expected}) {
  // Legacy site records store the hierarchy as JSON in a text column.
  // Decode exactly once. A missing or malformed array cannot imply no levels.
  let buildings=site?.buildings;
  if(typeof buildings==='string'){
    check(Buffer.byteLength(buildings)<=1048576,'INVENTORY');
    try{buildings=JSON.parse(buildings);}catch{throw Error('INVENTORY');}
    check(Array.isArray(buildings),'INVENTORY');
  }
  if(buildings==null&&expected?.buildings==null&&expected?.levels==null)return [];
  check(Array.isArray(buildings)&&buildings.length===expected?.buildings,'INVENTORY');
  const atSite=row=>(row.organization_id==null||row.organization_id===site.organization_id)&&
    (row.chantier_id==null||row.chantier_id===site.id);
  const keys=new Set();
  let count=0;
  const ordered=buildings.map(b=>{
    check(obj(b)&&atSite(b)&&id(b.id)&&b.id!=='*'&&id(b.name)&&b.deleted_at==null&&
      !keys.has(b.id)&&Array.isArray(b.levels),'INVENTORY');
    keys.add(b.id);
    const levels=new Set();
    return {id:b.id,name:b.name,levels:b.levels.map(l=>{
      check(obj(l)&&atSite(l)&&(l.building_id==null||l.building_id===b.id)&&
        id(l.id)&&l.id!=='*'&&id(l.name)&&l.deleted_at==null&&!levels.has(l.id),'INVENTORY');
      levels.add(l.id);
      count++;
      return {id:l.id,name:l.name};
    })};
  });
  check(count===expected.levels,'INVENTORY');
  return ordered;
}

// The operator may preserve an empty drawing with retired identifiers.
// This does not amend the site hierarchy, relabel the plan or extend grants.
// Resolve the exact exception set both on the transfer and before import.
export function readOnlyLocationPlans(sheets,reserves,locations) {
  const buildings=new Map(locations.map(b=>[b.id,new Set(b.levels.map(l=>l.id))]));
  const knownLevels=new Set(locations.flatMap(b=>b.levels.map(l=>l.id)));
  const current=r=>(r.building_id==null||buildings.has(r.building_id))&&
    (r.level_id==null||buildings.get(r.building_id)?.has(r.level_id));
  const present=Object.hasOwn(sheets,'readOnlyLocations');
  const list=present?sheets.readOnlyLocations:[];
  check(array(list,500)&&(!present||list.length>0),'INVENTORY');
  const approved=new Map();
  for(const entry of list){
    check(fields(entry,['plan','building','level'])&&Object.keys(entry).length===3&&
      id(entry.plan)&&entry.plan!=='*'&&!approved.has(entry.plan)&&
      [entry.building,entry.level].every(k=>k===null||(id(k)&&k!=='*')),'INVENTORY');
    approved.set(entry.plan,entry);
  }
  const locked=new Set();
  for(const p of sheets.plans) {
    if(current(p))continue;
    const entry=approved.get(p.id);
    // A real level belonging to another building means a conflict.
    check(entry&&isActive(p)&&entry.building===(p.building_id??null)&&entry.level===(p.level_id??null)&&
      !knownLevels.has(entry.level)&&!locked.has(p.id),'INVENTORY');
    locked.add(p.id);
  }
  check(approved.size===locked.size,'INVENTORY');
  for(const row of reserves.reserves)check(current(row)&&!locked.has(row.plan_id),'INVENTORY');
  for(const row of reserves.assignments)check(!locked.has(row.plan),'INVENTORY');
  for(const row of [...sheets.progress,...sheets.operations])check(!locked.has(row.plan_id),'INVENTORY');
  return locked;
}

// The mobile client uses the built-in catalogue only when there are no
// tenant lots. An empty filtered list alone is not evidence. Require the
// operator's independent, organization-wide count and explicit opt-in.
// Keep these non-owned references out of the source record counts.
export function standardLotIds(inventory) {
  const {expected,lots}=inventory;
  if(!Object.hasOwn(expected??{},'standardLots'))return [];
  check(expected.standardLots===17 && expected.organizationLots===0 &&
    expected.lots===0 && Array.isArray(lots) && lots.length===0,'INVENTORY');
  return Array.from({length:17},(_,i)=>'lot-'+String(i).padStart(2,'0'));
}

// The trusted exporter supplies independent counts and complete site_plans,
// progress, operation IDs and current R2 registry links from one snapshot.
// Keep no access tokens, signed URLs, service keys or session IDs in D1.
export async function seedSheetsD1(db,claim,inventory) {
  const c=scope(claim),session=db.withSession('first-primary');
  const data=structuredClone(inventory);
  const {site,plans,progress,operations,companies,lots,assets,links}=data;
  check(['plans','progress','operations','companies','lots','assets','links']
    .every(k=>Array.isArray(data[k])&&data[k].length===data.expected?.[k]),'INVENTORY');
  check(site?.id===c.site&&site.organization_id===c.org&&site.deleted_at===null&&
    (site.company_ids===null||Array.isArray(site.company_ids))&&plans.length,'INVENTORY');
  const tenant=items=>{
    const out=new Map();
    for(const item of items) {
      check(id(item.id)&&item.organization_id===c.org&&!out.has(item.id),'INVENTORY');
      out.set(item.id,item);
    }
    return out;
  };
  const registry=tenant(assets),catalog=tenant(plans),firms=tenant(companies);
  const companyIds=site.company_ids??[],allowed=[],pairs=[];
  const buildings=reserveLocations(data);
  const firmNames=companies.filter(f=>f.deleted_at==null&&id(f.name)).map(f=>[f.id,f.name]);
  const deletedLots=lots.filter(l=>l.deleted_at!=null).map(l=>l.id);
  check(companyIds.every(x=>firms.has(x)),'INVENTORY');
  for(const p of plans) check(p.chantier_id===c.site,'INVENTORY');
  for(const lot of tenant(lots).values()) {
    check((lot.company_id===null||firms.has(lot.company_id)) &&
      (lot.chantier_id===null||lot.chantier_id===c.site),'INVENTORY');
    pairs.push([lot.id,lot.company_id]);
  }
  for(const key of standardLotIds(data))pairs.push([key,null]);
  for(const link of links) {
    const asset=registry.get(link.asset_id),p=catalog.get(link.resource_id);
    check(p&&asset&&link.resource_type==='site_plans'&&link.organization_id===c.org,'INVENTORY');
    if(!isActive(p)||asset.provider!=='r2'||!['ready','legacy'].includes(asset.status)||
      asset.deleted_at!==null||!id(asset.object_key,4096)||/[?#]/.test(asset.object_key)) continue;
    const matches=p.uri.startsWith('btmedia://') ? uuid(asset.id)&&p.uri==='btmedia://'+asset.id :
      p.uri===asset.legacy_url||p.uri.replace(/^\/?(photos|documents)\//i,'')===asset.object_key;
    if(matches) {check(!allowed.includes(p.id),'INVENTORY');allowed.push(p.id);}
  }
  const readOnly=(data.readOnlyLocations??[]).map(entry=>entry.plan);
  for(const plan of readOnly){
    const index=allowed.indexOf(plan);
    check(index>=0,'INVENTORY');
    allowed.splice(index,1);
  }
  const sources=new Set();
  for(const p of progress) {
    const ref=key(p.plan_id,p.source_ref);
    check(!readOnly.includes(p.plan_id)&&catalog.has(p.plan_id)&&p.organization_id===c.org&&id(p.source_ref,4096)&&
      !sources.has(ref)&&fields(p.document,['elements','calibrations','billed'])&&
      array(p.document.elements,10000)&&obj(p.document.calibrations)&&
      obj(p.document.billed)&&size(p.document)<=10000000&&
      p.document.elements.every(e=>obj(e)&&id(e.id,600)&&e.docId===p.plan_id),'INVENTORY');
    sources.add(ref);
    check(new Set(p.document.elements.map(e=>e.id)).size===p.document.elements.length,'INVENTORY');
  }
  for(const op of operations)
    check(uuid(op.id)&&uuid(op.user_id)&&catalog.has(op.plan_id)&&id(op.source_ref,4096)&&
      sources.has(key(op.plan_id,op.source_ref))&&
      array(op.changes,500)&&op.changes.length>0&&size(op.changes)<=1000000,'INVENTORY');
  check((await head(session,c)).revision===null,'ALREADY_SEEDED');
  return commit(session,c,0,[tag('scope',c.site,{allowed,companyIds,companies:[...firms.keys()],pairs,
    buildings,firmNames,deletedLots,...(readOnly.length?{readOnly}:{})}),
    ...plans.map(planTag),...progress.map(progressTag),...operations.map(operationTag)],{revision:0});
}

// Only the trusted projection builder receives full financial documents.
export async function readSheetsD1(db,claim,{includeProgress=true}={}) {
  const c=scope(claim,true),session=db.withSession('first-primary');
  const {revision}=await head(session,c);
  check(revision!==null,'NOT_SEEDED');
  const plans=await read(session,c,'plan');
  const progress=includeProgress?await read(session,c,'progress'):undefined;
  check((await head(session,c)).revision===revision,'SNAPSHOT');
  return {revision,plans,progress};
}

class Decision extends Error {}
function valid(ok) {if(!ok) throw new Decision('invalid_or_stale');}
function permit(ok) {if(!ok) throw new Decision('forbidden');}
function text(s,n) {return typeof s==='string'&&s.length<=n&&s.isWellFormed()&&!s.includes('\0');}
function safeJson(x,depth=0) {
  if(depth>32) return false;
  if(Array.isArray(x)) return x.every(v=>safeJson(v,depth+1));
  if(obj(x)) return Object.entries(x).every(([k,v])=>!['__proto__','constructor','prototype'].includes(k)
    && text(k,600)&&safeJson(v,depth+1));
  return x===null||typeof x==='boolean'||Number.isFinite(x)||text(x,4000000);
}
// Call before opening the writer lock. Re-validate inside commitSheetD1 since
// the journal is also used directly by the offline reconciliation tooling.
export function sheetRequest(kind,input) {
  const progress=kind==='applyProgress';
  check(progress||kind==='annotatePlan');
  check(fields(input,progress?['plan','operation','sourceRef','changes']:['plan','operation','added','removed']));
  const x=structuredClone(input);
  check(id(x.plan)&&safeJson(x));
  if(progress) {
    check(uuid(x.operation)&&id(x.sourceRef,4096)&&array(x.changes,500)&&x.changes.length&&
      x.changes.every(obj)&&size(x.changes)<=1000000);
  } else {
    check((x.operation===undefined||uuid(x.operation))&&array(x.added,2000)&&array(x.removed,20000)&&
      x.added.length+x.removed.length>0&&x.added.every(a=>obj(a)&&id(a.id,128))&&
      x.removed.every(v=>id(v,128))&&size(x.added)<=4000000);
  }
  return x;
}
function subjectOf(subject,c) {
  const s=structuredClone(subject);
  check(uuid(s?.actor)&&uuid(s.sessionId)&&s.org===c.org&&s.site===c.site&&
    obj(s.permissions)&&Object.values(s.permissions).every(v=>typeof v==='boolean')&&
    ['admin','conducteur','chef_equipe'].includes(s.role),'FORBIDDEN');
  return s;
}
function access(s,info,p,read=false) {
  if(!isActive(p)||(!info.allowed.includes(p.id)&&!(read&&info.readOnly?.includes(p.id)))) throw new Decision('not_found');
  permit(p.organization_id===s.org&&p.chantier_id===s.site);
  permit(['admin','conducteur'].includes(s.role)||!info.companyIds.length||info.companyIds.includes(s.companyId));
}
// Called only inside the reserve writer's held mutation claim. Reuse its
// primary session and the same plan ACL as sheet writes. The sealed scope
// contains tenant-checked lots and only the hierarchy of this exact site.
export async function reserveReferenceError(session,claim,change,subject,previous) {
  const c=scope(claim,false,subject?.expires),s=subjectOf(subject,c);
  const edit=change.kind==='edit'&&!!change.patch?.relink;
  check((edit||change.kind==='create')&&change.actor===s.actor&&change.sessionId===s.sessionId&&
    change.org===c.org&&change.site===c.site&&(edit?s.permissions.canEdit:s.permissions.canCreate)===true,'FORBIDDEN');
  if(edit)check(previous?.organization_id===c.org&&previous.chantier_id===c.site&&previous.id===change.reserve&&
    previous.plan_id===change.patch.relink.plan&&previous.version===change.baseVersion,'SCOPE');
  const {revision}=await head(session,c);
  check(revision!==null,'NOT_SEEDED');
  const info=await read(session,c,'scope',c.site),p=await read(session,c,'plan',edit?previous.plan_id:change.plan);
  check(info&&(await head(session,c)).revision===revision,'SNAPSHOT');
  try {access(s,info,p);}
  catch(error) {
    if(error instanceof Decision)return error.message;
    throw error;
  }
  const f=edit?{...previous,...change.patch.relink}:change.fields;
  if(edit&&s.role==='chef_equipe'){
    const own=info.firmNames?.find(([key])=>key===s.companyId)?.[1];
    if(!own||info.firmNames.filter(([,name])=>name===own).length!==1||
        !Array.isArray(previous.companies)||!previous.companies.includes(own)||
        previous.company!==previous.companies[0])return 'forbidden';
    // Removing or replacing a lot must not allow a crew to bypass the
    // company check on the original assignment.
    if(previous.lot_id!=null){
      const pair=info.pairs.find(([lot])=>lot===previous.lot_id);
      if(!pair||(pair[1]!==null&&pair[1]!==s.companyId))return 'forbidden';
    }
  }
  if(f.building_id) {
    const b=info.buildings?.find(row=>row.id===f.building_id);
    if(!b||b.name!==f.building||
        (p.building_id!=null&&p.building_id!==b.id)||(p.building&&p.building!==b.name))return 'invalid_payload';
    if(f.level_id) {
      const l=b.levels.find(row=>row.id===f.level_id);
      if(!l||l.name!==f.level||(p.level_id!=null&&p.level_id!==l.id)||
          (p.level&&p.level!==l.name))return 'invalid_payload';
    }
  }
  if(f.lot_id) {
    const pair=info.pairs.find(([lot])=>lot===f.lot_id);
    if(!pair||!Array.isArray(info.deletedLots)||info.deletedLots.includes(f.lot_id))return 'invalid_payload';
    const owner=pair[1];
    if(owner!==null) {
      if((info.companyIds.length&&!info.companyIds.includes(owner))||
          (s.role==='chef_equipe'&&s.companyId!==owner))return 'forbidden';
      const name=info.firmNames?.find(([key])=>key===owner)?.[1];
      if(!name||info.firmNames.filter(([,value])=>value===name).length!==1||
          !Array.isArray(f.companies)||!f.companies.includes(name)||f.company!==f.companies[0])return 'invalid_payload';
    }
  }
  return null;
}
function media(value) {
  if(Array.isArray(value)||obj(value)) return Object.values(value).some(media);
  return typeof value==='string' && /(?:btmedia:|btlocal:|https?:|data:|file:|content:|blob:|^(?:\/?photos|\/?documents)\/)/i.test(value.trim());
}
function annotate(p,x) {
  const old=p.annotations??[];
  valid(Array.isArray(old)&&!media(old)&&!media(x.added));
  const removed=new Set(x.removed);
  const next=old.filter(e=>!removed.has(e?.id)),ids=new Set(next.map(e=>e?.id));
  for(const entry of x.added) {
    if(ids.has(entry.id)) continue;
    ids.add(entry.id);
    next.push(entry);
  }
  return same(old,next)?null:{...p,annotations:next};
}

function portions(ranges,item,limit) {
  valid(item.kind==='line'&&array(ranges,limit));
  let end=0,sum=0;
  for(const segment of ranges) {
    valid(array(segment,2)&&segment.length===2&&range(segment[0],end,1)&&
      range(segment[1],0,1)&&segment[1]>segment[0]);
    end=segment[1];sum+=end-segment[0];
  }
  const expected=item.status==='todo'?0:item.status==='progress'?(item.progressPercent??50)/100:1;
  valid(Math.abs(sum-expected)<=1e-8 && (item.status==='progress'||item.progressPercent==null||
    Math.abs(item.progressPercent/100-expected)<=1e-8));
}
function network(item,old,lot) {
  const m=item.mep;
  valid(item.blockers===undefined||array(item.blockers,100));
  if(m!=null) {
    valid(fields(m,['discipline','network','subnetwork','zone','quantityMode','plannedQuantity','unit','weight','responsibleId'])&&
      ['plumbing','hvac','cfo','cfa','sprinkler','other'].includes(m.discipline)&&
      [m.network,m.subnetwork,m.zone].every(v=>text(v,120))&&m.network.trim()&&
      ['drawing','manual','estimate'].includes(m.quantityMode)&&['m','u','m²','m³'].includes(m.unit)&&
      range(m.weight,1e-9,1e9)&&(m.plannedQuantity===null?m.quantityMode!=='manual':range(m.plannedQuantity,1e-9,1e9)));
    valid(m.quantityMode!=='drawing'||m.unit===({point:'u',line:'m',area:'m²'})[item.kind]);
    valid(old?.mep!=null||lot!==null);
  }
  // Creating/altering an assignment, blocker or evidence link also needs
  // a live recipient and media ledger. Never partially apply it here.
  permit((m?.responsibleId??null)===(old?.mep?.responsibleId??null));
  permit(same(item.blockers??[],old?.blockers??[]));
  if(item.blockers?.length||m?.responsibleId) {
    permit(same(item.mep,old.mep)&&item.lotId===old.lotId);
    if(item.status==='installed'||item.status==='checked'||
      (item.status==='progress'&&item.progressPercent===100)) {
      valid(!(item.blockers??[]).some(b=>b.blocksProgress&&!['resolved','closed'].includes(b.status)));
    }
  }
  if(item.executedRanges!=null) {
    valid(m!=null);portions(item.executedRanges,item,100);
  }
  if(item.duct!=null||item.ductWidth!=null||item.ductRanges!=null) {
    valid(item.kind==='line'&&(item.duct==null||typeof item.duct==='boolean')&&
      (item.ductWidth==null||range(item.ductWidth,0.1,150)));
    if(item.ductRanges!=null) {valid(m==null);portions(item.ductRanges,item,500);}
  }
}
function group(item,info) {
  let pair;
  try {pair=JSON.parse(item.lotId);} catch {valid(false);}
  valid(array(pair,2)&&pair.length===2&&id(pair[0])&&(pair[1]===null||id(pair[1])));
  const [company,lot]=pair;
  permit(info.companies.includes(company)&&(lot===null||
    info.pairs.some(([k,owner])=>k===lot&&(owner===null||owner===company))));
  return pair;
}
function validateElement(el,old,plan,k,info) {
  valid(fields(el,['id','docId','page','lotId','kind','name','reference','room','points','price','status',
    'note','dimensions','priceBasis','progressPercent','mep','blockers','executedRanges','duct','ductWidth','ductRanges'])&&
    el.id===k&&el.docId===plan&&text(el.name,120)&&el.name.trim()&&text(el.lotId,1024)&&
    (el.note==null||text(el.note,4000))&&(el.reference==null||text(el.reference,4096))&&
    (el.room===undefined||text(el.room,120))&&Number.isInteger(el.page)&&range(el.page,1,2000)&&
    ['point','line','area'].includes(el.kind)&&['todo','progress','installed','checked'].includes(el.status)&&
    (el.price===undefined||range(el.price,0,1e6))&&(el.progressPercent==null||range(el.progressPercent,0,100))&&
    array(el.points,1000)&&el.points.length>=({point:1,line:2,area:3})[el.kind]&&
    (el.kind!=='point'||el.points.length===1)&&
    el.points.every(v=>fields(v,['x','y'])&&range(v.x,0,1000)&&range(v.y,0,100000)));
  const d=el.dimensions;
  if(d!=null) valid(fields(d,['widthM','heightM','thicknessM','profile','displayUnit'])&&
    [d.widthM,d.heightM,d.thicknessM].every(n=>n==null||range(n,1e-9,10000))&&
    (d.profile==null||['rect','round'].includes(d.profile))&&
    (d.displayUnit==null||['mm','cm','m'].includes(d.displayUnit)));
  if(el.priceBasis!=null) valid(({point:['unit'],line:['linear','footprint','wall','volume'],
    area:['area','volume']})[el.kind].includes(el.priceBasis));
  const [,lot]=group(el,info);
  network(el,old,lot);
}
function reduceProgress(document,x,subject,info) {
  const rights=subject.permissions,editor=rights.canCreate&&rights.canEdit;
  const financial=editor&&rights.canExport;
  const byId=new Map(document.elements.map(e=>[e.id,e]));
  for(const change of x.changes) {
    const {target,key:k,before,after}=change;
    valid(fields(change,['target','key','before','after'])&&before!==undefined&&after!==undefined&&
      ['elements','calibrations','billed'].includes(target)&&id(k,600));
    if(target!=='elements') {
      permit(editor&&(target!=='billed'||financial));
      valid(k.startsWith(x.plan+':')&&k.length>x.plan.length+1&&same(document[target][k]??null,before));
      if(after===null) delete document[target][k];
      else {
        valid(range(after,0,1e9)&&(target!=='calibrations'||after>0));
        document[target][k]=after;
      }
      continue;
    }
    const old=byId.get(k);
    let next;
    if(!old) {
      permit(editor);valid(before===null&&obj(after));next=after;
    } else if(after===null) {
      permit(rights.canDelete);
      if(!editor) permit(rights.canEditOwn&&old.status!=='checked'&&group(old,info)[0]===subject.companyId);
      const visible={...old};
      if(!rights.canExport) {
        // The redacted read omits price. Older editors normalise it to zero.
        if(before?.price===0) visible.price=0;
        else delete visible.price;
      }
      valid(!old.blockers?.length&&same(before,visible));
      byId.delete(k);
      continue;
    } else {
      valid(obj(before)&&obj(after)&&Object.keys(after).length>0);
      if(!editor) {
        permit(rights.canEditOwn&&old.status!=='checked'&&group(old,info)[0]===subject.companyId&&
          fields(after,['note','status','progressPercent','executedRanges','ductRanges']));
      }
      // Refuse price probes before comparing values for users without export.
      permit(financial||!('price' in after||'price' in before));
      for(const field of Object.keys(after)) valid(same(old[field]??null,before[field]??null));
      next={...old,...after};
    }
    permit((next.status!=='checked'||editor)&&(financial||(next.price??0)===(old?.price??0)));
    validateElement(next,old,x.plan,k,info);
    byId.set(k,next);
  }
  document.elements=[...byId.values()];
  valid(byId.size<=10000&&size(document)<=10000000);
  return document;
}
function canonical(x) {
  return obj(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):
    Array.isArray(x)?x.map(canonical):x;
}
const empty=()=>({elements:[],calibrations:{},billed:{}});
async function decide(session,c,x,s,progress,timing) {
  const info=await read(session,c,'scope',c.site);
  check(info,'INVENTORY');
  const p=await read(session,c,'plan',x.plan);
  access(s,info,p);
  const rights=s.permissions,editor=rights.canCreate&&rights.canEdit;
  if(progress) {
    permit(editor||rights.canEditOwn);
    valid(p.uri===x.sourceRef&&p.file_type==='pdf');
  } else permit(rights.canCreate);
  const payload=progress?{changes:x.changes}:{added:x.added,removed:x.removed};
  // Legacy annotation deltas lack operation IDs. A deterministic receipt
  // prevents a delayed retry from reviving an annotation since removed.
  const op=x.operation??'annotation:'+digest(JSON.stringify(canonical([s.actor,c.org,c.site,p.id,p.uri,payload])));
  const prior=await session.prepare("SELECT org,site FROM bt_sheet_parts WHERE kind='operation' AND ref=? AND part=0")
    .bind(op).first();
  if(prior) {
    valid(prior.org===c.org&&prior.site===c.site);
    const old=await read(session,c,'operation',op);
    valid(old?.user_id===s.actor&&old.plan_id===p.id&&old.source_ref===p.uri);
    // A user who lost export rights must not be able to guess a historical
    // price by replaying the old operation ID with different amounts.
    if(progress&&!rights.canExport&&Array.isArray(old.changes)) {
      permit(!old.changes.some(v=>v.target==='billed'||[v.before,v.after].some(w=>obj(w)&&
        Object.hasOwn(w,'price')&&w.price!==0)));
    }
    valid(progress?same(old.changes,x.changes):same(old.added,x.added)&&same(old.removed,x.removed));
    return {docs:[],value:progress?{status:'ok',replayed:true}:{status:'ok'}};
  }
  const now=businessTimestamp(timing);
  const docs=[operationTag({id:op,user_id:s.actor,plan_id:p.id,source_ref:p.uri,...payload,created_at:now})];
  if(progress) {
    const prev=await read(session,c,'progress',key(p.id,p.uri));
    const document=reduceProgress(prev?.document??empty(),x,s,info);
    docs.push(progressTag({...prev,organization_id:c.org,plan_id:p.id,source_ref:p.uri,document,updated_at:now}));
  } else {
    const next=annotate(p,x);
    if(next) docs.push(planTag(next));
  }
  return {docs,value:progress?{status:'ok',replayed:false}:{status:'ok'}};
}

export async function commitSheetD1(db,claim,kind,input,subject,capacity) {
  const c=scope(claim,false,subject?.expires),s=subjectOf(subject,c);
  const x=sheetRequest(kind,input),session=db.withSession('first-primary');
  const {revision}=await head(session,c);
  check(revision!==null,'NOT_SEEDED');
  let result;
  try {
    result=await decide(session,c,x,s,kind==='applyProgress',claim.timing);
    // A series of individually small additions may exceed a mobile page.
    // Reject the complete delta, including its operation record, atomically.
    const next=result.docs.find(x=>x.kind==='plan')?.body;
    if(next) valid(fitsMobileRow(next)&&(!capacity||await capacity('site_plans',next,()=>read(session,c,'plan'))));
  }
  catch(error) {
    if(!(error instanceof Decision)) throw error;
    result={docs:[],value:{status:error.message}};
  }
  return commit(session,c,revision+1,result.docs,result.value);
}

// Only a verified subject can request this projection. No operation history,
// pricing, signed refs, assignments ledger or storage metadata are exposed.
export async function readSheetProgressD1(db,claim,plan,sourceRef,subject) {
  const c=scope(claim,true,subject?.expires),s=subjectOf(subject,c),session=db.withSession('first-primary');
  const {revision}=await head(session,c);
  check(revision!==null&&id(plan)&&id(sourceRef,4096),'SCOPE');
  const info=await read(session,c,'scope',c.site),p=await read(session,c,'plan',plan);
  access(s,info,p,true);
  valid(p.file_type==='pdf'&&p.uri===sourceRef);
  const result=await read(session,c,'progress',key(plan,sourceRef));
  const doc=result?.document??empty();
  if(!s.permissions.canExport) {
    doc.billed={};
    for(const element of doc.elements) delete element.price;
  }
  check((await head(session,c)).revision===revision,'SNAPSHOT');
  return doc;
}

// A normal editor read takes no writer claim. Use a single primary session
// and bracket the document by the same live grant and sealed journal head.
// A mutation blocks the old generation permanently before it can commit.
export async function activeProgressD1(db,subject,{plan,sourceRef},deadline,generation) {
  const {org,site,actor}=subject;
  const s=subjectOf(subject,{org,site}),d=db.withSession('first-primary');
  check(id(plan)&&id(sourceRef,4096)&&Number.isSafeInteger(deadline)&&deadline>Date.now(),'SCOPE');
  async function snapshot(){
    const row=await d.prepare(`SELECT g.gen,j.revision FROM bt_generations g
      JOIN bt_grants a ON a.gen=g.gen JOIN bt_catalog b ON b.gen=g.gen
      JOIN bt_sheet_commits j ON j.org=g.org AND j.site=g.site
      WHERE g.org=? AND g.site=? AND a.actor=? AND b.plan=? AND g.state='active'
        AND min(g.valid_until,a.valid_until)>? AND json_extract(b.selection,'$.uri')=?
        AND j.sealed=1 ORDER BY j.revision DESC LIMIT 1`)
      .bind(org,site,actor,plan,Date.now(),sourceRef).first();
    check(row&&deadline>Date.now()&&s.expires>Date.now(),'NOT_VISIBLE');
    return row;
  }
  const start=await snapshot(),c={org,site};
  const pinned=generation!==undefined;
  check(!pinned||uuid(generation)&&start.gen===generation,'SNAPSHOT');
  const load=pinned?boundedSheetRow:read;
  const info=await load(d,c,'scope',site),p=await load(d,c,'plan',plan);
  access(s,info,p,true);
  check(p.file_type==='pdf'&&p.uri===sourceRef,'SCOPE');
  const current=await load(d,c,'progress',key(plan,sourceRef));
  if(current)check(current.plan_id===plan&&current.source_ref===sourceRef&&current.organization_id===org,'SCOPE');
  const result=editorProgressDocument(current,plan,info);
  check(same(start,await snapshot()),'SNAPSHOT');
  // Private to the live verifier. Never forward the source to a client.
  return pinned?{document:result,row:current,revision:p.revision_number,uploaded:p.uploaded_at}:result;
}

export function editorProgressDocument(current,plan,info){
  const doc=current?current.document:empty();
  check(fields(doc,['elements','calibrations','billed'])&&array(doc.elements,10000)&&
    obj(doc.calibrations)&&obj(doc.billed)&&new Set(doc.elements.map(e=>e.id)).size===doc.elements.length,'SNAPSHOT');
  const result={elements:[],calibrations:doc.calibrations,billed:{}};
  for(const [k,v] of Object.entries(doc.calibrations)){
    check(k.startsWith(plan+':')&&id(k,600)&&range(v,1e-9,1e9));
  }
  for(const el of doc.elements) {
    // Refuse rather than returning an incomplete, editable subset.
    check(id(el.id,600)&&!el.blockers?.length&&!el.mep?.responsibleId&&safeJson(el)&&!media(el),'RESTRICTED');
    validateElement(el,el,plan,el.id,info);
    const {price,...redacted}=el;
    result.elements.push(redacted);
  }
  check(size(result)<=4000000,'SNAPSHOT');
  return result;
}
