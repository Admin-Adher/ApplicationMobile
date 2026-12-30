// Private verifier process only. No HTTP entry point, caller-selected DB,
// restoration from the writer, raw SQL capability or bearer persistence.
// The trusted checkpoint must include hidden reducer inputs (receipts,
// counters, history and permissions), not only the public projection root.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {id,uuid} from './plan-photo-types-v3.mjs';
import {createPlanService} from './plan-service-v3.mjs';
import {readProjectionGroup} from './plan-projection-v3.mjs';
import {fullSyncProjection} from './plan-sync-reader-v3.mjs';
import {photoSelection} from './plan-journal-photo-v3.mjs';
import {buildPlanJournalManifest} from './plan-journal-projection-v3.mjs';
import {journalTiming} from './plan-journal-time-v3.mjs';

const deny=()=>{throw Error('PLAN_JOURNAL_CLOSED');};
const check=v=>{if(!v)deny();};
const safe=f=>async request=>{try{return await f(structuredClone(request));}catch{deny();}};
const uid=x=>uuid(x)&&x!=='00000000-0000-0000-0000-000000000000';
const sha=s=>createHash('sha256').update(s).digest('hex');
const live=v=>Number.isSafeInteger(v)&&v>Date.now();
const methods=Object.freeze({create:'createReserve',edit:'editReserve',status:'changeReserveStatus',
  delete:'deleteReserve',annotatePlan:'annotatePlan',applyProgress:'applyProgress'});
const refOf=({org,site,epoch,operation})=>({org,site,epoch,operation});
const pinOf=({head,sourceGeneration,imageDigest})=>({head,sourceGeneration,imageDigest});

// Only the real named command service and read modules receive this private
// in-memory binding. D1 batches commit or roll back as a single transaction.
function binding(sql){
  const db={
    withSession(mode){check(mode==='first-primary');return db;},
    prepare(text){
      const stmt=sql.prepare(text);
      return {bind(...values){
        const args=text.includes('?1')?[Object.fromEntries(values.map((v,i)=>['?'+(i+1),v]))]:values;
        return {first:()=>stmt.get(...args)??null,all:()=>({success:true,results:stmt.all(...args)}),
          run:()=>({success:true,meta:stmt.run(...args)})};
      }};
    },
    async batch(statements){
      sql.exec('BEGIN IMMEDIATE');
      try{
        const out=statements.map(x=>x.run());
        sql.exec('COMMIT');
        return out;
      }catch{sql.exec('ROLLBACK');deny();}
    },
  };
  return Object.freeze(db);
}

function snapshot(value){
  const {head,manifest,sourceGeneration,imageDigest,image}=structuredClone(value);
  check(image instanceof Uint8Array&&image.byteLength>0&&sha(image)===imageDigest&&
    typeof manifest==='string'&&Buffer.byteLength(manifest)<=1048576&&sha(manifest)===head.digest&&
    uid(sourceGeneration)&&sourceGeneration!==head.epoch&&sourceGeneration!==head.generation);
  return {head,manifest,sourceGeneration,imageDigest,image};
}

function sane(sql){
  check(sql.prepare('PRAGMA quick_check').get()?.quick_check==='ok'&&
    !sql.prepare('PRAGMA foreign_key_check').get());
}

