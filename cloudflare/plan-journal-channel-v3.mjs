// Fixed private control deployment only. Transport keys are distinct for
// each caller. Never install a DB credential or a user token on this link.
import {createHmac,createHash,timingSafeEqual,randomBytes} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {uuid,id} from './plan-photo-types-v3.mjs';
const methods=Object.freeze({
  record:['ingress',2060000,2000],receipt:['ingress',2048,2000],
  observe:['fence',4096,3000],approveTiming:['writer',4096,4000],
  confirmGeneration:['writer',12288,39000],confirmRenewal:['writer',4096,39000],
});
const fixed='/api/private/plan-journal-v3';
const deny=()=>{throw Error('PLAN_JOURNAL_CLOSED');};
const check=v=>{if(!v)deny();};
const hex=(s,n)=>typeof s==='string'&&s.length===n&&/^[a-f0-9]+$/.test(s);
const hash=s=>createHash('sha256').update(s).digest('hex');
const validMAC=(a,b)=>hex(a,64)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const tag=(key,...args)=>createHmac('sha256',Buffer.from(key,'hex'))
  .update(JSON.stringify(['bt-journal-channel-v1',...args])).digest('hex');
const pin=(config)=>{
  const {origin,digest,scope}=config;
  check(typeof origin==='string'&&/^https:\/\/[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.vercel\.app$/.test(origin)&&
    hash(origin)===digest&&uuid(scope?.org)&&id(scope.site)&&uuid(scope.epoch)&&
    same(scope,{org:scope.org,site:scope.site,epoch:scope.epoch}));
  return [origin+fixed,scope.org,scope.site,scope.epoch,digest];
};
function scoped([,org,site,epoch],method,p){
  const value=method==='observe'?{...p,epoch:p.baseline}:methods[method][0]==='writer'?p?.grant:p;
  check(value?.org===org&&value?.site===site&&value?.epoch===epoch);
}
const fresh=(start,max)=>Number.isSafeInteger(start)&&Date.now()>=start-1000&&Date.now()-start<max;
async function decode(message,max,signal){
  const size=message.headers.get('content-length');
  check(!message.bodyUsed&&message.body&&!message.headers.has('content-encoding')&&
    message.headers.get('content-type')==='application/json'&&
    (size===null||(/^[1-9]\d{0,6}$/.test(size)&&Number(size)<=max)));
  const reader=message.body.getReader(),blocks=[];
  let n=0;
  try{
    while(true){
      signal.throwIfAborted();
      const {value,done}=await reader.read();
      if(done)break;
      n+=value.length;
      check(value instanceof Uint8Array&&value.length>0&&n<=max);
      blocks.push(value);
    }
    check(n>0&&(!size||n===Number(size)));
    const buf=Buffer.concat(blocks,n),wire=buf.toString('utf8');
    check(Buffer.from(wire).equals(buf));
    return wire;
  }finally{void reader.cancel().catch(()=>{});}
}
function parse(wire){
  const p=JSON.parse(wire);
  check(p&&Object.getPrototypeOf(p)===Object.prototype&&JSON.stringify(p)===wire);
  return p;
}
const headers={'content-type':'application/json','cache-control':'private, no-store, no-transform','x-content-type-options':'nosniff'};
const closed=()=>new Response(null,{status:404,headers});
const cleanKey=(key,parts)=>hex(key,64)&&!parts.includes(key)&&!/^([a-f0-9])\1+$/.test(key);
const limited=async(ms,external,work)=>{
  const timer=AbortSignal.timeout(ms),signal=external?AbortSignal.any([external,timer]):timer;
  signal.throwIfAborted();
  let listener;
  try{
    const stop=new Promise((_,reject)=>{
      listener=()=>reject(Error('PLAN_JOURNAL_CLOSED'));
      signal.addEventListener('abort',listener,{once:true});
    });
    const output=await Promise.race([work(signal),stop]);
    signal.throwIfAborted();
    return output;
  }finally{signal.removeEventListener('abort',listener);}
};

// Exactly one capability per caller. No configurable request headers,
// redirects, retries, public alias selection or returned error content.
export function privateJournalClient(config,send=fetch){
  const parts=pin(config),{role,key,protection}=config;
  check(['ingress','writer','fence'].includes(role)&&cleanKey(key,parts)&&
    typeof protection==='string'&&/^[a-zA-Z0-9_-]{20,256}$/.test(protection)&&protection!==key&&
    typeof send==='function');
  const port={};
  for(const [name,[who,max,ms]] of Object.entries(methods)){
    if(role!==who||name==='confirmRenewal'&&config.renewal!=='journal-v1')continue;
    port[name]=async(input,external)=>{
      try{
        const at=Date.now(),nonce=randomBytes(16).toString('hex'),body=JSON.stringify(input);
        check(Buffer.byteLength(body)<=max&&same(parse(body),input));
        scoped(parts,name,input);
        const context=[...parts,name,at,nonce,hash(body)];
        return await limited(ms,external,async signal=>{
          const response=await send(parts[0],{method:'POST',body,signal,redirect:'error',cache:'no-store',
            credentials:'omit',referrerPolicy:'no-referrer',headers:{...headers,'accept-encoding':'identity',
              'x-vercel-protection-bypass':protection,'x-bt-call':name,'x-bt-at':String(at),
              'x-bt-nonce':nonce,'x-bt-request':tag(key,'POST',...context)}});
          if(response.status!==200||response.redirected||response.headers.has('location')||
            (response.url&&response.url!==parts[0])){
            void response.body?.cancel().catch(()=>{});deny();
          }
          const wire=await decode(response,16384,signal);
          check(fresh(at,ms)&&validMAC(response.headers.get('x-bt-answer'),tag(key,'ACK',...context,hash(wire))));
          return parse(wire);
        });
      }catch{deny();}
    };
  }
  return Object.freeze(port);
}

// Install on the private verifier only, behind deployment protection.
// The append-only intent and the primary projection transaction enforce
// once-only effects, including a duplicate delivery with an identical MAC.
export function privateJournalEndpoint(config,{port,projector,fence}){
  const parts=pin(config),{ingress,writer,fence:fenceKey}=config;
  const keys={ingress,writer,fence:fenceKey},keysList=Object.values(keys);
  check(keysList.every(k=>cleanKey(k,parts))&&new Set(keysList).size===3);
  const routes={ingress:port,writer:projector,fence};
  for(const [name,[who]] of Object.entries(methods)){
    if(name==='confirmRenewal'&&config.renewal!=='journal-v1')continue;
    check(typeof routes[who]?.[name]==='function');
  }
  return async request=>{
    try{
      const h=request.headers,name=h.get('x-bt-call'),timestamp=h.get('x-bt-at'),nonce=h.get('x-bt-nonce');
      check(request.method==='POST'&&request.url===parts[0]&&Object.hasOwn(methods,name)&&
        !h.has('authorization')&&!h.has('cookie')&&!h.has('origin')&&
        /^[1-9]\d{12}$/.test(timestamp??'')&&hex(nonce,32));
      check(name!=='confirmRenewal'||config.renewal==='journal-v1');
      const [who,max,ms]=methods[name],at=Number(timestamp),key=keys[who];
      check(fresh(at,2000));
      return await limited(ms,request.signal,async signal=>{
        const wire=await decode(request,max,signal);
        const ctx=[...parts,name,at,nonce,hash(wire)];
        check(validMAC(h.get('x-bt-request'),tag(key,'POST',...ctx))&&fresh(at,2000));
        const p=parse(wire);
        scoped(parts,name,p);
        signal.throwIfAborted();
        const value=await routes[who][name](p,signal);
        const answer=JSON.stringify(value);
        check(fresh(at,ms)&&Buffer.byteLength(answer)<=16384&&same(parse(answer),value));
        return new Response(answer,{status:200,headers:{...headers,'x-bt-answer':tag(key,'ACK',...ctx,hash(answer))}});
      });
    }catch{return closed();}
  };
}

// A partial link may never select the legacy path. The credential for
// deployment protection alone confers no application capability.
const sources={ingress:'PLAN_JOURNAL_READ_MINIMUM',fence:'PLAN_FENCE_SCOPE',writer:'PLAN_COMMAND_PILOT'};
export function configuredJournalPort(env,role,send=fetch){
  const names=Object.keys(env).filter(k=>k.startsWith('PLAN_CHANNEL_'));
  if(!names.length)return;
  check(Object.hasOwn(sources,role)&&names.length===5&&env.PLAN_CHANNEL_ROLE===role&&
    ['ROLE','ORIGIN','PIN','KEY','PROTECTION'].every(k=>names.includes('PLAN_CHANNEL_'+k))&&
    env.PLAN_JOURNAL_PROJECT_PG===undefined&&env.PLAN_JOURNAL_PROJECT===undefined&&
    env.PLAN_INTENT_KEY===undefined&&env.PLAN_INTENT_PG===undefined);
  const source=JSON.parse(env[sources[role]]);
  check(role==='fence'?source.journal==='independent-v1':env.PLAN_JOURNAL_MODE==='independent-v1');
  const scope={org:source.org,site:source.site,epoch:role==='ingress'?source.epoch:source.baseline};
  const key=env.PLAN_CHANNEL_KEY,protection=env.PLAN_CHANNEL_PROTECTION;
  check(!Object.keys(env).some(k=>!names.includes(k)&&
    /(?:SECRET|TOKEN|PASSWORD|_KEY|PROTECTION)/.test(k)&&(env[k]===key||env[k]===protection)));
  return privateJournalClient({scope,renewal:role==='writer'?env.PLAN_RENEW_MODE:undefined,origin:env.PLAN_CHANNEL_ORIGIN,digest:env.PLAN_CHANNEL_PIN,
    key,protection,role},send);
}
export function attachJournalPort(env,role,send=fetch){
  check(role==='writer'||role==='fence');
  const port=configuredJournalPort(env,role,send);
  if(!port)return env;
  const name=role==='writer'?'PLAN_JOURNAL_PROJECTION':'PLAN_JOURNAL_FENCE';
  check(env[name]===undefined);
  return {...env,[name]:port};
}
