// SQLite gate inside the producer itself. The application-specific driver
// executes effects in this object. It is never supplied over RPC.
import {randomBytes,randomUUID} from 'node:crypto';
import {id,uuid} from './plan-photo-types-v3.mjs';

const deny=()=>{throw Error('PLAN_RESOURCE_CLOSED');};
const check=v=>{if(!v)deny();};
const fields=['org','site','domain','resource','adapter'];
const exact=(v,keys)=>v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype&&
  Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const matches=(v,expected)=>Object.entries(expected).every(([k,s])=>v[k]===s);
const hex=s=>typeof s==='string'&&/^[a-f0-9]{32}$/.test(s);
const positive=n=>Number.isSafeInteger(n)&&n>0;
const nonce=()=>randomBytes(16).toString('hex');
const jobs=['media-jobs','legacy-jobs'];
const terminal=s=>s==='committed'||s==='declined';

export function createGuardedResource(storage,config,driver){
  check(exact(config,fields)&&uuid(config.org)&&id(config.site)&&uuid(config.adapter)&&
    typeof config.resource==='string'&&/^[a-z0-9-]{1,32}$/.test(config.resource)&&
    ['control','ingress','storage'].includes(config.domain)&&id(config.resource)&&
    ['takeOwnership','inspectOwnership','execute','resolve'].every(key=>typeof driver?.[key]==='function'));
  const scope=Object.freeze({...config}),raw=JSON.stringify(scope);
  // One object for all resources of a domain. Only identifiers in these
  // fixed statements are expanded. Scope, payloads and receipts stay bound.
  const prefix='r_'+scope.resource.replaceAll('-','_')+'_';
  const sql=(q,...args)=>storage.sql.exec(q.replace(/\b(producer|effects|unfinished)\b/g,
    name=>prefix+name),...args).toArray();
  const atom=fn=>storage.transactionSync(fn);
  atom(()=>{
    sql(`CREATE TABLE IF NOT EXISTS producer(
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), scope TEXT NOT NULL, installation TEXT NOT NULL,
      epoch TEXT, phase TEXT NOT NULL CHECK(phase IN ('taking','open','held')), baseline TEXT, hold TEXT)`);
    sql(`CREATE TABLE IF NOT EXISTS effects(
      token TEXT PRIMARY KEY, request TEXT UNIQUE NOT NULL, state TEXT NOT NULL
      CHECK(state IN ('pending','queued','issued','committed','declined')), expires INTEGER)`);
    sql("CREATE INDEX IF NOT EXISTS unfinished ON effects(state) WHERE state IN ('pending','queued','issued')");
  });
  const state=()=>{
    const [row]=sql('SELECT * FROM producer WHERE singleton=1');
    check(row?.scope===raw&&uuid(row.installation));
    return row;
  };
  const requireOwner=()=>{
    const row=state();
    check(row.phase!=='taking'&&uuid(row.epoch));
    return row;
  };
  const checkQuery=(q,extra)=>{
    check(exact(q,[...fields,...extra])&&matches(q,scope));
    return Object.freeze({...q});
  };
  const pending=()=>sql("SELECT token,request,state,expires FROM effects WHERE state IN ('pending','queued','issued') LIMIT 4");
  const assertHold=q=>{
    const row=requireOwner();
    check(row.phase==='held'&&row.hold===q.hold&&row.baseline===q.baseline);
  };
  const receipt=(q,row)=>{
    check(row&&row.request===q.request&&row.token===q.token&&row.state!=='pending');
    // Committed denotes production of the job or URL. Locally it remains
    // outstanding until the effect itself is irrevocably complete.
    return {...q,outcome:row.state==='declined'?'declined':'committed'};
  };
  const api=fn=>async(...args)=>{try{return await fn(...args);}catch{deny();}};

  // Private handoff, never a public "enable" operation. Before returning,
  // the driver must irreversibly fence the previous producer, revoke other
  // credentials and drain all pre-existing effects in this scope. If it
  // cannot do that, no receipt or admission is possible. Retrying a failed
  // handoff reuses the same installation, including after process death.
  const takeOwnership=api(async()=>{
    const installation=atom(()=>{
      if(!sql('SELECT 1 FROM producer LIMIT 1').length)
        sql("INSERT INTO producer(singleton,scope,installation,phase) VALUES(1,?,?,'taking')",raw,randomUUID());
      const row=state();
      check(row.phase==='taking');
      return row.installation;
    });
    const q=Object.freeze({...scope,installation,challenge:nonce()});
    const result=await driver.takeOwnership(q);
    check(exact(result,[...Object.keys(q),'epoch','inFlight'])&&matches(result,q)&&
      uuid(result.epoch)&&result.epoch!==installation&&result.inFlight===0);
    atom(()=>{
      const row=state();
      check(row.phase==='taking'&&row.installation===installation);
      sql("UPDATE producer SET epoch=?,phase='open' WHERE singleton=1",result.epoch);
    });
  });

  async function advance(row,body){
    const {epoch,installation}=requireOwner();
    const q=Object.freeze({...scope,epoch,installation,token:row.token,request:row.request,challenge:nonce()});
    const completing=body===undefined;
    // Expiration alone never settles a signed PUT. A provider can still
    // be finishing a request that began before the signature expired.
    if(row.state==='issued')check(positive(row.expires)&&Date.now()>row.expires);
    const result=completing?await driver.resolve(q):await driver.execute(q,body);
    check(exact(result,[...Object.keys(q),'outcome','expires'])&&matches(result,q));
    const {outcome,expires}=result;
    if(terminal(outcome)){
      check(expires===null);
      // A new asynchronous effect must be booked before its final receipt.
      if(!completing&&outcome==='committed')
        check(!jobs.includes(scope.resource)&&scope.resource!=='signed-uploads');
    }else if(outcome==='issued'){
      check(row.state==='pending'&&scope.resource==='signed-uploads'&&positive(expires));
    }else check(row.state==='pending'&&outcome==='queued'&&scope.resource!=='signed-uploads'&&expires===null);
    return atom(()=>{
      check(requireOwner().epoch===epoch);
      const updated=sql(`UPDATE effects SET state=?,expires=? WHERE token=? AND request=? AND state=?
        RETURNING request,token,state`,outcome,expires,row.token,row.request,row.state);
      check(updated.length===1);
      return updated[0];
    });
  }

  const applyWrite=api(async(input,body)=>{
    const q=checkQuery(input,['request','token']);
    check(uuid(q.request)&&hex(q.token)&&typeof body==='string'&&body.length>0&&body.length<=32768);
    const row=atom(()=>{
      check(requireOwner().phase==='open');
      return sql("INSERT INTO effects(token,request,state) VALUES(?,?,'pending') RETURNING token,request,state",
        q.token,q.request)[0];
    });
    return receipt(q,await advance(row,body));
  });

  const resolveWrite=api(async input=>{
    const q=checkQuery(input,['request','token','challenge']);
    check(uuid(q.request)&&hex(q.token)&&hex(q.challenge));
    const row=atom(()=>{
      requireOwner();
      // A delivery lost before admission is declined only by tombstoning
      // its exact token and request, so a delayed effect can never run.
      sql("INSERT INTO effects(token,request,state) VALUES(?,?,'declined') ON CONFLICT(token) DO NOTHING",q.token,q.request);
      const [current]=sql('SELECT * FROM effects WHERE token=?',q.token);
      check(current?.request===q.request);
      return current;
    });
    return receipt(q,row.state==='pending'?await advance(row):row);
  });

  const observe=async(q,round)=>{
    // A previous SQLite enrollment cannot vouch for an external owner
    // after recovery, credential rotation or loss of the backend lock.
    const {installation,epoch}=atom(()=>{assertHold(q);return requireOwner();});
    const probe=Object.freeze({...q,installation,epoch});
    const answer=round===undefined?await driver.inspectOwnership(probe):
      await driver.inspectOwnership(probe,round);
    check(exact(answer,[...Object.keys(probe),'inFlight'])&&matches(answer,probe)&&answer.inFlight===0);
    return atom(()=>{
      assertHold(q);
      const current=requireOwner();
      check(current.installation===installation&&current.epoch===epoch&&!pending().length);
      return {...q,status:'held',release:'quarantine-and-drain',observed:Date.now(),
        protectedThrough:Number.MAX_SAFE_INTEGER,inFlight:0};
    });
  };
  const probe=input=>{
    const q=checkQuery(input,['baseline','hold','challenge']);
    check(uuid(q.baseline)&&uuid(q.hold)&&hex(q.challenge));
    return q;
  };
  const blockWrites=api(async(input,round)=>{
    const q=probe(input);
    const rows=atom(()=>{
      const row=requireOwner();
      if(row.phase==='open')
        sql("UPDATE producer SET phase='held',baseline=?,hold=? WHERE singleton=1",q.baseline,q.hold);
      assertHold(q);
      return pending();
    });
    // The local gate stays locked on *all* failure paths, including a
    // partial batch, late acknowledgement, timeout or provider outage.
    const settled=await Promise.allSettled(rows.map(row=>advance(row)));
    check(settled.every(r=>r.status==='fulfilled'));
    return observe(q,round);
  });
  const inspectBlock=api((input,round)=>observe(probe(input),round));

  const assertOwned=()=>{requireOwner();};
  return Object.freeze({takeOwnership,assertOwned,adapter:Object.freeze({applyWrite,resolveWrite,blockWrites,inspectBlock})});
}
