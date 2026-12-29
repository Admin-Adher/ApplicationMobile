import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {id,uuid} from './plan-photo-types-v3.mjs';

const path='/api/cron/plan-fence-proof';
const hostHash='80dd8a25f79a16b03b1bb0a71d9abc60a23b6613a44acf3dd25d3ab7d718d94b';
const deny=()=>{throw Error('PLAN_FENCE_CLOSED');};
const check=v=>{if(!v)deny();};
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const validTime=n=>Number.isSafeInteger(n)&&n>0&&Math.abs(n-Date.now())<=2500;
const validEpoch=s=>typeof s==='string'&&s.length<=56&&uuid(s.slice(0,36))&&/^\/[1-9]\d{0,18}$/.test(s.slice(36));
const keys=['org','site','baseline'];
const pinned=origin=>typeof origin==='string'&&createHash('sha256').update(origin).digest('hex')===hostHash;
const separate=env=>!Object.keys(env).some(k=>k!=='PLAN_FENCE_SECRET'&&/(?:SECRET|TOKEN|_KEY)/.test(k)&&
  env[k]===env.PLAN_FENCE_SECRET);
function signature(scope,key,at,challenge){
  check(hex(key)&&uuid(scope.org)&&id(scope.site)&&uuid(scope.baseline)&&validTime(at)&&
    typeof challenge==='string'&&/^[a-f0-9]{32}$/.test(challenge));
  const parts=['bt-fence-v1',path,...keys.map(k=>scope[k]),at,challenge];
  return (...fields)=>createHmac('sha256',Buffer.from(key,'hex'))
    .update(JSON.stringify([...parts,...fields])).digest();
}
const matches=(actual,expected)=>hex(actual)&&timingSafeEqual(Buffer.from(actual,'hex'),expected);

// The only request data are a timestamp, one fresh challenge and a MAC.
// Request and response bind the independently configured scope. Neither
// side can ask the other to select a tenant, a query or a new server.
export async function fenceObservation(env,scope){
  try{
    const origin=env.PLAN_FENCE_ORIGIN;
    check(env.PLAN_FENCE_MODE==='epoch-v1'&&env.PLAN_FENCE_PG===undefined&&
      separate(env)&&pinned(origin));
    const challenge=randomBytes(16).toString('hex'),at=Date.now();
    const mac=signature(scope,env.PLAN_FENCE_SECRET,at,challenge);
    const reply=await fetch(origin+path,{method:'POST',redirect:'manual',cache:'no-store',
      signal:AbortSignal.timeout(2400),credentials:'omit',referrerPolicy:'no-referrer',
      headers:{'x-fence-at':String(at),'x-fence-challenge':challenge,'x-fence-proof':mac('POST').toString('hex')}});
    if(reply.body)await reply.body.cancel();
    const epoch=reply.headers.get('x-fence-epoch'),time=reply.headers.get('x-fence-time');
    check(reply.status===204&&!reply.redirected&&!reply.headers.has('location')&&
      (!reply.url||reply.url===origin+path)&&validTime(at)&&validEpoch(epoch)&&
      typeof time==='string'&&/^[1-9]\d{12}$/.test(time)&&validTime(Number(time))&&
      matches(reply.headers.get('x-fence-receipt'),mac('ACK',epoch,Number(time))));
    return epoch;
  }catch{deny();}
}

// This server-side method never exposes the service client to the Worker.
export async function answerFenceProbe(request,env,readPrimary){
  const reply=(status,headers={})=>new Response(null,{status,headers:{'Cache-Control':'private, no-store',...headers}});
  if(env.PLAN_FENCE_MODE!=='epoch-v1'||!hex(env.PLAN_FENCE_SECRET)||!env.PLAN_FENCE_TARGET||
    !separate(env))return reply(404);
  try{
    const raw=env.PLAN_FENCE_TARGET,scope=JSON.parse(raw);
    check(JSON.stringify(scope)===raw&&Object.keys(scope).length===3&&keys.every(k=>Object.hasOwn(scope,k)));
    const h=request.headers,ts=h.get('x-fence-at'),challenge=h.get('x-fence-challenge');
    const url=new URL(request.url);
    if(request.method!=='POST'||!pinned(url.origin)||url.pathname!==path||/[?#]/.test(request.url)||
      !/^[1-9]\d{12}$/.test(ts??'')||!validTime(Number(ts))||!/^[a-f0-9]{32}$/.test(challenge??'')||
      (h.has('content-length')&&h.get('content-length')!=='0'))return reply(403);
    const at=Number(ts),mac=signature(scope,env.PLAN_FENCE_SECRET,at,challenge);
    if(!matches(h.get('x-fence-proof'),mac('POST'))||request.bodyUsed)return reply(403);
    if(request.body){
      const reader=request.body.getReader();
      try{if(!(await reader.read()).done)return reply(403);}
      finally{void reader.cancel().catch(()=>{});}
    }
    const current=()=>check(!request.signal.aborted&&validTime(at)&&env.PLAN_FENCE_MODE==='epoch-v1'&&
      env.PLAN_FENCE_TARGET===raw&&matches(h.get('x-fence-proof'),signature(scope,env.PLAN_FENCE_SECRET,at,challenge)('POST')));
    current();
    const row=await readPrimary({p_org:scope.org,p_site:scope.site,p_baseline:scope.baseline,p_challenge:challenge});
    current();
    check(row&&Object.getPrototypeOf(row)===Object.prototype&&Object.keys(row).length===3&&
      row.challenge===challenge&&validEpoch(row.epoch)&&validTime(row.observed));
    return reply(204,{'x-fence-epoch':row.epoch,'x-fence-time':String(row.observed),
      'x-fence-receipt':mac('ACK',row.epoch,row.observed).toString('hex')});
  }catch{return reply(503);}
}
