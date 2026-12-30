// One immutable pilot, two disjoint domains. The old account only identifies
// the signer being drained. Only EU objects can satisfy document proofs.
import {createHash} from 'node:crypto';
import {jobHoldOrigin} from './plan-exclusion-jobs-v3.mjs';
import {commandStorage} from './plan-storage-client-v3.mjs';
const check=v=>{if(!v)throw Error('PLAN_STORAGE_CLOSED');};
const hash=x=>createHash('sha256').update(x).digest('hex');
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const short=s=>typeof s==='string'&&/^[a-f0-9]{32}$/.test(s);
const bucket=s=>typeof s==='string'&&/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(s);
const names=['PLAN_STORAGE_DUAL_MODE','PLAN_STORAGE_DUAL_PIN'];
const workerNames=names.concat('PLAN_STORAGE_DUAL_WRITER_ACCOUNT','PLAN_STORAGE_DUAL_WRITER_BUCKET',
  'PLAN_STORAGE_DUAL_SCOPE_PIN');

export function dualStorage(env,side){
  const server=side==='server',driver=side==='driver';
  check(server||driver||side==='publisher');
  const present=Object.keys(env).filter(k=>k.startsWith('PLAN_STORAGE_DUAL_'));
  if(!present.length){
    check(env.PLAN_PDF_EU_MODE!=='inventory-v1'&&env.PLAN_JOURNAL_MODE!=='independent-v1');
    return;
  }
  const expected=driver?workerNames:names,pin=env.PLAN_STORAGE_DUAL_PIN;
  check(present.length===expected.length&&present.every(k=>expected.includes(k))&&
    env.PLAN_STORAGE_DUAL_MODE==='eu-v1'&&hex(pin)&&hex(env.PLAN_HEAD_BATCH_PIN)&&
    pin!==env.PLAN_HEAD_BATCH_PIN&&pin!==env.PLAN_HEAD_BATCH_SECRET);
  if(!driver&&!server){
    check(jobHoldOrigin(env.PLAN_HEAD_BATCH_ORIGIN)&&env.PLAN_HEAD_BATCH_LAYERS==='packed-v1');
    return {pin};
  }
  const writer=server?env.R2_ACCOUNT_ID:env.PLAN_STORAGE_DUAL_WRITER_ACCOUNT;
  const old=server?env.R2_BUCKET:env.PLAN_STORAGE_DUAL_WRITER_BUCKET;
  const reader=server?env.BT_EU_ACCOUNT:env.PLAN_R2_ACCOUNT_ID;
  const plans=server?env.BT_EU_PLANS:env.PLAN_R2_BUCKET;
  const scope=server?env.BT_EU_SCOPE_PIN:env.PLAN_STORAGE_DUAL_SCOPE_PIN;
  const keys=env.PLAN_SOURCE_R2_KEYS,source=env.PLAN_SOURCE_R2_PIN;
  check(short(writer)&&short(reader)&&writer!==reader&&bucket(old)&&bucket(plans)&&hex(scope)&&
    typeof keys==='string'&&keys.length<=6500&&hash(keys)===source&&
    keys.split(',').every((k,i,list)=>hex(k)&&(!i||list[i-1]<k))&&
    hash(JSON.stringify(['eu-v1',writer,old,'eu',reader,plans,scope,source,env.PLAN_HEAD_BATCH_PIN]))===pin&&
    env.PLAN_STORAGE_UPLOAD_MODE==='source-seal-v1'&&env.PLAN_STORAGE_HEAD_MODE==='source-heads-v1'&&
    hex(env.PLAN_STORAGE_UPLOAD_SECRET)&&hex(env.PLAN_STORAGE_HEAD_SECRET)&&
    env.PLAN_STORAGE_UPLOAD_SECRET!==env.PLAN_STORAGE_HEAD_SECRET&&
    ['PLAN_R2_ACCESS_KEY_ID','PLAN_R2_SECRET_ACCESS_KEY','PLAN_OBJECTS','R2_JURISDICTION']
      .every(k=>env[k]===undefined));
  if(server){
    check(env.VERCEL_ENV==='production'&&!env.NODE_DEBUG&&env.PLAN_PDF_EU_MODE==='inventory-v1'&&
      env.BT_EU_MODE==='active'&&bucket(env.BT_EU_MEDIA)&&env.BT_EU_MEDIA!==plans&&
      env.PLAN_HEAD_BATCH_MODE==='active'&&env.PLAN_HEAD_BATCH_LAYERS==='packed-v1'&&
      ['PLAN_R2_ACCOUNT_ID','PLAN_R2_BUCKET','PLAN_R2_JURISDICTION','PLAN_PDF_EU_ACCOUNT',
       'PLAN_PDF_EU_BUCKET','PLAN_PDF_EU_ACCESS_KEY','PLAN_PDF_EU_SECRET'].every(k=>env[k]===undefined));
    for(const prefix of ['R2_','BT_EU_','PLAN_STORAGE_HEAD_']){
      const access=prefix+'ACCESS_KEY_ID',secret=prefix+'SECRET_ACCESS_KEY';
      check(short(env[access])&&hex(env[secret])&&Object.keys(env).every(k=>
        (k===access||env[k]!==env[access])&&(k===secret||env[k]!==env[secret])));
    }
  }else{
    check(env.PLAN_R2_JURISDICTION==='eu'&&jobHoldOrigin(env.PLAN_STORAGE_UPLOAD_ORIGIN)&&
      env.PLAN_STORAGE_UPLOAD_ORIGIN===env.PLAN_STORAGE_HEAD_ORIGIN&&
      Object.keys(env).every(k=>!k.startsWith('BT_EU_')&&!k.startsWith('R2_')&&
        !k.startsWith('PLAN_STORAGE_HEAD_ACCESS_')&&k!=='PLAN_STORAGE_HEAD_SECRET_ACCESS_KEY'));
  }
  return {pin,writer,old,reader,plans,scope};
}

