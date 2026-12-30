// Scheduled trigger and one-message consumer. No HTTP, public endpoint,
// account login, role management or positive consent imports on this worker.
import {Buffer} from 'node:buffer';
import {createHmac,randomBytes} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {privateNoticeRecipients} from './plan-notice-import-v3.mjs';
import {createNoticeWorker} from './plan-notice-provider-v3.mjs';
import {uuid,id} from './plan-photo-types-v3.mjs';

const check=x=>{if(!x)throw Error('NOTICE_RUNTIME');};
const keys=(obj,list)=>obj&&Object.getPrototypeOf(obj)===Object.prototype&&same(Object.keys(obj).sort(),[...list].sort());

// Use the same scoped mapping for the private initial importer and every
// policy refresh. No vendor call per company or alias on the hot path.
export function createNoticeCompanyKey(key,{org,site,baseline}){
  check(uuid(org)&&id(site)&&uuid(baseline)&&typeof key==='string'&&/^[a-f0-9]{64}$/.test(key));
  const secret=Buffer.from(key,'hex');
  return input=>{
    check(input?.org===org&&input.site===site&&input.baseline===baseline&&
      ['company','alias'].includes(input.kind)&&id(input.value));
    return createHmac('sha256',secret)
      .update(JSON.stringify(['notice-company-v1',org,site,baseline,input.kind,input.value])).digest('hex');
  };
}

// The message body is the only value that crosses the Queue boundary.
// Even the cursor can contain a reserve ID. Bind the complete message to
// this deployment and pad before Web Crypto authentication and encryption.
export async function createNoticeQueueCipher(secret,pilot){
  check(typeof secret==='string'&&/^[a-f0-9]{64}$/.test(secret));
  const key=await crypto.subtle.importKey('raw',Buffer.from(secret,'hex'),'AES-GCM',false,['encrypt','decrypt']);
  const additionalData=Buffer.from(JSON.stringify(['private-notice-v1',pilot.org,pilot.site,pilot.baseline,
    pilot.noticeQueueName,pilot.noticeJobs,pilot.noticeExpo??null,pilot.privateOverduePush??null]));
  const params=iv=>({name:'AES-GCM',additionalData,iv,tagLength:128});
  const size=1152;
  async function seal(input){
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const text=Buffer.from(JSON.stringify(input));
    check(text.length<=size);
    const padded=Buffer.alloc(size,32);
    padded.set(text);
    const payload=await crypto.subtle.encrypt(params(iv),key,padded);
    return {v:1,payload:Buffer.concat([iv,new Uint8Array(payload)]).toString('base64url')};
  }
  async function open(message){
    check(keys(message,['v','payload'])&&message.v===1&&typeof message.payload==='string'&&message.payload.length<=1600);
    const bytes=Buffer.from(message.payload,'base64url');
    check(bytes.length===size+12+16&&bytes.toString('base64url')===message.payload);
    const plain=await crypto.subtle.decrypt(params(bytes.subarray(0,12)),key,bytes.subarray(12));
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(plain));
  }
  return Object.freeze({seal,open});
}

export function privateNoticePilot(env) {
  const raw=env.PLAN_NOTICE_PILOT;
  check(typeof raw==='string'&&raw.length>0&&raw.length<=32768);
  const c=JSON.parse(raw);
  check(JSON.stringify(c)===raw&&keys(c,['org','site','baseline','mode','noticeQueueName','noticeRecipients','expo','overdue'])&&
    uuid(c.org)&&uuid(c.baseline)&&id(c.site)&&['preview','active'].includes(c.mode)&&c.mode===env.PLAN_NOTICES_V3_MODE&&
    ['standard','bearer','vault'].includes(c.expo)&&['individual','summary'].includes(c.overdue)&&
    Array.isArray(c.noticeRecipients)&&c.noticeRecipients.length>0&&c.noticeRecipients.length<=64&&
    c.noticeRecipients.every(p=>keys(p,['actor','role','companyId','roleVersion']))&&
    typeof c.noticeQueueName==='string'&&/^[a-z0-9-]{1,63}$/.test(c.noticeQueueName));
  const {org,site,baseline,mode,noticeQueueName,noticeRecipients}=c;
  const pilot={org,site,baseline,noticeQueueName,noticeRecipients,
    enabled:true,dataStore:'d1',noticeImport:true,privateNotices:mode,noticeJobs:mode,
    noticeRelay:'d1',privateNoticeSource:'d1',noticeGateway:'private-v1',
    ...(c.expo==='vault'?{}:{noticeExpo:c.expo}),
    ...(c.overdue==='summary'?{privateOverduePush:'summary'}:{})};
  privateNoticeRecipients(pilot);
  return pilot;
}

