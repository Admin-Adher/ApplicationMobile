// Server-only. Use an authenticated, independent, uncached pg.Pool to the
// primary. No journal credential or trusted minimum comes from the Worker.
// The caller must still check the live user, grants, revocations and deadlines.
import {createHash,randomBytes} from 'node:crypto';
import {id,uuid} from './plan-photo-types-v3.mjs';

const deny=()=>{throw Error('PLAN_JOURNAL_CLOSED');};
const check=v=>{if(!v)deny();};
const plain=v=>v!==null&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype;
const exact=(v,k)=>plain(v)&&Object.keys(v).length===k.length&&k.every(a=>Object.hasOwn(v,a));
const uid=v=>uuid(v)&&v!=='00000000-0000-0000-0000-000000000000';
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const sha=s=>createHash('sha256').update(s,'utf8').digest('hex');
const version=v=>typeof v==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(v)&&BigInt(v)<=9223372036854775807n;
const scopeKeys=['org','site','epoch','revision','generation'];
const headKeys=[...scopeKeys,'digest'];
const same=(a,b)=>headKeys.every(k=>a[k]===b[k]);
const maxBytes=1_048_576;
const bounded=s=>typeof s==='string'&&s.length>0&&s.length<=maxBytes&&Buffer.byteLength(s,'utf8')<=maxBytes;
const header=h=>['bt-plan-views-v1',h.org,h.site,h.epoch,h.revision,h.generation];
const validScope=h=>uid(h.org)&&id(h.site)&&uid(h.epoch)&&version(h.revision)&&uid(h.generation);
function head(h){
  check(exact(h,headKeys)&&validScope(h)&&hash(h.digest));
  return Object.freeze({...h});
}
function selection(h,q){
  check(exact(q,['actor','org','site','plan','compare'])&&q.org===h.org&&q.site===h.site&&
    uid(q.actor)&&id(q.plan)&&typeof q.compare==='boolean');
  return sha(JSON.stringify(['/private/plan-v3/read',q.actor,q.org,q.site,q.plan,q.compare]));
}
function projection(q,payload){
  check(bounded(payload));
  const data=JSON.parse(payload);
  check(exact(data,['visible','service'])&&JSON.stringify(data)===payload);
  const {visible:v,service:s}=data;
  check(plain(v)&&plain(s)&&v.actor===q.actor&&v.org===q.org&&v.site?.id===q.site&&v.plan?.id===q.plan&&
    s.authority?.user_id===q.actor&&s.authority?.organization_id===q.org&&s.authority?.membership_status==='active'&&
    s.project===q.site&&s.plan===q.plan);
  return data;
}
function index(entries,key){
  check(Array.isArray(entries)&&entries.length>0&&entries.length<=7500);
  let previous='',match;
  for(const entry of entries){
    check(Array.isArray(entry)&&entry.length===2&&hash(entry[0])&&hash(entry[1])&&previous<entry[0]);
    previous=entry[0];
    if(previous===key)match=entry[1];
  }
  return match;
}

// Build from independently authorized source views BEFORE committing their
// digest. Never certify a manifest calculated by the D1 reader itself.
// Iterate one view at a time so only hashes are kept for the whole site.
export function buildPlanJournalManifest(scope,views){
  try{
    check(exact(scope,scopeKeys)&&validScope(scope));
    const h=Object.freeze({...scope}),entries=[];
    for(const {query,payload} of views){
      check(entries.length<7500);
      const key=selection(h,query);
      projection(query,payload);
      entries.push([key,sha(payload)]);
    }
    entries.sort(([a],[b])=>a<b?-1:a>b?1:0);
    index(entries);
    const manifest=JSON.stringify([...header(h),entries]);
    check(bounded(manifest));
    return Object.freeze({manifest,head:head({...h,digest:sha(manifest)})});
  }catch{deny();}
}