// The private image has its own generation identifiers. The logical primary
// label is used only for the manifest and generation-bound media leaves.
async function collect(sql,db,scope,local,actors,keys,providers){
  const {org,site,epoch}=scope;
  const row=sql.prepare(`SELECT gen,expected_plans AS count,valid_until AS deadline FROM bt_generations g
    WHERE g.org=? AND g.site=? AND g.gen=? AND g.state='active'
    AND EXISTS(SELECT 1 FROM bt_generations b WHERE b.gen=? AND b.org=g.org AND b.site=g.site AND b.state='blocked')
    AND NOT EXISTS(SELECT 1 FROM bt_plan_writers w WHERE w.org=g.org AND w.site=g.site AND w.status!='released')`)
    .get(org,site,local,epoch);
  check(live(row?.deadline)&&Number.isSafeInteger(row.count)&&row.count>=1&&row.count<=500);
  const plans=sql.prepare('SELECT plan FROM bt_catalog WHERE gen=? ORDER BY plan').all(local).map(r=>r.plan);
  const roster=sql.prepare('SELECT actor,valid_until AS deadline FROM bt_grants WHERE gen=? ORDER BY actor').all(local);
  check(plans.length===row.count&&new Set(plans).size===plans.length&&plans.every(id)&&
    same(roster.map(r=>r.actor),actors)&&actors.length*plans.length*2<=keys.size);
  const views=[];
  for(const {actor,deadline} of roster){
    const until=Math.min(row.deadline,deadline);
    check(live(until));
    let reserves;
    for(const kind of ['reserves','site_plans']){
      const query={actor,org,site,kind},payload=await fullSyncProjection(db,query,local);
      views.push({query,payload});
      if(kind==='reserves')reserves=JSON.parse(payload).data;
    }
    const projections=new Map();
    for(let i=0;i<plans.length;i+=8){
      check(live(until));
      const group=await readProjectionGroup(db,{actor,org,site,generation:local,plans:plans.slice(i,i+8)});
      check(group);
      for(const {query,value} of group){
        const view={query,payload:JSON.stringify(value)};
        if(!query.compare){
          const key=sha(JSON.stringify(['/private/plan-v3/media',actor,org,site,query.plan,value.visible.plan.uri]));
          if(keys.has(key))view.mediaUntil=until;
          projections.set(query.plan,value);
          const progress=sha(JSON.stringify(['/private/plan-v3/read-progress',actor,org,site,
            query.plan,value.visible.plan.uri]));
          if(keys.has(progress)){
            const {progressViewFromMirror}=await import('./plan-journal-progress-v3.mjs');
            views.push(await progressViewFromMirror(db,query,value));
          }
        }
        views.push(view);
      }
    }
    const q={actor,org,site,photos:true};
    if(keys.has(photoSelection(scope,q))){
      const {heads,inventory}=await providers.readPhotoEvidence({scope:{...scope},actor});
      const view=providers.photoRegistry.view(scope,{actor,reserves,projections,heads,inventory});
      check(same(view.query,q));
      views.push(view);
    }
    check(live(until));
  }
  check(live(row.deadline));
  const {head,manifest}=buildPlanJournalManifest(scope,views);
  check(same(new Set(JSON.parse(manifest).at(-1).map(pair=>pair[0])),keys));
  return {head,manifest,views};
}