// The build inventory is a server-side dependency. Never trust a request
// field, a suffix, just the count, or a superset of the approved documents.
export function dualDocuments(env,profile,rows,entries){
  check(Array.isArray(rows)&&rows.length>0&&rows.length<=2000&&hash(JSON.stringify(rows))===profile.scope);
  const documents=new Map();
  let prior='';
  for(const row of rows){
    check(Array.isArray(row)&&row.length===5&&hex(row[0])&&row[0]>prior&&hex(row[1])&&
      Number.isSafeInteger(row[2])&&row[2]>0&&short(row[3])&&typeof row[4]==='boolean');
    prior=row[0];
    if(row[4])documents.set(prior,{bytes:row[2],etag:row[3]});
  }
  check(documents.size>0&&[...documents.keys()].join(',')===env.PLAN_SOURCE_R2_KEYS);
  if(entries){
    const checked=new Set();
    for(const [,,key,etag] of entries){
      const fingerprint=hash(key);
      check(!checked.has(fingerprint)&&documents.get(fingerprint)?.etag===etag);
      checked.add(fingerprint);
    }
    check(checked.size===documents.size);
  }
  return documents;
}

export function euHeads(env,profile,rows,entries,publication,AwsClient,send,signal,fresh){
  const documents=dualDocuments(env,profile,rows,entries);
  const prefix=publication?'BT_EU_':'PLAN_STORAGE_HEAD_';
  const access=env[prefix+'ACCESS_KEY_ID'],secret=env[prefix+'SECRET_ACCESS_KEY'];
  const current=()=>{
    fresh();
    check(!signal.aborted&&dualStorage(env,'server')?.pin===profile.pin&&
      access===env[prefix+'ACCESS_KEY_ID']&&secret===env[prefix+'SECRET_ACCESS_KEY']);
  };
  const expected=new Map(entries.map(([,,key])=>[key,documents.get(hash(key))]));
  const storage=commandStorage({PLAN_R2_ACCOUNT_ID:profile.reader,PLAN_R2_BUCKET:profile.plans,
    PLAN_R2_JURISDICTION:'eu',PLAN_R2_ACCESS_KEY_ID:access,PLAN_R2_SECRET_ACCESS_KEY:secret},
    AwsClient,async request=>{
      current();
      const url=new URL(request.url);
      const signed=request.headers.get('authorization')?.match(/SignedHeaders=([^, ]+)/)?.[1]?.split(';');
      check(request.method==='HEAD'&&!request.body&&request.redirect==='manual'&&
        signed?.includes('host')&&signed.includes('if-match')&&!url.search&&!url.hash&&
        url.origin==='https://'+profile.reader+'.eu.r2.cloudflarestorage.com'&&
        url.pathname.startsWith('/'+profile.plans+'/'));
      const key=decodeURIComponent(url.pathname.slice(profile.plans.length+2)),entry=expected.get(key);
      check(entry&&expected.delete(key)&&request.headers.get('if-match')==='"'+entry.etag+'"');
      const response=await send(request,{signal:AbortSignal.any([signal,request.signal])});
      try{
        const h=response.headers;
        check(h.get('content-length')===String(entry.bytes)&&
          h.get('content-type')?.split(';')[0].trim().toLowerCase()==='application/pdf');
        current();
        return response;
      }catch(error){await response.body?.cancel().catch(()=>{});throw error;}
    });
  return {head:storage.head,finish(){current();check(!expected.size);}};
}