function verifyBytes(h,q,key,candidate){
  check(exact(candidate,['generation','revision','manifest','payload']));
  const {generation,revision,manifest,payload}=candidate;
  check(generation===h.generation&&revision===h.revision&&bounded(manifest)&&sha(manifest)===h.digest);
  const document=JSON.parse(manifest),prefix=header(h);
  check(Array.isArray(document)&&document.length===prefix.length+1&&JSON.stringify(document)===manifest&&
    prefix.every((x,i)=>x===document[i])&&bounded(payload)&&index(document.at(-1),key)===sha(payload));
  return projection(q,payload);
}

// Separate autocommit statements. A read-only replica or retained repeatable
// snapshot cannot establish a primary observation across the Worker request.
const sql=`SELECT private.plan_v3_journal_read($1::uuid,$2::text,$3::text) AS proof
  WHERE NOT pg_is_in_recovery() AND current_setting('transaction_read_only')='off'
    AND current_setting('transaction_isolation')='read committed'`;
async function boundedCall(signal,ms,callback){
  check(!signal.aborted);
  const stop=new AbortController();
  const cancel=()=>stop.abort();
  let timer;
  try{
    const interrupted=new Promise((_,reject)=>{
      stop.signal.addEventListener('abort',()=>reject(Error('PLAN_JOURNAL_CLOSED')),{once:true});
      signal.addEventListener('abort',cancel,{once:true});
      timer=setTimeout(cancel,ms);
    });
    const result=await Promise.race([callback(stop.signal),interrupted]);
    check(!stop.signal.aborted);
    return result;
  }finally{clearTimeout(timer);signal.removeEventListener('abort',cancel);cancel();}
}

// The independently deployed floor survives cold starts. Keep this object
// per site and advance the external floor before any journal restore or epoch
// change. A process-local high-water mark cannot attest to a joint restore.
export function createPlanJournalReader({minimum,pool}){
  let highest=head(minimum);
  const {org,site,epoch}=highest;
  check(typeof pool?.query==='function');
  async function observe(signal){
    const challenge=randomBytes(16).toString('hex'),start=Date.now();
    const res=await boundedCall(signal,1100,()=>pool.query({text:sql,values:[org,site,challenge],query_timeout:1000}));
    const end=Date.now();
    check(end>=start&&end-start<=1100&&res.command==='SELECT'&&res.rowCount===1&&
      Array.isArray(res.rows)&&res.rows.length===1&&exact(res.rows[0],['proof']));
    const proof=res.rows[0].proof;
    check(exact(proof,[...headKeys,'challenge','observedAt'])&&proof.challenge===challenge&&
      Number.isSafeInteger(proof.observedAt)&&proof.observedAt>=start-1500&&proof.observedAt<=end+1500);
    const {observedAt,challenge:echo,...fields}=proof;
    const h=head(fields);
    check(h.org===org&&h.site===site&&h.epoch===epoch&&
      (BigInt(h.revision)>BigInt(highest.revision)||same(h,highest)));
    highest=h;
    return {h,observedAt,echo};
  }
  return Object.freeze({async read(query,load,signal){
    try{
      check(signal instanceof AbortSignal&&typeof load==='function');
      const started=Date.now(),key=selection(highest,query),q=Object.freeze({...query});
      const result=await boundedCall(signal,4200,async active=>{
        const first=await observe(active);
        check(!active.aborted);
        // No proof, expected digest, challenge or PostgreSQL access leaves
        // this process. Decode into a detached value before awaiting again.
        const candidate=await load(q,active);
        check(!active.aborted);
        const data=verifyBytes(first.h,q,key,candidate);
        const last=await observe(active);
        check(!active.aborted&&first.echo!==last.echo&&last.observedAt>=first.observedAt&&same(first.h,last.h));
        return {data,h:last.h};
      });
      const now=Date.now();
      check(!signal.aborted&&now>=started&&now-started<=4200&&same(highest,result.h));
      return result.data;
    }catch{deny();}
  }});
}
