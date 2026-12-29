// Private verifier. The expected checkpoint and the held source must come
// from outside the writer. A D1 observation can reject that checkpoint,
// never produce it. No operator credentials are passed into the Worker.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {id,uuid} from './plan-photo-types-v3.mjs';
import {fullSyncProjection} from './plan-sync-reader-v3.mjs';
import {publishJournalPhotoIndexes} from './plan-journal-photo-mirror-v3.mjs';
import {progressSelection,progressViewFromMirror} from './plan-journal-progress-v3.mjs';
import {syncSelection} from './plan-journal-sync-v3.mjs';
import {readProjectionGroup} from './plan-projection-v3.mjs';
import {buildPlanJournalManifest} from './plan-journal-projection-v3.mjs';
import {createJournalProjector} from './plan-journal-control-v3.mjs';

const deny=()=>{throw Error('PLAN_JOURNAL_CLOSED');};
const check=v=>{if(!v)deny();};
const sha=v=>createHash('sha256').update(v,'utf8').digest('hex');
const uid=v=>uuid(v)&&v!=='00000000-0000-0000-0000-000000000000';
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const live=v=>Number.isSafeInteger(v)&&v>Date.now();
const primary=db=>db.withSession('first-primary');
const inventory=`SELECT g.expected_plans AS n,g.valid_until AS deadline,
  (SELECT json_group_array(c.plan) FROM bt_catalog c WHERE c.gen=g.gen ORDER BY c.plan) AS plans,
  (SELECT json_group_array(json_array(a.actor,min(g.valid_until,a.valid_until)))
   FROM bt_grants a WHERE a.gen=g.gen ORDER BY a.actor) AS actors
  FROM bt_generations g JOIN bt_generations b ON b.org=g.org AND b.site=g.site AND b.state='blocked'
  WHERE g.org=? AND g.site=? AND g.gen=? AND b.gen=? AND g.state='active'
  AND EXISTS(SELECT 1 FROM bt_plan_writers w WHERE w.org=g.org AND w.site=g.site
    AND w.d1_baseline=b.gen AND w.d1_seed=1 AND w.status='released')
  AND NOT EXISTS(SELECT 1 FROM bt_plan_writers w WHERE w.org=g.org AND w.site=g.site AND w.status!='released')`;

function expected(candidate){
  const {head,manifest}=structuredClone(candidate);
  const {org,site,epoch,generation,revision,digest}=head;
  check(same(head,{org,site,epoch,generation,revision,digest})&&uid(org)&&id(site)&&uid(epoch)&&
    uid(generation)&&generation!==epoch&&typeof revision==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(revision)&&
    BigInt(revision)<=9223372036854775807n&&hash(digest)&&typeof manifest==='string'&&
    Buffer.byteLength(manifest)<=1048576&&sha(manifest)===digest);
  const document=JSON.parse(manifest),entries=document.at(-1);
  check(Array.isArray(document)&&same(document.slice(0,-1),['bt-plan-views-v1',org,site,epoch,revision,generation])&&
    JSON.stringify(document)===manifest&&Array.isArray(entries)&&entries.length>0&&entries.length<=7500);
  const remaining=new Map();
  let prev='';
  for(const entry of entries){
    check(Array.isArray(entry)&&entry.length===2&&hash(entry[0])&&hash(entry[1])&&prev<entry[0]);
    prev=entry[0];remaining.set(prev,entry[1]);
  }
  return {head:Object.freeze(head),manifest,remaining};
}

