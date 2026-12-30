// Offline private process only. No Worker handler, RPC, token or release.
// The independently held freeze spans source collection, the operator's
// D1 ownership switch, both journal seeds, publication and mirror comparison.
// Finishing this function does not enroll the primary or open public reads.
import {isDeepStrictEqual as same} from 'node:util';
import {reserveInitialPlanTarget} from './plan-publisher-v3.mjs';
import {collectInitialPlanViews} from './plan-journal-source-v3.mjs';
import {importD1Journals} from './plan-d1-writer-v3.mjs';
import {createAccountDirectory} from './plan-d1-accounts-v3.mjs';
import {createD1Source} from './plan-d1-source-v3.mjs';
import {createPlanCoordinator} from './plan-coordinator-v3.mjs';
import {stageInitialPlanJournal} from './plan-journal-publish-v3.mjs';
import {id,uuid} from './plan-photo-types-v3.mjs';

const deny=()=>{throw Error('PLAN_INITIAL_CLOSED');};
const check=v=>{if(!v)deny();};
const locks=new WeakMap();

// Close only this exact reserved target on an ambiguous activation, keeping
// all seed, writer and manifest receipts for private operator reconciliation.
async function closeTarget(db,{org,site,generation}){
  const closed=await db.prepare(`UPDATE bt_generations SET state='blocked'
    WHERE org=? AND site=? AND gen=? AND state IN ('active','staging')`)
    .bind(org,site,generation).run();
  check(closed.success===true);
  const seen=await db.withSession('first-primary').prepare(`SELECT state FROM bt_generations
    WHERE org=? AND site=? AND gen=?`).bind(org,site,generation).first();
  check(seen===null||seen.state==='blocked');
}

// No mutable operator options survive into the publication closure. Never
// clone the branded transfer object itself for import: its original identity
// is part of the transfer verifier. Compare a separate immutable snapshot.
export async function prepareInitialPlanImport({options,inventory,collection,verifyHeld,photoSeed,createPdfIndex}){
  let releaseUnused;
  try{
    const pilot=structuredClone(options.pilot),input=structuredClone(collection.source);
    const {org,site,baseline,admissions}=pilot;
    const cfg=Object.freeze({...options,pilot}),{db,cutoverPool}=cfg;
    const frozen=structuredClone(inventory);
    check(pilot.enabled===true&&pilot.dataStore==='d1'&&pilot.journal==='independent-v1'&&
      pilot.syncLists===true&&pilot.requirePhotoRegistry===true&&cfg.renewFrom===undefined&&
      uuid(org)&&id(site)&&uuid(baseline)&&uuid(input.snapshotId)&&typeof verifyHeld==='function'&&
      input.org===org&&input.site===site&&input.epoch===baseline&&input.syncLists===true&&
      !Object.hasOwn(input,'generation')&&!Object.hasOwn(input,'revision')&&
      !Object.hasOwn(cfg,'generation')&&!Object.hasOwn(pilot,'generation')&&
      frozen.org===org&&frozen.site===site&&frozen.baseline===baseline&&
      cutoverPool&&cutoverPool!==cfg.pool&&typeof cutoverPool.connect==='function'&&
      Object.hasOwn(cfg,'deferredCovers')===(collection.deferredCovers!==undefined)&&
      typeof photoSeed==='function'&&(!Object.hasOwn(cfg,'deferredCovers')||photoSeed===cfg.deferredCovers));
    check(Array.isArray(input.approved)&&input.approved.length===admissions.length&&
      new Set(admissions.map(a=>a.actor)).size===admissions.length&&
      admissions.every(a=>input.approved.some(b=>a.actor===b.actor&&a.roleVersion===b.roleVersion&&
        a.companyId===b.companyId)));
    const held=async()=>{
      check(await verifyHeld(Object.freeze({org,site,epoch:baseline,snapshotId:input.snapshotId}))===true);
      return true;
    };
    await held();
    // This local reservation never writes or probes a target generation.
    // The D1 primary key and guarded INSERT are the durable allocation.
    let sites=locks.get(db);
    if(!sites){sites=new Set();locks.set(db,sites);}
    const key=JSON.stringify([org,site]);
    check(!sites.has(key));
    sites.add(key);
    releaseUnused=()=>sites.delete(key);
    const target=reserveInitialPlanTarget({db,org,site,baseline,approved:input.approved,verifyHeld:held});
    const {generation}=target;
    const scope=Object.freeze({org,site,epoch:baseline,generation,revision:'0'});
    const pdfIndex=createPdfIndex?.(scope);
    check(collection.pdfIndex===undefined&&(!createPdfIndex||
      typeof pdfIndex?.accept==='function'&&typeof pdfIndex?.finish==='function'));
    check(collection.progressSheets===undefined);
    const candidate=await collectInitialPlanViews({...collection,pdfIndex,source:{...input,generation},
      progressSheets:input.progress===true?frozen.sheets:undefined});
    const {digest,...actual}=candidate.head;
    check(same(actual,scope)&&/^[a-f0-9]{64}$/.test(digest)&&same(inventory,frozen));
    await held();
    const pdf=pdfIndex?.finish(structuredClone(candidate));
    const head=Object.freeze({...candidate.head});
    let spent=false;
    // The operator deliberately changes the existing ownership gate between
    // preparation and this call. No method here enables or disables D1.
    return Object.freeze({head,async importAndPublish(){
      check(!spent&&arguments.length===0);
      spent=true;
      let c,discard=true,scheduled=false;
      try{
        await held();
        check(same(inventory,frozen));
        // Original importer retains all transfer, per-account and SQL lock
        // checks, including the deferred-cover commit boundary.
        await importD1Journals(cfg,inventory);
        await held();
        c=await cutoverPool.connect();
        await c.query('BEGIN READ WRITE');
        await c.query("SET LOCAL statement_timeout='5s'");
        await c.query("SET LOCAL lock_timeout='400ms'");
        const lock=async()=>{
          const {rows}=await c.query('select private.plan_v3_d1_locked($1::uuid,$2::text,$3::uuid) as locked',
            [org,site,baseline]);
          check(rows?.length===1&&rows[0].locked===true);
          return held();
        };
        await lock();
        await photoSeed(cfg,structuredClone(frozen.reserves.reserves));
        await lock();
        const loader=createD1Source({...cfg,directory:createAccountDirectory(cfg)});
        const writer=createPlanCoordinator({db,source:loader});
        scheduled=true;
        const result=await target.publishOnce(writer,loader);
        check(result.gen===generation);
        await lock();
        const verified=await stageInitialPlanJournal({db,collectSource:async()=>structuredClone(candidate),
          verifyHeld:async proof=>same(proof,head)&&await lock()});
        check(same(verified,head));
        await lock();
        check((await c.query('COMMIT')).command==='COMMIT');
        await held();
        discard=false;
        return Object.freeze({head,...(pdf?{pdf}:{})});
      }catch{
        try{await c?.query('ROLLBACK');}catch{}
        if(scheduled){
          try{await closeTarget(db,scope);}catch{throw Error('PLAN_INITIAL_RECONCILE');}
        }
        deny();
      }finally{c?.release(discard);}
    }});
  }catch{
    // Nothing reached importD1Journals. A failed source read does not
    // permanently strand this process. An attempted import stays spent.
    releaseUnused?.();
    deny();
  }
}
