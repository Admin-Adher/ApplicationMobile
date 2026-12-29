// Server-only helper. The publisher supplies an independently approved head.
// No trusted digest is ever obtained from the Worker for publication.
import {createHash} from 'node:crypto';
import {photoSelection,photoProjection} from './plan-journal-photo-v3.mjs';
import {id,uuid} from './plan-photo-types-v3.mjs';

const deny=()=>{throw Error('PLAN_JOURNAL_CLOSED');};
const check=v=>{if(!v)deny();};
const uid=v=>uuid(v)&&v!=='00000000-0000-0000-0000-000000000000';
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const sha=s=>createHash('sha256').update(s,'utf8').digest('hex');
const eligible=`a.role IN ('admin','conducteur','chef_equipe')
  AND json_type(a.control,'$.enabled') IS 'true'
  AND json_type(a.control,'$.photos_private') IS 'true'
  AND json_type(a.control,'$.documents_private') IS 'true'`;
const roster=`SELECT a.actor FROM bt_generations g JOIN bt_grants a ON a.gen=g.gen
  JOIN bt_plan_journal_manifests m ON m.gen=g.gen
  WHERE g.org=? AND g.site=? AND m.epoch=? AND g.gen=? AND g.state IN ('active','staging')
    AND m.revision=? AND m.manifest=? AND ${eligible} ORDER BY a.actor LIMIT 65`;
const insert=`INSERT INTO bt_plan_journal_photos(gen,actor,selector,digest,payload) VALUES(?,?,?,?,?)`;
const lookup=`SELECT m.revision,m.manifest,p.selector,p.digest,p.payload FROM bt_generations g
  JOIN bt_grants a ON a.gen=g.gen JOIN bt_plan_journal_manifests m ON m.gen=g.gen
  JOIN bt_plan_journal_photos p ON p.gen=g.gen AND p.actor=a.actor
  WHERE g.org=? AND g.site=? AND m.epoch=? AND g.gen=? AND a.actor=? AND ${eligible}`;

function validateManifest(h,manifest){
  check(uid(h.org)&&id(h.site)&&uid(h.epoch)&&uid(h.generation)&&typeof h.revision==='string'&&
    /^(0|[1-9]\d{0,18})$/.test(h.revision)&&BigInt(h.revision)<=9223372036854775807n&&
    typeof manifest==='string'&&Buffer.byteLength(manifest)<=1048576);
  const doc=JSON.parse(manifest);
  check(JSON.stringify(doc)===manifest&&Array.isArray(doc)&&doc.length===7&&
    ['bt-plan-views-v1',h.org,h.site,h.epoch,h.revision,h.generation].every((v,i)=>v===doc[i])&&
    Array.isArray(doc[6])&&doc[6].length>0&&doc[6].length<=7500);
  let previous='';
  for(const entry of doc[6]){
    check(Array.isArray(entry)&&entry.length===2&&hex(entry[0])&&hex(entry[1])&&previous<entry[0]);
    previous=entry[0];
  }
  return new Map(doc[6]);
}

async function actors(db,h,manifest){
  const result=await db.withSession('first-primary').prepare(roster)
    .bind(h.org,h.site,h.epoch,h.generation,h.revision,manifest).all();
  check(result.success===true&&Array.isArray(result.results));
  return result.results.map(x=>x.actor);
}

async function read(db,{org,site,epoch,generation,actor},staging){
  const query={org,site,actor,photos:true},h={org,site,epoch,generation};
  const selector=photoSelection(h,query);
  check(uid(epoch)&&uid(generation));
  const live=staging?" AND g.state IN ('staging','active')":
    " AND g.state='active' AND min(g.valid_until,a.valid_until)>unixepoch('subsec')*1000";
  const r=await db.withSession('first-primary').prepare(lookup+live)
    .bind(org,site,epoch,generation,actor).first();
  check(r?.selector===selector&&typeof r.payload==='string');
  const {revision,manifest,payload}=r;
  const index=validateManifest({...h,revision},manifest);
  photoProjection(h,query,payload);
  check(index.get(selector)===r.digest&&sha(payload)===r.digest);
  return {generation,revision,manifest,payload};
}

// Candidate only. Still require the independent primary reader, live account,
// nonce, report generation and exact Worker grant before and after the GET.
export async function readJournalPhotoCandidate(db,scope){
  try{return await read(db,scope,false);}catch{deny();}
}

// Insert all reviewed actor indexes together after the main manifest. No
// replacement or automatic retry. A lost acknowledgement blocks confirmation.
export async function publishJournalPhotoIndexes(db,{head,manifest},photoViews){
  try{
    check(Array.isArray(photoViews)&&photoViews.length>=1&&photoViews.length<=64);
    const h=Object.freeze({...head});
    const index=validateManifest(h,manifest);
    check(hex(h.digest)&&sha(manifest)===h.digest);
    let references=0;
    const batch=photoViews.map(({query,payload})=>{
      const selector=photoSelection(h,query);
      references+=photoProjection(h,query,payload).entries.length;
      const digest=sha(payload);
      check(index.get(selector)===digest);
      return {actor:query.actor,selector,payload,digest};
    }).sort((a,b)=>a.actor<b.actor?-1:a.actor>b.actor?1:0);
    check(new Set(batch.map(b=>b.actor)).size===batch.length);
    const rosterMatches=async()=>{
      const approved=await actors(db,h,manifest);
      check(approved.length===batch.length&&batch.every(({actor},i)=>actor===approved[i]));
    };
    await rosterMatches();
    const result=await db.batch(batch.map(({actor,selector,payload,digest})=>
      db.prepare(insert).bind(h.generation,actor,selector,digest,payload)));
    check(Array.isArray(result)&&result.length===batch.length&&
      result.every(r=>r?.success===true&&r.meta?.changes===1));
    for(const {actor,payload} of batch){
      const current=await read(db,{...h,actor},true);
      check(current.revision===h.revision&&current.manifest===manifest&&current.payload===payload);
    }
    await rosterMatches();
    return Object.freeze({actors:batch.length,references});
  }catch{deny();}
}
