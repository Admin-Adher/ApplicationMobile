import assert from 'node:assert/strict';
import {generateKeySync,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {actor,org,site} from './plan-d1-fixture.mjs';
import {commandDigest} from './plan-journal-control-v3.mjs';
import {createPlanIntentStore} from './plan-journal-intent-store-v3.mjs';
import {buildPlanJournalManifest} from './plan-journal-projection-v3.mjs';
import {replayCommand,stores,viewsFromFixture} from './plan-journal-transition-fixture.mjs';

export const nonce=()=>randomBytes(16).toString('hex');
export const result=proof=>({command:'SELECT',rowCount:1,rows:[{proof}]});

// Deliberately separate database. A serialized queue models the transaction
// boundary and a losing concurrent creator never obtains a dispatch permit.
export function privateStore(t){
  const sql=new DatabaseSync(':memory:');
  sql.exec('CREATE TABLE private_records(id TEXT PRIMARY KEY,body TEXT NOT NULL)');
  t.after(()=>sql.close());
  let pending=Promise.resolve();
  const storage={transaction(fn,signal){
    const p=pending.then(async()=>{
      signal.throwIfAborted();
      sql.exec('BEGIN IMMEDIATE');
      try{
        const value=await fn({
          get:id=>sql.prepare('SELECT body FROM private_records WHERE id=?').get(id)?.body??null,
          count:prefix=>sql.prepare('SELECT count(*) n FROM private_records WHERE id GLOB ?').get(prefix+'*').n,
          create:(id,body)=>sql.prepare('INSERT INTO private_records VALUES (?,?)').run(id,body).changes===1,
        });
        signal.throwIfAborted();sql.exec('COMMIT');
        return value;
      }catch(e){sql.exec('ROLLBACK');throw e;}
    });
    pending=p.catch(()=>{});
    return p;
  }};
  return {storage,sql};
}

export async function provision(t){
  const {source,target,pilot,db,epoch,scope,previous,prior,operation,input,kind}=await stores(t);
  const {storage,sql}=privateStore(t);
  const ref={...scope,operation};
  const requestHash=commandDigest(scope,actor,kind,input);
  const grant={...ref,actor,kind,requestHash,expectedRevision:'0',nonce:nonce()};
  const claim={grant,previous,priorDigest:prior.head.digest};
  const {nonce:sqlNonce,...base}=grant;
  const intent={...base,previous,priorDigest:prior.head.digest,intentNonce:nonce()};
  const entry={...intent,inputJson:JSON.stringify(input)};
  const flags={pending:false,lose:false,head:prior.head,primary:{},projects:0,replays:0};
  const readPool={async query({text,values:[o,s,challenge]}){
    assert.match(text,/journal_read/);assert.deepEqual([o,s],[org,site]);
    if(flags.pending)throw Error('PENDING');
    return result({...flags.head,challenge,observedAt:Date.now()-1,...flags.primary});
  }};
  const settings={scope,key:generateKeySync('aes',{length:256}),readPool,storage,maxOperations:2,ttlMs:90000};
  const controller=createPlanIntentStore(settings);
  let candidate;
  const projectPool={async query(query,args){
    assert.match(query,/plan_v3_journal_project/);
    assert.deepEqual(args.slice(0,9),[org,site,epoch,operation,actor,kind,requestHash,'0',sqlNonce]);
    assert.ok(flags.pending);
    if(query.includes('NULL::uuid')){
      const challenge=args.at(-1).slice('inspect-v1:'.length);
      return result({...claim,challenge,observedAt:Date.now()});
    }
    assert.deepEqual(args.slice(9),[candidate.generation,candidate.digest]);
    assert.equal(target.sql.prepare('SELECT count(*) n FROM bt_plan_journal_manifests').get().n,1);
    flags.projects++;
    if(flags.before)throw Error('NOT_COMMITTED');
    flags.head=candidate;flags.pending=false;
    if(flags.lose)throw Error('ACK_LOST');
    return result({...grant,generation:candidate.generation,revision:'1',digest:candidate.digest,state:'projected'});
  }};
  const options={pilot,db,projectPool,
    async replay(event){
      flags.replays++;
      const output=await replayCommand(source,event.input,event.timing);
      const current={...scope,generation:event.generation,revision:'1'};
      const views=await viewsFromFixture(source,current);
      candidate=buildPlanJournalManifest(current,views).head;
      return {priorManifest:prior.manifest,views,result:output};
    },
    async verifyHeld(head){return head.revision==='0'?head.digest===prior.head.digest:head.digest===candidate.digest;}};
  const projector=controller.projector(options);
  async function prepare(){
    flags.pending=true;
    const {timing}=await projector.approveTiming(claim);
    const outcome=await replayCommand(target,input,timing);
    const generation=target.sql.prepare("SELECT gen FROM bt_generations WHERE state='active'").get().gen;
    return {...claim,generation,timing,result:outcome};
  }
  return {settings,controller,ref,entry,intent,grant,input,flags,projector,sql,prepare,options,actor};
}
