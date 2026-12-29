// One private SQLite Durable Object per independently administered pilot
// domain. No TTL releases, public routes, caller-selected adapters or tokens
// authorizing a later write. Only forward() can dispatch a competing effect.
import {randomBytes,randomUUID} from 'node:crypto';
import {id,uuid} from './plan-photo-types-v3.mjs';
import {createGuardedResource} from './plan-exclusion-guard-v3.resource.mjs';

const resources={
  control:['d1-ddl','postgres-ddl','cutover','membership-writers','review-writers'],
  ingress:['legacy-routes','legacy-jobs','live-readers-only'],
  storage:['r2-writers','kv-writers','signed-uploads','media-jobs'],
};
const closed=()=>{throw Error('PLAN_EXCLUSION_CLOSED');};
const check=v=>{if(!v)closed();};
const plain=v=>v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype;
const exact=(v,keys)=>plain(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const matches=(v,fields)=>Object.entries(fields).every(([k,s])=>v[k]===s);
const nonce=()=>randomBytes(16).toString('hex');
const hex=s=>typeof s==='string'&&/^[0-9a-f]{32}$/.test(s);
const positive=n=>Number.isSafeInteger(n)&&n>0;
const fields=['org','site','domain'];
const stamp=(v,start)=>Number.isSafeInteger(v)&&v>=start-2000&&v<=Date.now()+2000;

// A binding is dedicated to a single resource. Never accept a hold ID,
// policy observation or in-flight count from an application or operator.
function configuration(env,methods=['applyWrite','resolveWrite','blockWrites','inspectBlock']){
  const raw=env.PLAN_GUARD_SCOPE;
  check(typeof raw==='string'&&raw.length<=2048);
  const scope=JSON.parse(raw);
  const journal=scope.journal==='independent-v1'&&scope.domain==='control';
  check(!journal||env.GUARD_D1_DDL===undefined);
  check(JSON.stringify(scope)===raw&&exact(scope,[...fields,'adapters',...(journal?['journal']:[])])&&uuid(scope.org)&&id(scope.site)&&
    typeof scope.domain==='string'&&Object.hasOwn(resources,scope.domain));
  const names=journal?resources.control.filter(x=>x!=='d1-ddl'):resources[scope.domain],bindings=new Map();
  check(exact(scope.adapters,names)&&names.every(k=>uuid(scope.adapters[k]))&&
    new Set(Object.values(scope.adapters)).size===names.length);
  for(const name of names){
    const binding=env['GUARD_'+name.replaceAll('-','_').toUpperCase()];
    check(methods.every(k=>typeof binding?.[k]==='function'));
    bindings.set(name,binding);
  }
  check(new Set(bindings.values()).size===names.length);
  const {org,site,domain}=scope;
  return {raw,scope:{org,site,domain},names,bindings,adapters:scope.adapters};
}

export function createExclusionGuard(storage,env){
  const {raw,scope,names,bindings,adapters}=configuration(env);
  const sql=(q,...args)=>storage.sql.exec(q,...args).toArray();
  const atom=fn=>storage.transactionSync(fn);
  atom(()=>{
    sql(`CREATE TABLE IF NOT EXISTS gate (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), scope TEXT NOT NULL,
      phase TEXT NOT NULL CHECK(phase IN ('open','closing','held','quarantined')),
      baseline TEXT, hold TEXT, deadline INTEGER, drained INTEGER)`);
    sql(`CREATE TABLE IF NOT EXISTS attempts (
      request TEXT PRIMARY KEY, resource TEXT NOT NULL, token TEXT NOT NULL UNIQUE,
      outcome TEXT NOT NULL CHECK(outcome IN ('pending','committed','declined')))`);
    sql("CREATE UNIQUE INDEX IF NOT EXISTS single_pending ON attempts(outcome) WHERE outcome='pending'");
  });
  const state=()=>{
    const [row]=sql('SELECT * FROM gate WHERE singleton=1');
    check(row?.scope===raw);
    return row;
  };
  const quiet=()=>check(!sql("SELECT 1 FROM attempts WHERE outcome='pending' LIMIT 1").length);
  function proof(input,phase){
    const row=state();
    check(row.phase===phase&&row.baseline===input.baseline&&uuid(row.hold)&&
      positive(row.deadline)&&row.deadline>Date.now());
    quiet();
    return row;
  }
  function finish(query,answer){
    check(exact(answer,[...Object.keys(query),'outcome'])&&matches(answer,query)&&
      ['committed','declined'].includes(answer.outcome));
    // Lost, late or conflicting acknowledgements never release another
    // request. No payload, destination or credentials are persisted here.
    atom(()=>{
      state();
      const rows=sql(`UPDATE attempts SET outcome=?
        WHERE request=? AND token=? AND resource=? AND outcome='pending' RETURNING request`,
        answer.outcome,query.request,query.token,query.resource);
      check(rows.length===1);
    });
    return {request:query.request,outcome:answer.outcome};
  }
  async function observe(row,method){
    const start=Date.now();
    // Fresh per call, including the two separate observations during a
    // drain. The operator and the caller cannot select a storage round.
    const round=scope.domain==='storage'?nonce():undefined;
    const checks=names.map(async resource=>{
      const query=Object.freeze({...scope,resource,adapter:adapters[resource],baseline:row.baseline,
        hold:row.hold,challenge:nonce()});
      const answer=round&&resource!=='kv-writers'
        ?await bindings.get(resource)[method](query,round)
        :await bindings.get(resource)[method](query);
      check(exact(answer,[...Object.keys(query),'status','observed','inFlight','protectedThrough','release'])&&
        matches(answer,query)&&answer.status==='held'&&answer.inFlight===0&&
        answer.release==='quarantine-and-drain'&&stamp(answer.observed,start)&&
        positive(answer.protectedThrough)&&answer.protectedThrough>=row.deadline);
    });
    let timer;
    try{
      await Promise.race([Promise.all(checks),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('TIMEOUT')),1800);
      })]);
      check(Date.now()>=start&&Date.now()-start<1800);
    }finally{clearTimeout(timer);}
  }

  return {
    // Bootstrap belongs only to the separate operator entry point. Empty
    // storage cannot serve a probe or infer an open state from the request.
    initialize(input){
      check(exact(input,fields)&&matches(input,scope));
      atom(()=>sql("INSERT INTO gate(singleton,scope,phase) VALUES(1,?,'open')",raw));
      return {phase:'open'};
    },

    async forward(input){
      check(exact(input,[...fields,'resource','request','body'])&&matches(input,scope));
      const {resource,request,body}=input;
      check(bindings.has(resource)&&uuid(request)&&typeof body==='string'&&body.length>0&&body.length<=32768);
      const query=Object.freeze({...scope,resource,request,adapter:adapters[resource],token:nonce()});
      atom(()=>{
        check(state().phase==='open');
        // One persisted intent BEFORE any I/O. A retry or competing request
        // cannot dispatch while this operation is running or uncertain.
        sql("INSERT INTO attempts VALUES(?,?,?,'pending')",request,resource,query.token);
      });
      return finish(query,await bindings.get(resource).applyWrite(query,body));
    },

    async reconcile(input){
      check(exact(input,[...fields,'resource','request'])&&matches(input,scope));
      const {resource,request}=input;
      check(bindings.has(resource)&&uuid(request));
      state();
      const [row]=sql("SELECT token FROM attempts WHERE request=? AND resource=? AND outcome='pending'",request,resource);
      check(hex(row?.token));
      // A missing event does not imply failure. resolveWrite must also
      // tombstone the token before returning a terminal decline.
      const query=Object.freeze({...scope,resource,request,adapter:adapters[resource],token:row.token,challenge:nonce()});
      return finish(query,await bindings.get(resource).resolveWrite(query));
    },

    close(input){
      check(exact(input,[...fields,'baseline','protectedThrough'])&&matches(input,scope));
      const {baseline,protectedThrough}=input;
      check(uuid(baseline)&&positive(protectedThrough)&&protectedThrough>Date.now());
      return atom(()=>{
        const row=state();
        if(row.phase==='closing'&&row.baseline===baseline&&row.deadline===protectedThrough)
          return {phase:'closing',hold:row.hold};
        check(row.phase==='open');
        const hold=randomUUID();
        sql("UPDATE gate SET phase='closing',baseline=?,hold=?,deadline=? WHERE singleton=1",baseline,hold,protectedThrough);
        return {phase:'closing',hold};
      });
    },

    async drain(input){
      check(exact(input,[...fields,'baseline','hold'])&&matches(input,scope)&&uuid(input.hold));
      const {baseline,hold}=input;
      const row=atom(()=>proof({baseline},'closing'));
      check(row.hold===hold);
      // A partially successful close remains closed and can only be
      // retried for this same hold. Verify each independent backend live.
      await observe(row,'blockWrites');
      await observe(row,'inspectBlock');
      return atom(()=>{
        check(proof({baseline},'closing').hold===hold);
        const drainedAt=Date.now();
        sql("UPDATE gate SET phase='held',drained=? WHERE singleton=1",drainedAt);
        return {phase:'held',hold,drainedAt};
      });
    },

    async inspectExclusion(input){
      check(exact(input,[...fields,'baseline','operation','nonce','challenge'])&&matches(input,scope)&&
        uuid(input.baseline)&&['authorize','mutate','publish'].includes(input.operation)&&
        hex(input.nonce)&&hex(input.challenge));
      const query=Object.freeze({...input});
      const row=atom(()=>proof(query,'held'));
      await observe(row,'inspectBlock');
      return atom(()=>{
        const end=proof(query,'held'),observed=Date.now();
        check(end.hold===row.hold&&end.deadline===row.deadline&&end.drained===row.drained&&
          positive(row.drained)&&row.drained<=observed&&observed<row.deadline);
        return {...query,observed,hold:row.hold,status:'held',release:'quarantine-and-drain',
          resources:[...names],drainedAt:row.drained,protectedThrough:row.deadline,inFlight:0};
      });
    },

    quarantine(input){
      check(exact(input,[...fields,'baseline','hold'])&&matches(input,scope)&&uuid(input.hold));
      return atom(()=>{
        const row=state();
        check(row.phase!=='open'&&input.baseline===row.baseline&&input.hold===row.hold);
        sql("UPDATE gate SET phase='quarantined' WHERE singleton=1");
        // Even old, still unexpired proofs cannot race a legacy re-opening.
        // Releasing real backends requires separate offline recovery.
        return {phase:'quarantined'};
      });
    }
  };
}