function settings(env) {
  const pilot=privateNoticePilot(env);
  const db=env.PLAN_DB,authority=env.PLAN_NOTICE_AUTHORITY;
  const connectionString=env.PLAN_NOTICE_ACCOUNTS?.connectionString;
  const expoAccessToken=env.PLAN_NOTICE_EXPO_TOKEN;
  check(typeof db?.withSession==='function'&&typeof db?.prepare==='function'&&typeof db?.batch==='function'&&
    typeof authority?.history==='function'&&typeof authority.verifyNoticeFence==='function'&&
    typeof connectionString==='string'&&/^postgres(?:ql)?:\/\//.test(connectionString)&&
    (pilot.privateNotices==='active'&&pilot.noticeExpo==='bearer'?typeof expoAccessToken==='string'&&expoAccessToken!==env.PLAN_NOTICE_COMPANY_KEY
      :expoAccessToken===undefined));
  check(env.PLAN_NOTICE_QUEUE_KEY!==env.PLAN_NOTICE_COMPANY_KEY&&env.PLAN_NOTICE_QUEUE_KEY!==expoAccessToken&&
    typeof env.PLAN_NOTICE_QUEUE?.sendBatch==='function'&&typeof env.PLAN_NOTICE_QUEUE.send==='function');
  const companyKey=createNoticeCompanyKey(env.PLAN_NOTICE_COMPANY_KEY,pilot);
  return {pilot,db,authority,connectionString,expoAccessToken,companyKey};
}

export function createPrivateNoticeRuntime({Pool}){
  check(typeof Pool==='function');
  async function run(kind,input,env){
    try{
      const {pilot,db,authority,connectionString,expoAccessToken,companyKey}=settings(env);
      const cipher=await createNoticeQueueCipher(env.PLAN_NOTICE_QUEUE_KEY,pilot);
      if(kind==='queue'){
        check(input?.queue===pilot.noticeQueueName&&input.messages?.length===1);
        input={queue:input.queue,messages:[{body:await cipher.open(input.messages[0].body)}]};
      }
      const noticeQueue={
        async send(body){await env.PLAN_NOTICE_QUEUE.send(await cipher.seal(body));},
        async sendBatch(messages){
          const batch=await Promise.all(messages.map(async({body})=>({body:await cipher.seal(body)})));
          await env.PLAN_NOTICE_QUEUE.sendBatch(batch);
        },
      };
      const {org,site,baseline}=pilot;
      const request=Object.freeze({org,site,baseline,day:new Date().toISOString().slice(0,10),
        nonce:randomBytes(16).toString('hex')});
      const proof=await authority.history({...request});
      check(same(proof?.request,request)&&Number.isSafeInteger(proof.expires)&&proof.expires>Date.now()&&
        Array.isArray(proof.history?.slots)&&proof.history.slots.length<=8192);
      const history=structuredClone(proof.history);
      // Each invocation has a fresh, account-only primary connection. No
      // socket, transaction, account status or authorization cache is shared.
      const pool=new Pool({connectionString,max:1,connectionTimeoutMillis:3000,query_timeout:3000});
      try{
        let healthy=true;
        pool.on?.('error',()=>{healthy=false;});
        const verifyNoticeFence=async attempt=>{
          check(healthy&&proof.expires>Date.now());
          const result=await authority.verifyNoticeFence({...attempt});
          check(healthy&&Number.isSafeInteger(result?.expires));
          return {...result,expires:Math.min(proof.expires,result.expires)};
        };
        const worker=createNoticeWorker({pilot,db,pool,companyKey,verifyNoticeFence,expoAccessToken,
          legacyNoticeHistory:history,noticeQueue,noticeAuthority:authority});
        return await worker[kind](input);
      }finally{await pool.end();}
    }catch{throw Error('NOTICE_RUNTIME');}
  }
  return Object.freeze({scheduled:(event,env)=>run('scheduled',event,env),queue:(batch,env)=>run('queue',batch,env)});
}