// Keep one view in memory. A certificate may include optional approved
// media leaves. Every one must be accounted for before the insert.
async function stage(db,candidate,verifyHeld,ceiling){
  const {head,manifest,remaining}=expected(candidate);
  const {org,site,epoch,generation,revision}=head;
  const scope={org,site,epoch,generation,revision};
  const held=async()=>check(await verifyHeld(head)===true);
  await held();
  const scan=()=>primary(db).prepare(inventory).bind(org,site,generation,epoch).first();
  const row=await scan();
  check(live(row?.deadline)&&Number.isSafeInteger(row.n)&&row.n>=1&&row.n<=500);
  if(ceiling!==undefined)check(live(ceiling)&&row.deadline<=ceiling);
  const plans=JSON.parse(row.plans),actors=JSON.parse(row.actors);
  check(Array.isArray(plans)&&plans.length===row.n&&plans.every(id)&&new Set(plans).size===plans.length&&
    Array.isArray(actors)&&actors.length>0&&actors.length*plans.length*2<=remaining.size&&
    actors.every(a=>Array.isArray(a)&&a.length===2&&uid(a[0])&&live(a[1]))&&
    new Set(actors.map(a=>a[0])).size===actors.length);
  const consume=([key,value])=>check(remaining.get(key)===value&&remaining.delete(key));
  const syncKinds=['reserves','site_plans'];
  const sync=actors.some(([actor])=>syncKinds.some(kind=>remaining.has(syncSelection(scope,{actor,org,site,kind}))));
  let progress;
  for(const [actor,until] of actors){
    if(sync)for(const kind of syncKinds){
      const query={actor,org,site,kind},payload=await fullSyncProjection(db,query,generation);
      consume(JSON.parse(buildPlanJournalManifest(scope,[{query,payload}]).manifest).at(-1)[0]);
    }
    for(let i=0;i<plans.length;i+=8){
      check(live(until));
      const group=await readProjectionGroup(db,{actor,org,site,generation,plans:plans.slice(i,i+8)});
      check(group&&live(until));
      for(const {query,value} of group){
        const {compare}=query;
        if(!compare&&value.visible.plans.some(p=>p.id===query.plan&&p.file_type==='pdf')){
          const key=progressSelection(scope,{actor,org,site,plan:query.plan,sourceRef:value.visible.plan.uri});
          const enabled=remaining.has(key);
          progress??=enabled;
          check(progress===enabled);
          if(enabled){
            check(sync&&live(until));
            const candidate=await progressViewFromMirror(db,query,value);
            consume(JSON.parse(buildPlanJournalManifest(scope,[candidate]).manifest).at(-1)[0]);
          }
        }
        const payload=JSON.stringify(value);
        const view={query,payload};
        if(!compare&&remaining.has(sha(JSON.stringify(['/private/plan-v3/media',actor,org,site,query.plan,value.visible.plan.uri]))))
          view.mediaUntil=until;
        const leaves=JSON.parse(buildPlanJournalManifest(scope,[view]).manifest).at(-1);
        for(const entry of leaves)consume(entry);
      }
    }
  }
  const photos=structuredClone(candidate.photoViews??[]);
  check(Array.isArray(photos));
  if(photos.length){
    check(sync&&photos.length===actors.length&&new Set(photos.map(p=>p.query.actor)).size===actors.length);
    for(const photo of photos){
      check(photo.query.photos===true&&actors.some(([actor])=>actor===photo.query.actor));
      consume(JSON.parse(buildPlanJournalManifest(scope,[photo]).manifest).at(-1)[0]);
    }
  }
  check(remaining.size===0);
  await held();
  check(same(await scan(),row)&&actors.every(a=>live(a[1])));
  // Append once. A missing acknowledgment requires operator reconciliation.
  const insert=await primary(db).prepare(`INSERT INTO bt_plan_journal_manifests(gen,epoch,revision,manifest)
    SELECT gen,?,?,? FROM bt_generations WHERE gen=? AND org=? AND site=? AND state='active' AND valid_until>?`)
    .bind(epoch,revision,manifest,generation,org,site,Date.now()).run();
  check(insert?.success===true&&insert.meta?.changes===1);
  const copy=await primary(db).prepare(`SELECT m.manifest FROM bt_plan_journal_manifests m
    JOIN bt_generations g ON g.gen=m.gen WHERE g.state='active' AND g.org=? AND g.site=?
      AND m.gen=? AND m.epoch=? AND m.revision=?`).bind(org,site,generation,epoch,revision).first();
  check(copy?.manifest===manifest&&same(await scan(),row));
  if(photos.length){
    const status=await publishJournalPhotoIndexes(db,{head,manifest},photos);
    check(status.actors===actors.length&&same(await scan(),row));
  }
  await held();
  check(actors.every(a=>live(a[1])));
  return head;
}

// This only stages the baseline. It cannot grant access or advance SQL.
export async function stageInitialPlanJournal({db,collectSource,verifyHeld}){
  try{
    const candidate=structuredClone(await collectSource());
    check(candidate.head.revision==='0');
    return await stage(db,candidate,verifyHeld);
  }catch{deny();}
}

// The independent source must replay the authorized command from its
// last accepted checkpoint. It gets neither a digest nor the writer's
// identity claim. Compare with the reserved operation BEFORE persisting.
export function createVerifiedPlanProjector({pilot,db,projectPool,deriveTransition,verifyHeld,ceiling}){
  const pinned=structuredClone(pilot);
  check(typeof deriveTransition==='function'&&typeof verifyHeld==='function'&&
    typeof projectPool?.query==='function'&&typeof db?.withSession==='function');
  return Object.freeze({async confirmGeneration(input){
    try{
      let candidate;
      const verifier=createJournalProjector({pilot:pinned,projectPool,
        async inspectTransition(request){
          const derived=structuredClone(await deriveTransition(request));
          const {intent,checkpoint}=derived;
          const {head}=expected(checkpoint);
          check(head.org===request.org&&head.site===request.site&&head.epoch===request.epoch&&
            head.generation===request.generation&&head.revision===String(BigInt(intent.expectedRevision)+1n));
          candidate=checkpoint;
          return {...intent,digest:head.digest};
        },
        async publishManifest(proof){
          const h=await stage(db,candidate,verifyHeld,ceiling);
          return h.digest===proof.digest;
        }});
      return await verifier.confirmGeneration(input);
    }catch{deny();}
  }});
}

// Verifier-only. Reuse the full mirror comparison and append-once path.
// The additional verifier checks the compact predecessor and exact deadlines
// at each hold. A staged manifest cannot advance the independent SQL head.
export async function stageRenewedPlanJournal({db,candidate,verifyHeld,validUntil}){
  try{
    check(live(validUntil)&&BigInt(candidate.head.revision)>0n);
    return await stage(db,candidate,verifyHeld,validUntil);
  }catch{deny();}
}
