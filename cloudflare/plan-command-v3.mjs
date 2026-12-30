// Private command Worker only. No public SDK, generic RPC or loader endpoint.
// Construct once with the operator's bindings and the verified server pilot.
import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {signedBytes} from './plan-reader-v3.mjs';
import {createPlanService} from './plan-service-v3.mjs';
import {d1MutationRequest} from './plan-mutations-v3.mjs';
import {sheetRequest} from './plan-d1-sheet-v3.mjs';
import {assignedLift} from './plan-assigned-lift-v3.mjs';

const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(x);
const record=x=>!!x&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype;
const exact=(x,keys)=>record(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const headers={'Content-Type':'application/json','Cache-Control':'private, no-store',
  'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'};
const reject=(status=503)=>new Response(null,{status,headers});
const envelope=['org','site','actor','client','protocol','build','credential','input'];
const reserved=new Set(['org','site','organization_id','chantier_id','actor','sessionId',
  'permissions','permissionsOverride','credential','requestHash','commandSecret']);
function containsScope(value) {
  if(Array.isArray(value))return value.some(containsScope);
  return record(value)&&Object.entries(value).some(([key,child])=>reserved.has(key)||containsScope(child));
}

// Enforce the application input budget separately from the signed wrapper.
// 4,464 bytes of headroom preserves the 70,000-byte status wire limit.
// The journal independently checks the *resulting* full mobile projection.
const overhead=4464;
function permits(route,data) {
  const {input,org,site,actor}=data;
  if(route.kind==='readProgress')return exact(input,route.keys)&&typeof input.plan==='string'&&
    input.plan.length>0&&input.plan.length<=255&&typeof input.sourceRef==='string'&&
    input.sourceRef.length>0&&input.sourceRef.length<=4096;
  if(!exact(input,route.keys)||!uuid(input.operation)||
    Buffer.byteLength(JSON.stringify(input))>route.limit) return false;
  if(route.kind==='assignedLift')return true; // Validated separately without a client-supplied plan.
  try {
    if(route.kind==='annotatePlan'||route.kind==='applyProgress') {
      sheetRequest(route.kind,input);
      if(containsScope(input))return false;
      if(route.kind==='applyProgress'&&!input.changes.every(c=>
        exact(c,['target','key','before','after'])&&['elements','calibrations'].includes(c.target)&&
        ![c.before,c.after].some(v=>record(v)&&(Object.hasOwn(v,'price')||v.blockers?.length||
          v.mep?.responsibleId))))return false;
    } else {
      d1MutationRequest(route.kind,{...input,org,site});
      if((route.kind==='edit'||route.kind==='delete')&&input.baseVersion<1)return false;
      if(/[\x00-\x1f\x7f]/.test(input.reserve)) return false;
      if(route.kind==='status'&&input.event.actor_id!=null&&input.event.actor_id!==actor) return false;
    }
    return true;
  } catch {return false;}
}
function supported(policy,{protocol,client,build}) {
  const minProtocol=policy?.details?.minimum_media_protocol??1;
  const minBuild=policy?.details?.minimum_android_build??0;
  if(policy?.enabled!==true||!Number.isSafeInteger(minProtocol)||minProtocol<0||
    !Number.isSafeInteger(minBuild)||minBuild<0||Number(protocol)<minProtocol) return false;
  return client==='android'
    ? typeof build==='string'&&/^[1-9]\d{0,9}$/.test(build)&&Number(build)>=minBuild
    : build===null;
}

function commandRoutes(options,pilot) {
  const {commands,readProgress,rebuild}=createPlanService({...options,pilot});
  // No caller-controlled property lookup on commands: membership operations,
  // publication and bootstrap are deliberately unreachable from this Worker.
  const routes=new Map();
  function add(name,kind,send,fields,limit=65536) {
    routes.set('/private/plan-v3/'+name,{kind,send,keys:['operation',...fields],limit});
  }
  routes.set('/private/plan-v3/read-progress',{kind:'readProgress',send:readProgress,keys:['plan','sourceRef'],limit:16384});
  add('status','status',commands.changeReserveStatus,['reserve','event']);
  add('create','create',commands.createReserve,['reserve','plan','fields']);
  add('edit','edit',commands.editReserve,['reserve','baseVersion','patch']);
  add('delete','delete',commands.deleteReserve,['reserve','baseVersion','deletedAt'],4096);
  add('annotate','annotatePlan',commands.annotatePlan,['plan','added','removed']);
  add('progress','applyProgress',commands.applyProgress,['plan','sourceRef','changes'],1024000);
  if(options.assignedMode==='assigned-text-v1')
    add('assigned-lift','assignedLift',null,['reserve','baseVersion','fromStatus','reason'],4096);
  return {routes,rebuild};
}

export function createPlanCommandHandler(options) {
  const {db,commandSecret,readerSecret,syncSecret}=options;
  const pilot=structuredClone(options.pilot);
  if(pilot?.journal!==undefined&&options.assignedMode==='assigned-text-v1')throw Error('PLAN_JOURNAL_CLOSED');
  if(pilot?.dataStore!=='d1'||pilot.enabled!==true||pilot.syncLists!==true||
    typeof commandSecret!=='string'||!/^[a-f0-9]{64}$/.test(commandSecret)||
    commandSecret===readerSecret||commandSecret===syncSecret)throw Error('DISABLED');
  const {routes,rebuild}=commandRoutes(options,pilot);
  const controlled=pilot.journal==='independent-v1';
  const fields=controlled?[...envelope,'journal']:envelope;
  return async request=>{
    try {
      const path=new URL(request.url).pathname,route=routes.get(path);
      if(!route||request.signal.aborted||request.headers.has('content-encoding'))return reject(403);
      const mac=await signedBytes(request,commandSecret,path,route.limit+overhead);
      if(!mac)return reject(403);
      const token=/^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(request.headers.get('authorization')??'')?.[1];
      if(!token)return reject(403);
      let data;
      try {
        const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(mac.body);
        data=JSON.parse(raw);
        // Reject noncanonical JSON, including duplicate or escaped keys.
        if(!exact(data,fields)||JSON.stringify(data)!==raw)return reject(403);
      } catch {return reject(403);}
      const {actor,org,site,client,protocol,credential,input}=data;
      if(controlled&&(!exact(data.journal,['mode','epoch','previous'])||data.journal.mode!==pilot.journal||
         data.journal.epoch!==pilot.baseline||!uuid(data.journal.previous)||route.kind==='readProgress'||
         (client!=='web'&&client!=='android')))return reject(403);
      if(createHash('sha256').update(token).digest('hex')!==credential||
         org!==pilot.org||site!==pilot.site||!uuid(actor)||!['web','ios','android'].includes(client)||
         typeof protocol!=='string'||!/^[1-9]\d{0,7}$/.test(protocol)||!permits(route,data))return reject(403);
      if(route.kind==='assignedLift'){
        // A lost claim or acknowledgement is uncertain. Do not turn it
        // into a terminal 403 or fall through to a staff operation.
        const {result,refresh}=await assignedLift({...options,pilot},token,data,Number(mac.time)+20000,
          ()=>!request.signal.aborted,supported,rebuild);
        return Response.json({operation:input.operation,actor,refresh,result},{headers});
      }
      const row=await db.withSession('first-primary').prepare(`SELECT a.control FROM bt_grants a
        JOIN bt_generations g ON g.gen=a.gen WHERE g.org=? AND g.site=? AND a.actor=?
        AND g.state='active' AND min(g.valid_until,a.valid_until)>?`).bind(org,site,actor,Date.now()).first();
      if(!row)return reject(403);
      if(!supported(JSON.parse(row.control),data))return reject(426);
      // The service validates the actual bearer and session twice and binds
      // the expected actor before taking the mutation fence on every route.
      if(Math.abs(Date.now()-Number(mac.time))>20000||request.signal.aborted)return reject(403);
      if(route.kind==='readProgress') {
        const document=await route.send(request,input,actor);
        return Response.json({actor,org,site,...input,document},{headers});
      }
      // Pin the generation at the grant boundary, not just at the earlier
      // account lookup. The primary also checks this generation before CAS.
      if(controlled){
        const journal={reserve(claim){
          if(claim.generation!==data.journal.previous)throw Error('PLAN_JOURNAL_CLOSED');
          return options.journal.reserve(claim);
        }};
        const bound=commandRoutes({...options,journal},pilot).routes.get(path);
        const {result,refresh,generation}=await bound.send(request,input,actor);
        if(refresh!=='published'||!uuid(generation)||generation===data.journal.previous)return reject();
        return Response.json({operation:input.operation,actor,refresh,result,generation},{headers});
      }
      const {result,refresh}=await route.send(request,input,actor);
      return Response.json({operation:input.operation,actor,refresh,result},{headers});
    }catch{return reject();}
  };
}