// The journal lives with the domain lock. Independently recheck custody
// at the enforcing system on each observation, even after a DO restart.
export function createDomainGuard(storage,env){
  const {raw,scope,names,bindings,adapters}=configuration(env,['takeOwnership','inspectOwnership','execute','resolve']);
  const context={PLAN_GUARD_SCOPE:raw},owners=new Map();
  for(const resource of names){
    const owner=createGuardedResource(storage,{...scope,resource,adapter:adapters[resource]},bindings.get(resource));
    context['GUARD_'+resource.replaceAll('-','_').toUpperCase()]=owner.adapter;
    owners.set(resource,owner);
  }
  const gate=createExclusionGuard(storage,context);
  return Object.freeze({...gate,initialize(input){
    for(const owner of owners.values())owner.assertOwned();
    return gate.initialize(input);
  },async enrollResource(input){
    check(exact(input,[...fields,'resource'])&&matches(input,scope)&&owners.has(input.resource));
    await owners.get(input.resource).takeOwnership();
  }});
}

// Never let a binding error, SQL, a request body or a secret escape over RPC.
export async function exclusionRpc(storage,env,method,input){
  try{
    check(['initialize','forward','reconcile','close','drain','inspectExclusion','quarantine'].includes(method));
    return await createExclusionGuard(storage,env)[method](input);
  }catch{closed();}
}
