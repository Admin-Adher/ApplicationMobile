// Server-only. Use an authenticated, independent, uncached pg.Pool to the
// primary. No journal credential or trusted minimum comes from the Worker.
// The caller must still check the live user, grants, revocations and deadlines.
import {createHash,randomBytes} from 'node:crypto';
import {progressSelection,progressProjection} from './plan-journal-progress-v3.mjs';
import {photoSelection,photoProjection} from './plan-journal-photo-v3.mjs';
import {syncSelection,syncProjection,syncBounded} from './plan-journal-sync-v3.mjs';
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
  if(plain(q)&&Object.hasOwn(q,'sourceRef'))return progressSelection(h,q);
  if(plain(q)&&Object.hasOwn(q,'kind'))return syncSelection(h,q);
  if(plain(q)&&Object.hasOwn(q,'photos'))return photoSelection(h,q);
  check(exact(q,['actor','org','site','plan','compare'])&&q.org===h.org&&q.site===h.site&&
    uid(q.actor)&&id(q.plan)&&typeof q.compare==='boolean');
  return sha(JSON.stringify(['/private/plan-v3/read',q.actor,q.org,q.site,q.plan,q.compare]));
}
function projection(q,payload,h){
  if(Object.hasOwn(q,'sourceRef'))return progressProjection(q,payload);
  if(Object.hasOwn(q,'kind'))return syncProjection(q,payload);
  if(Object.hasOwn(q,'photos'))return photoProjection(h,q,payload);
  check(bounded(payload));
  const data=JSON.parse(payload);
  check(exact(data,['visible','service'])&&JSON.stringify(data)===payload);
  const {visible:v,service:s}=data;
  check(plain(v)&&plain(s)&&v.actor===q.actor&&v.org===q.org&&v.site?.id===q.site&&v.plan?.id===q.plan&&
    s.authority?.user_id===q.actor&&s.authority?.organization_id===q.org&&s.authority?.membership_status==='active'&&
    s.project===q.site&&s.plan===q.plan);
  return data;
}
const candidateFields=['asset_id','organization_id','provider','bucket','object_key','status','legacy_url','resource_type','resource_id'];
const mediaRef=v=>typeof v==='string'&&v.length>0&&v.length<=4096&&v.trim()===v&&!/[\\?#\x00-\x1f\x7f\ud800-\udfff]/u.test(v);
function mediaSelection(h,q){
  check(exact(q,['actor','org','site','plans'])&&q.org===h.org&&q.site===h.site&&uid(q.actor)&&
    Array.isArray(q.plans)&&q.plans.length>0&&q.plans.length<=100);
  const plans=q.plans.map(p=>{
    check(exact(p,['id','ref'])&&id(p.id)&&mediaRef(p.ref));
    return Object.freeze({...p});
  });
  check(new Set(plans.map(p=>p.id)).size===plans.length);
  return Object.freeze({...q,plans:Object.freeze(plans)});
}

// A media leaf is optional. Only the trusted publisher can add one and only
// from a full, authorized PDF view with a separately approved grant deadline.
function mediaLeaf(q,a,grant){
  const {role,permissions,control,grantUntil}=grant;
  check(exact(a,['id','ref','candidate','revision'])&&id(a.id)&&mediaRef(a.ref)&&hash(a.revision)&&
    ['conducteur','chef_equipe','admin'].includes(role)&&plain(permissions)&&
    Object.values(permissions).every(v=>typeof v==='boolean')&&plain(control)&&control.enabled===true&&
    control.documents_private===true&&control.photos_private===true&&Number.isSafeInteger(grantUntil)&&grantUntil>0);
  const c=a.candidate;
  check(exact(c,candidateFields)&&uid(c.asset_id)&&c.organization_id===q.org&&c.provider==='r2'&&
    c.bucket==='documents'&&c.resource_type==='site_plans'&&c.resource_id===a.id&&
    ['ready','legacy'].includes(c.status)&&mediaRef(c.object_key)&&
    c.object_key.split('/').every(s=>s&&s!=='.'&&s!=='..')&&(c.legacy_url===null||mediaRef(c.legacy_url))&&
    (a.ref.startsWith('btmedia://')?a.ref==='btmedia://'+c.asset_id:
      a.ref===c.legacy_url||a.ref.replace(/^\/?(photos|documents)\//i,'')===c.object_key));
  const key=sha(JSON.stringify(['/private/plan-v3/media',q.actor,q.org,q.site,a.id,a.ref]));
  return [key,sha(JSON.stringify([key,role,permissions,control,grantUntil,a.revision,...candidateFields.map(k=>c[k])]))];
}
function authorizePdf(q,{visible:v,service:s},grantUntil){
  const p=v.plan,menu=v.plans?.filter(x=>x.id===q.plan);
  check(!q.compare&&Array.isArray(v.plans)&&menu.length===1&&menu[0].file_type==='pdf'&&
    menu[0].revision_number===p.revision_number&&p.revision_number===s.revision_number&&
    (s.revision_number===null||Number.isSafeInteger(s.revision_number))&&s.uploaded_at===p.uploaded_at&&
    id(s.uploaded_at)&&p.uri===s.uri&&Array.isArray(s.candidates)&&s.candidates.length===1);
  const candidate=s.candidates[0],prepared=s.prepared;
  check(prepared?.version===2&&prepared.assetId===candidate.asset_id&&prepared.manifest?.version===2&&
    typeof prepared.etag==='string'&&prepared.etag.length>0&&prepared.etag.length<=1024);
  const binding=sha(JSON.stringify([2,q.org,q.site,q.plan,candidate.asset_id,prepared.etag,1]));
  check(prepared.manifest.binding===binding);
  const revision=sha(JSON.stringify([1,binding,s.uploaded_at,s.revision_number]));
  return mediaLeaf(q,{id:q.plan,ref:p.uri,candidate,revision},{role:s.authority.role,
    permissions:s.authority.permissions_override,control:s.control,grantUntil});
}
function verifyMedia(h,q,entries,payload){
  const value=JSON.parse(payload);
  check(exact(value,['actor','org','site','role','control','validUntil','assets','permissions','grantUntil','generation'])&&
    JSON.stringify(value)===payload&&value.actor===q.actor&&value.org===q.org&&value.site===q.site&&
    value.generation===h.generation&&Array.isArray(value.assets)&&value.assets.length===q.plans.length&&
    Number.isSafeInteger(value.validUntil)&&value.validUntil>Date.now()&&value.validUntil<=value.grantUntil);
  const ids=new Set();
  for(const [i,a] of value.assets.entries()){
    check(a.id===q.plans[i].id&&a.ref===q.plans[i].ref);
    const [key,digest]=mediaLeaf(q,a,value);
    check(entries.get(key)===digest&&!ids.has(a.candidate.asset_id));
    ids.add(a.candidate.asset_id);
  }
  return value;
}

function index(entries){
  check(Array.isArray(entries)&&entries.length>0&&entries.length<=7500);
  let previous='';
  for(const entry of entries){
    check(Array.isArray(entry)&&entry.length===2&&hash(entry[0])&&hash(entry[1])&&previous<entry[0]);
    previous=entry[0];
  }
  return new Map(entries);
}

// Build from independently authorized source views BEFORE committing their
// digest. Never certify a manifest calculated by the D1 reader itself.
// Iterate one view at a time so only hashes are kept for the whole site.
export function buildPlanJournalManifest(scope,views){
  try{
    check(exact(scope,scopeKeys)&&validScope(scope));
    const h=Object.freeze({...scope}),entries=[];
    for(const {query,payload,mediaUntil} of views){
      check(entries.length<7500);
      const key=selection(h,query);
      const view=projection(query,payload,h);
      if(mediaUntil!==undefined)entries.push(authorizePdf(query,view,mediaUntil));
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
    prefix.every((x,i)=>x===document[i])&&
    (Object.hasOwn(q,'kind')||Object.hasOwn(q,'sourceRef')?syncBounded(payload):bounded(payload)));
  const entries=index(document.at(-1));
  if(key===null)return verifyMedia(h,q,entries,payload);
  check(entries.get(key)===sha(payload));
  return projection(q,payload,h);
}

// Separate autocommit statements. A read-only replica or retained repeatable
// snapshot cannot establish a primary observation across the Worker request.
const sql=`SELECT plan_journal_api_v3.plan_v3_journal_read($1::uuid,$2::text,$3::text) AS proof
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
  async function verified(query,load,signal,media){
    try{
      check(signal instanceof AbortSignal&&typeof load==='function');
      const started=Date.now(),key=media?null:selection(highest,query);
      const q=media?mediaSelection(highest,query):Object.freeze({...query});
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
  }
  return Object.freeze({
    // Server-only command control. This proof never authorizes a client read.
    async readHead(signal){
      try{
        check(signal instanceof AbortSignal);
        const {h}=await observe(signal);
        check(!signal.aborted&&same(highest,h));
        return h;
      }catch{deny();}
    },
    read:(q,load,signal)=>verified(q,load,signal,false),
    readMedia:(q,load,signal)=>verified(q,load,signal,true),
  });
}