// Each invocation owns exactly one immutable source and at most one fork.
// The owner pins both the image digest and the previously accepted head
// under an exclusive lock spanning approval, comparison and promotion.
// Staged bytes remain inert until the store's live primary recovery agrees.
export function createIsolatedPlanProjector({intentStore,pilot,db,projectPool,source,
  readCheckpoint,readStagedCheckpoint,verifyHeld,stageCheckpoint,promoteCheckpoint,sessionFor,
  photoRegistry,readPhotoEvidence}){
  const fixed=structuredClone(pilot);
  const {org,site,baseline:epoch,admissions}=fixed;
  check(uid(org)&&id(site)&&uid(epoch)&&fixed.journal==='independent-v1'&&fixed.dataStore==='d1'&&
    fixed.enabled===true&&fixed.syncLists===true&&Array.isArray(admissions)&&admissions.length>0&&
    [intentStore?.projector,readCheckpoint,readStagedCheckpoint,verifyHeld,stageCheckpoint,promoteCheckpoint,sessionFor,
      source?.verifyExternalFence,source?.readPreparedV2,source?.auth?.getUser,source?.pool?.connect]
      .every(f=>typeof f==='function')&&source.db===undefined&&source.journal===undefined&&
    source.pool!==projectPool&&source.pool!==db&&source!==db&&
    ['serialize','deserialize','enableDefensive'].every(k=>typeof DatabaseSync.prototype[k]==='function'));
  const actors=admissions.map(a=>a.actor).sort();
  check(actors.every(uid)&&new Set(actors).size===actors.length);
  const providers={photoRegistry,readPhotoEvidence};
  const {auth,pool,publicationDirectory,sessionsForSite,readPreparedV2,verifyExternalFence,ttlMs}=source;
  const serviceOptions={pilot:fixed,auth,pool,publicationDirectory,sessionsForSite,readPreparedV2,verifyExternalFence,ttlMs};

  async function run(request,confirm){
    const ref=refOf(request.grant);
    check(uid(ref.operation)&&same(ref,{org,site,epoch,operation:ref.operation}));
    let prior;
    const held=async candidate=>check(await verifyHeld(structuredClone({ref,prior:pinOf(prior),
      candidate:candidate?pinOf(candidate):null}))===true);
    let next,staged=false,used=false;
    const projector=intentStore.projector({pilot:fixed,db,projectPool,
      async verifyHeld(head){
        if(!next){
          prior??=snapshot(await readCheckpoint({...ref}));
          check(same(head,prior.head));
          await held();
        }else{
          check(same(head,next.head));
          await held();
          if(!staged){
            check(await stageCheckpoint(structuredClone({ref,prior:pinOf(prior),checkpoint:next}))===true);
            const sealed=snapshot(await readStagedCheckpoint({...ref}));
            check(same(pinOf(sealed),pinOf(next))&&sealed.manifest===next.manifest);
            staged=true;
          }
          await held(next);
        }
        return true;
      },
      async replay(event){
        check(confirm&&!used&&same(refOf(event),ref)&&actors.includes(event.actor)&&
          Object.hasOwn(methods,event.kind)&&event.input.operation===ref.operation);
        used=true;
        const timing=journalTiming(event.timing);
        await held();
        const sql=new DatabaseSync(':memory:',{allowExtension:false});
        try{
          sql.deserialize(prior.image);
          sql.enableDefensive(true);
          sql.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=ON');
          sane(sql);
          const local=binding(sql);
          const {digest,...old}=prior.head;
          const keys=new Set(JSON.parse(prior.manifest).at(-1).map(pair=>pair[0]));
          const before=await collect(sql,local,old,prior.sourceGeneration,actors,keys,providers);
          check(before.manifest===prior.manifest&&digest===before.head.digest);
          const session=await sessionFor({...ref,actor:event.actor});
          check(session instanceof Request&&session.method==='POST'&&!session.signal.aborted);
          let reserved=false,confirmed;
          const journal={async reserve(claim){
            check(!reserved&&same(claim,{actor:event.actor,kind:event.kind,input:event.input,
              generation:prior.sourceGeneration}));
            await held();
            reserved=true;
            return {timing,async confirm(generation,result){
              check(!confirmed&&uid(generation)&&generation!==prior.sourceGeneration&&
                generation!==event.generation&&!session.signal.aborted);
              journalTiming(timing);
              confirmed={generation,result:structuredClone(result)};
            }};
          }};
          const service=createPlanService({...serviceOptions,db:local,journal});
          const response=await service.commands[methods[event.kind]](session,event.input,event.actor);
          check(reserved&&confirmed&&response.refresh==='published'&&response.generation===confirmed.generation&&
            same(response.result,confirmed.result));
          const scope={org,site,epoch,generation:event.generation,revision:String(BigInt(old.revision)+1n)};
          const {head,manifest,views}=await collect(sql,local,scope,confirmed.generation,actors,keys,providers);
          sane(sql);
          const image=sql.serialize();
          next={head,manifest,sourceGeneration:confirmed.generation,imageDigest:sha(image),image};
          check(!session.signal.aborted);
          journalTiming(timing);
          await held();
          return {priorManifest:prior.manifest,views,result:confirmed.result};
        }finally{sql.close();}
      }});
    if(!confirm)return await projector.approveTiming(request);
    const ack=await projector.confirmGeneration(request);
    check(used&&staged&&next&&ack.state==='projected'&&ack.operation===ref.operation&&
      ack.generation===next.head.generation&&ack.revision===next.head.revision&&ack.digest===next.head.digest);
    await held(next);
    check(await promoteCheckpoint(structuredClone({ref,prior:pinOf(prior),candidate:pinOf(next),ack}))===true);
    const active=snapshot(await readCheckpoint({...ref}));
    check(same(pinOf(active),pinOf(next))&&active.manifest===next.manifest);
    return ack;
  }
  // Process-local exclusion supplements the durable operator lock.
  let busy=false;
  const invoke=confirm=>safe(async input=>{
    check(!busy);
    busy=true;
    try{return await run(input,confirm);}finally{busy=false;}
  });
  return Object.freeze({approveTiming:invoke(false),confirmGeneration:invoke(true)});
}

// Private SQLite checkpoint mechanics shared with the compact verifier.
// These helpers have no network, SQL credentials or access to a live image.
export const checkpointReplay=Object.freeze({binding,snapshot,sane,collect,pinOf});
