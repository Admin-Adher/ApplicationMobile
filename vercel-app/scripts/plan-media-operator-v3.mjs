// Private preview operator. No package lifecycle hook, route, default mode,
// persistent receipt or customer data in logs. Invocation is opt-in only.
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual as same} from 'node:util';
import {randomUUID} from 'node:crypto';
import {id,uuid,safeKey,ref,validTag,validDate,metadata,okSize,localFile} from '../../cloudflare/plan-photo-types-v3.mjs';
import {copyLegacyPlanPhotos} from '../../cloudflare/plan-photo-copy-v3.mjs';

const check=ok=>{if(!ok)throw Error('CLOSED');};
const tag=s=>typeof s==='string'?s.replace(/^"([^"]+)"$/,'$1'):undefined;
const keys=(o,list)=>o&&typeof o==='object'&&!Array.isArray(o)&&same(Object.keys(o).sort(),[...list].sort());
const fields=['reserves','active','plans','pdfs','photos','legacy','local'];
const rowId=s=>id(s)&&!/[(),"\\]/.test(s);
const counts=()=>Object.fromEntries([...fields,'planRows','revisions','archived','deleted','localActive','localArchived','localDeleted',
  'pairs','pairsActive','pairsOnPlans','pairsUnassigned','pairsUnknownPlan','localUnassigned',
  'photoLinks','planLinks','linkedPhotos','linkedPlans','unmatched','ambiguous',
  'invalid','unreferenced','wrongPins','drift','sourceVerified','sourceMissing','sourceErrors',
  'photoHeads','photoMissing','photoErrors','photoMismatch','photoUnknownType','photoVerified',
  'planHeads','planMissing','planErrors','planMismatch','planUnknownType','planVerified',
  'newCopies','verifiedCopies','notReady','completed','failed'].map(name=>[name,0]));

function capability(env,args,now,verify){
  check(env.VERCEL==='1'&&env.VERCEL_ENV==='preview'&&
    (!env.VERCEL_TARGET_ENV||env.VERCEL_TARGET_ENV==='preview')&&
    /^[a-f0-9]{40}$/.test(env.VERCEL_GIT_COMMIT_SHA)&&!env.NODE_DEBUG);
  const raw=env.BUILDTRACK_PLAN_MEDIA_OPERATOR;
  check(typeof raw==='string'&&raw.length>0&&raw.length<=8192);
  const c=JSON.parse(raw);
  // Canonical compact JSON also rejects duplicate or escaped duplicate keys.
  const modes=verify?['verify-legacy-photos']:['audit','copy-legacy-photos'];
  check(JSON.stringify(c)===raw&&modes.includes(c.mode)&&same(args,['--'+c.mode]));
  const copy=c.mode!=='audit';
  const deferred=verify&&Object.hasOwn(c,'deferredCovers');
  check(keys(c,['org','site','sha','expiry','mode','expected',...(copy?['copies']:[]),...(verify?['baseline']:[]),...(deferred?['deferredCovers']:[])])&&
    c.sha===env.VERCEL_GIT_COMMIT_SHA&&uuid(c.org)&&rowId(c.site)&&
    Number.isSafeInteger(c.expiry)&&c.expiry>now&&c.expiry<=now+3600000&&
    keys(c.expected,fields)&&fields.every(f=>Number.isSafeInteger(c.expected[f])&&c.expected[f]>=0)&&
    c.expected.reserves>0&&c.expected.plans>0&&c.expected.active<=c.expected.reserves&&
    c.expected.pdfs<=c.expected.plans&&c.expected.legacy<=c.expected.photos);
  if(copy)check(c.expected.legacy===3&&Array.isArray(c.copies)&&c.copies.length===3&&
    c.copies.every(p=>keys(p,['asset','id','version','etag',...(p.excludeDeleted===true?['excludeDeleted']:[])])&&uuid(p.asset)&&uuid(p.id)&&id(p.version)&&validTag(p.etag))&&
    c.copies.filter(p=>p.excludeDeleted).length<=1&&new Set(c.copies.map(p=>p.asset)).size===3&&new Set(c.copies.map(p=>p.id)).size===3);
  if(verify)check(uuid(c.baseline)&&c.copies.filter(p=>p.excludeDeleted).length===1);
  if(deferred)check(Array.isArray(c.deferredCovers)&&c.deferredCovers.length===c.expected.local&&
    c.deferredCovers.length>0&&c.deferredCovers.length<=3&&
    c.deferredCovers.every(a=>keys(a,['reserve','plan','version','uri'])&&rowId(a.reserve)&&rowId(a.plan)&&
      Number.isSafeInteger(a.version)&&a.version>0&&id(a.uri)&&localFile(a.uri)));
  return c;
}

const spec={
  reserves:['id,organization_id,chantier_id,plan_id,archived_at,deleted_at,photo_uri,photos',['id']],
  site_plans:['id,organization_id,chantier_id,file_type,uri,deleted_at,file_deleted_at,replaced_by_plan_id,is_latest_revision',['id']],
  tenant_media_links:['organization_id,resource_type,resource_id,asset_id,slot',['resource_id','asset_id','slot']],
  tenant_media_objects:['id,organization_id,provider,bucket,object_key,status,deleted_at,legacy_url,etag,actual_size,content_type',['id']],
};

// Only read whitelisted fields. Exact independent counts guard against an API
// page limit. SQL scope is repeated locally before deriving any storage key.
async function readInventory({client,scope,signal,live}){
  const {org,site}=scope;
  async function pages(table,configure){
    const [projection,order]=spec[table];
    const columns=projection+(scope.deferredCovers&&table==='reserves'?',version,photo_annotations':'');
    const out=[];
    let total;
    do{
      live();
      let q=configure(client.from(table).select(columns,{count:'exact'}).eq('organization_id',org));
      for(const field of order)q=q.order(field,{ascending:true});
      const {error,data,count}=await q.range(out.length,out.length+199)
        .abortSignal(AbortSignal.any([signal,AbortSignal.timeout(20000)]));
      live();
      check(!error&&Array.isArray(data)&&Number.isSafeInteger(count)&&count>=0&&
        (total===undefined||total===count)&&out.length+data.length<=count&&(count===0||data.length>0));
      total=count;
      for(const row of data){
        check(row.organization_id===org&&columns.split(',').every(k=>Object.hasOwn(row,k)));
        out.push(row);
      }
    }while(out.length<total);
    check(new Set(out.map(row=>JSON.stringify(order.map(k=>row[k])))).size===total);
    return out;
  }
  async function bySite(table){
    const rows=await pages(table,q=>q.eq('chantier_id',site));
    check(rows.every(r=>rowId(r.id)&&r.chantier_id===site));
    return rows;
  }
  async function groups(values,fetchRows){
    const out=[];
    let batch=[],length=0;
    for(const value of values){
      const size=encodeURIComponent(value).length+3;
      if(length+size>2800||batch.length>=48){
        out.push(...await fetchRows(batch));batch=[];length=0;
      }
      batch.push(value);length+=size;
    }
    if(batch.length)out.push(...await fetchRows(batch));
    return out;
  }
  async function registry(type,rows){
    const links=await groups(rows.map(r=>r.id),async ids=>{
      const list=await pages('tenant_media_links',q=>q.eq('resource_type',type).in('resource_id',ids));
      check(list.every(l=>l.resource_type===type&&ids.includes(l.resource_id)&&uuid(l.asset_id)&&id(l.slot)));
      return list;
    });
    const assetIds=[...new Set(links.map(l=>l.asset_id))].sort();
    const assets=await groups(assetIds,async ids=>{
      const list=await pages('tenant_media_objects',q=>q.in('id',ids));
      check(list.every(a=>ids.includes(a.id)));
      return list;
    });
    return {links,assets,assetIds};
  }
  const reserves=await bySite('reserves');
  const sheets=await bySite('site_plans');
  const plans=sheets.filter(p=>p.deleted_at===null&&p.file_deleted_at===null&&
    p.replaced_by_plan_id===null&&p.is_latest_revision!==false&&['pdf','image'].includes(p.file_type));
  return {reserves,plans,planRows:sheets.length,revisions:sheets.filter(p=>p.replaced_by_plan_id!==null||p.is_latest_revision===false).length,photos:await registry('reserves',reserves),documents:await registry('site_plans',plans)};
}

function inspect(snapshot,n){
  const {reserves,plans,photos,documents}=snapshot;
  n.planRows=snapshot.planRows;n.revisions=snapshot.revisions;
  n.reserves=reserves.length;n.plans=plans.length;n.pdfs=plans.filter(p=>p.file_type==='pdf').length;
  n.linkedPhotos=photos.assets.length;n.linkedPlans=documents.assets.length;
  n.photoLinks=photos.links.length;n.planLinks=documents.links.length;
  const legacy=[],files=[],seenKeys=new Set(),planIds=new Set(plans.map(p=>p.id));
  function bind(registry,kind){
    const byId=new Map(registry.assets.map(a=>[a.id,a])),owners=new Map(),used=new Set();
    n.invalid+=registry.assetIds.length-byId.size;
    for(const link of registry.links){
      const entries=owners.get(link.resource_id)??[];
      entries.push(link);owners.set(link.resource_id,entries);
    }
    function match(row,uri,slots){
      if(!ref(uri)||(/^[a-z][a-z0-9+.-]*:/i.test(uri)&&!/^(?:btmedia|https):\/\//.test(uri))){n.invalid++;return;}
      const found=new Map();
      for(const l of owners.get(row.id)??[]){
        const a=byId.get(l.asset_id);
        if(!a||(slots&&!slots.has(l.slot)))continue;
        if(uri.startsWith('btmedia://')?uri==='btmedia://'+a.id:
          uri===a.legacy_url||(!uri.includes('://')&&uri.replace(/^\/?(photos|documents)\//i,'')===a.object_key))
          found.set(a.id,a);
      }
      if(found.size!==1){if(found.size)n.ambiguous++;else n.unmatched++;return;}
      const [asset]=found.values();
      if(used.has(asset.id)){if(kind==='plan')n.ambiguous++;return;}
      used.add(asset.id);
      if(asset.deleted_at!==null||asset.bucket!==(kind==='photo'?'photos':'documents')||
         !['legacy','ready'].includes(asset.status)||!safeKey(asset.object_key)){n.invalid++;return;}
      if(kind==='photo')n.photos++;
      if(kind==='photo'&&asset.provider==='supabase'&&asset.status==='legacy'){
        legacy.push(asset);n.legacy++;return;
      }
      if(asset.provider!=='r2'){n.invalid++;return;}
      if(seenKeys.has(asset.object_key)){n.ambiguous++;return;}
      seenKeys.add(asset.object_key);
      files.push({asset,kind,type:kind==='photo'||row.file_type==='image'?'image':'pdf'});
    }
    return {match,finish:()=>{n.unreferenced+=byId.size-used.size;}};
  }
  const pics=bind(photos,'photo'),docs=bind(documents,'plan');
  for(const row of reserves){
    const state=row.deleted_at!==null?'deleted':row.archived_at!==null?'archived':'active';
    n[state]++;
    const pairs=new Map();
    function add(uri,slot){
      if(typeof uri!=='string'||!uri){n.invalid++;return;}
      const slots=pairs.get(uri)??new Set(['auto']);
      slots.add(slot);
      if(slot!=='photo_uri')slots.add('photos');
      pairs.set(uri,slots);
    }
    if(row.photo_uri!=null&&row.photo_uri!=='')add(row.photo_uri,'photo_uri');
    if(Array.isArray(row.photos))row.photos.forEach((p,i)=>add(p?.uri,'photos:'+(i+1)));
    else if(row.photos!==null)n.invalid++;
    for(const [uri,slots] of pairs){
      n.pairs++;
      if(state==='active'){
        n.pairsActive++;
        if(planIds.has(row.plan_id))n.pairsOnPlans++;
        else if(row.plan_id===null)n.pairsUnassigned++;
        else n.pairsUnknownPlan++;
      }
      if(state==='deleted')n.pairsDeleted=(n.pairsDeleted??0)+1;
      if(state==='archived')n.pairsArchived=(n.pairsArchived??0)+1;
      if(localFile(uri)){
        n.local++;n[state==='active'?'localActive':state==='archived'?'localArchived':'localDeleted']++;
        if(state==='active'&&row.plan_id===null)n.localUnassigned++;
        continue;
      }
      pics.match(row,uri,slots);
    }
  }
  for(const p of plans)docs.match(p,p.uri);
  pics.finish();docs.finish();
  return {legacy,files};
}

async function heads({head,signal,live,verifiedPhotos},files,n){
  let index=0;
  async function worker(){
    while(index<files.length){
      live();
      const {kind,asset:a,type}=files[index++];
      n[kind+'Heads']++;
      let h;
      try{h=await head(a.object_key,AbortSignal.any([signal,AbortSignal.timeout(12000)]));}
      catch{n[kind+'Errors']++;continue;}
      live();
      if(h?.ok!==true){
        n[kind+(h?.status===404?'Missing':'Errors')]++;
        continue;
      }
      const mime=h.contentType??'application/octet-stream',unknown=mime==='application/octet-stream';
      if(unknown)n[kind+'UnknownType']++;
      const proof=kind==='photo'?metadata(h):undefined;
      const valid=validTag(h.etag)&&validDate(h.lastModified)&&!h.contentEncoding&&Number.isSafeInteger(h.size)&&h.size>0&&
        (a.etag==null||tag(a.etag)===h.etag)&&(a.actual_size==null||Number(a.actual_size)===h.size)&&
        (a.content_type==null||String(a.content_type).toLowerCase()===mime)&&
        (type==='pdf'?unknown||mime==='application/pdf':kind==='photo'?!!proof:unknown||/^image\/(?:png|jpeg|webp)$/.test(mime));
      if(valid&&proof)verifiedPhotos?.set(a.object_key,proof);
      n[kind+(valid?'Verified':'Mismatch')]++;
    }
  }
  await Promise.all(Array.from({length:Math.min(files.length,4)},worker));
}

async function info(ctx,a){
  ctx.live();
  const {data:x,error}=await ctx.client.storage.from('photos').info(a.object_key);
  ctx.live();
  if(error)return {missing:Number(error.status??error.statusCode)===404};
  const m=x?.metadata;
  const size=x?.size??m?.size,type=x?.contentType??m?.mimetype,etag=tag(x?.etag??x?.eTag??m?.eTag);
  check(uuid(x?.id)&&id(x.version)&&x.bucketId==='photos'&&x.name===a.object_key&&
    okSize(size)&&validTag(etag)&&['image/jpeg','image/webp','image/png'].includes(type)&&
    (m?.size==null||m.size===size)&&(m?.mimetype==null||m.mimetype===type)&&
    (m?.eTag==null||tag(m.eTag)===etag)&&(a.etag==null||tag(a.etag)===etag)&&
    (a.actual_size==null||Number(a.actual_size)===size)&&(a.content_type==null||a.content_type===type));
  return {object:{id:x.id,version:x.version,bucket_id:'photos',name:a.object_key,metadata:{size,mimetype:type,eTag:etag}}};
}
async function inspectSources(ctx,legacy,n){
  const objects=[];
  for(const a of legacy){
    ctx.live();
    try{
      const {object,missing}=await info(ctx,a);
      if(!object){n[missing?'sourceMissing':'sourceErrors']++;continue;}
      n.sourceVerified++;
      objects.push(object);
      if(ctx.scope.copies){
        const pin=ctx.scope.copies.find(p=>p.asset===a.id);
        if(!pin||pin.id!==object.id||pin.version!==object.version||pin.etag!==object.metadata.eTag)n.wrongPins++;
      }
    }catch{n.sourceErrors++;}
  }
  return objects;
}

async function copy(ctx,snapshot,legacy,objects,n){
  const {scope,live,signal,origin}=ctx;
  check(!n.drift&&!n.wrongPins&&n.sourceVerified===3&&legacy.length===3&&
    !n.invalid&&!n.ambiguous&&!n.unmatched&&typeof ctx.copyIO==='function');
  const current=await readInventory(ctx);
  if(!same(current,snapshot)){n.drift++;check(false);}
  live();
  // A deleted-only owner may be explicitly excluded. Still require the full
  // inventory and all pins to match, even for the object left in place.
  const excluded=scope.copies.find(p=>p.excludeDeleted);
  if(excluded){
    const owners=snapshot.photos.links.filter(l=>l.asset_id===excluded.asset);
    check(owners.length>0&&owners.every(l=>snapshot.reserves.some(r=>
      r.id===l.resource_id&&r.deleted_at!=null)));
    n.excludedDeleted=1;
  }
  const io=ctx.copyIO();
  const unchanged=async source=>{
    const a=legacy.find(item=>item.object_key===source.key);
    const object=objects.find(item=>item.name===source.key);
    check(a&&object&&source.id===object.id&&source.version===object.version&&source.etag===object.metadata.eTag);
    if(!same(object,(await info(ctx,a)).object)){n.drift++;check(false);}
    live();
  };
  let pending;
  const guarded={
    async read(host,source,s){
      check(host===origin);
      await unchanged(source);
      pending=source;
      const response=await io.read(origin,source,s);
      n.sourceStatus=response.status;
      n.tagMatch=Number(response.headers.get('etag')?.replace(/^"(.*)"$/,'$1')===source.etag);
      return response;
    },
    async createOnly(key,data,type,s){
      check(scope.mode==='copy-legacy-photos');
      // Check the source identity once more after downloading, before PUT.
      await unchanged(pending);
      s.throwIfAborted();
      const status=await io.createOnly(key,data,type,s);
      n.writeStatus=status;
      if([200,201,204].includes(status))n.newCopies++;
      return status;
    },
    async head(key,s){
      live();
      const h=await io.head(key,s);
      ctx.verifiedPhotos?.set(key,metadata(h));
      if(scope.mode==='verify-legacy-photos'&&h?.status===404)n.copyMissing++;
      return h;
    },
    get(key,etag,s){live();return io.get(key,etag,s);},
  };
  const assets=snapshot.photos.assets.filter(a=>a.id!==excluded?.asset);
  const links=snapshot.photos.links.filter(l=>l.asset_id!==excluded?.asset);
  const selected=objects.filter(o=>o.id!==excluded?.id);
  const registry={assets,links,expected:{photos:n.pairsActive,assets:assets.length,links:links.length}};
  // This operation makes no D1 claims. The opaque run ID exists only inside
  // the offline copy validator and never becomes a grant or a generation.
  const pilot={enabled:true,dataStore:'d1',syncLists:true,org:scope.org,site:scope.site,baseline:randomUUID()};
  const result=await copyLegacyPlanPhotos({mode:scope.mode,origin,pilot,io:guarded,expected:selected.length,signal},
    snapshot.reserves,registry,selected);
  check(result.receipts.length===selected.length&&result.receipts.every(r=>scope.copies.some(p=>!p.excludeDeleted&&
    p.asset===r.asset&&p.id===r.source&&p.version===r.version)));
  for(const a of legacy){
    const object=objects.find(item=>item.name===a.object_key);
    if(!same(object,(await info(ctx,a)).object)){n.drift++;check(false);}
  }
  n.verifiedCopies=result.receipts.length;
  return result;
}

// Enforce scope even on SDK retries. No storage listing, source mutation,
// redirect, anonymous request, public download or background refresh.
export function previewTransport(scope,signal,origin,account,bucket,live,send){
  const r2='https://'+account+'.r2.cloudflarestorage.com';
  return async(input,init)=>{
    live();
    const req=new Request(input,init),url=new URL(req.url);
    const method=req.method,path=url.pathname;
    check(!url.username&&!url.password&&!url.hash&&
      (url.origin===origin||url.origin===r2));
    const canCopy=scope.mode==='copy-legacy-photos';
    const verify=scope.mode==='verify-legacy-photos';
    const canRead=canCopy||verify;
    if(verify)check(method==='GET'||method==='HEAD');
    if(url.origin===origin){
      check(method==='GET'&&(
        /^\/rest\/v1\/(reserves|site_plans|tenant_media_links|tenant_media_objects)$/.test(path)&&
          (!verify||url.searchParams.get('organization_id')==='eq.'+scope.org)||
        path.startsWith('/storage/v1/object/info/photos/')||
        (canRead&&path.startsWith('/storage/v1/object/authenticated/photos/')&&
          (!verify||req.headers.has('if-match')))));
    }else{
      check(!url.search&&!req.headers.has('apikey')&&!/^Bearer /i.test(req.headers.get('authorization')??'')&&
        path.startsWith('/'+bucket+'/'));
      if(method!=='HEAD'){
        check(canRead&&scope.copies.some(p=>!p.excludeDeleted&&path.startsWith('/'+bucket+'/photos/plan-v3/'+scope.org+'/'+p.asset+'/'))&&
          /\/[a-f0-9]{64}\.(?:jpg|png|webp)$/.test(path)&&
          ((method==='GET'&&req.headers.has('if-match'))||(canCopy&&method==='PUT'&&req.headers.get('if-none-match')==='*')));
      }
    }
    const bounded=AbortSignal.any([signal,req.signal,AbortSignal.timeout(20000)]);
    bounded.throwIfAborted();
    return send(req,{cache:'no-store',redirect:'error',credentials:'omit',signal:bounded});
  };
}

async function connect({scope,signal,live}){
  const env=process.env;
  const origin=(env.NEXT_PUBLIC_SUPABASE_URL??env.EXPO_PUBLIC_SUPABASE_URL??'').trim();
  const account=env.R2_ACCOUNT_ID?.trim(),bucket=env.R2_BUCKET?.trim();
  check(/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(origin)&&
    !!account&&/^[a-f0-9]{32}$/.test(account)&&!!bucket&&/^[a-z0-9][a-z0-9-]*$/.test(bucket));
  const verify=scope.mode==='verify-legacy-photos';
  if(verify)check(scope.org===env.PLAN_READER_V3_ORG&&scope.site===env.PLAN_READER_V3_SITE);
  // The repository uses Next-style extensionless imports. Resolve only the
  // three known edges of the existing R2 modules under Node 22.15 and later.
  const {registerHooks}=await import('node:module');
  const r2=new URL('../lib/r2.ts',import.meta.url).href;
  const adapter=new URL('../lib/plan-photo-copy-io-v3.ts',import.meta.url).href;
  const hook=registerHooks({resolve(name,context,next){
    const from=context.parentURL;
    const known=(from===adapter&&name==='./r2')||((from===adapter||from===r2)&&name==='./r2-signing');
    return next(known?name+'.ts':name,context);
  }});
  let copyIO,head;
  try{
    const api=await import(r2);
    check(api.isR2Configured());
    head=api.headR2Object;
    if(scope.mode==='copy-legacy-photos'||verify){
      const make=(await import(adapter)).createPlanPhotoCopyIO;
      copyIO=verify?()=>{
        const {read,head,get}=make();
        return {read,head,get};
      }:make;
    }
  }finally{hook.deregister();}
  const {createServiceClient}=await import('../lib/server-auth.ts');
  live();
  const send=globalThis.fetch;
  globalThis.fetch=previewTransport(scope,signal,origin,account,bucket,live,send);
  try{
    const client=createServiceClient();
    check(client);
    return {client,head,origin,copyIO,dispose:()=>{globalThis.fetch=send;}};
  }catch{globalThis.fetch=send;throw Error('CLOSED');}
}

// Only this in-process entry point accepts a verification grant. There is
// no default connector, CLI switch, serialized registry or public route.
export async function verifyOperatorPhotos(env,args,open){
  let seed;
  const report=await execute(env,args,open,fn=>{seed=fn;});
  return {report,seed:report.failed||report.notReady?null:seed??null};
}

// Explicit private preview check. Never expose the seed capability or
// turn a successful storage verification into a publication decision.
export async function verifyPreviewInventory(){
  const {report}=await verifyOperatorPhotos(process.env,['--verify-legacy-photos'],connect);
  check(Object.values(report).every(v=>Number.isSafeInteger(v)&&v>=0));
  return report;
}

export async function runOperator(env,args,open){
  return execute(env,args,open);
}

async function execute(env,args,open,deliver){
  const n=counts();
  const verify=typeof deliver==='function';
  if(verify)Object.assign(n,{eligiblePairs:0,eligibleAssets:0,pendingFiles:0,deferredCovers:0,copyMissing:0,readyToSeed:0,
    pairsDeleted:0,pairsArchived:0,unassignedPairs:0,unassignedAssets:0,pendingUnassigned:0});
  let resources;
  n.progress=0;
  const abort=new AbortController();
  try{
    n.progress=1;
    const scope=capability(env,args,Date.now(),verify);
    const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(Math.max(0,scope.expiry-Date.now()))]);
    const live=()=>{
      const now=Date.now();
      check(!signal.aborted&&now<scope.expiry&&now>=scope.expiry-3600000);
    };
    live();
    n.progress=2;
    resources=await open({scope,signal,live});
    const ctx={...resources,scope,signal,live,verifiedPhotos:verify?new Map():undefined};
    n.progress=3;
    const snapshot=await readInventory(ctx);
    n.progress=4;
    const {files,legacy}=inspect(snapshot,n);
    n.drift=fields.filter(k=>scope.expected[k]!==n[k]).length;
    n.progress=5;
    await heads(ctx,files,n);
    n.progress=6;
    const objects=await inspectSources(ctx,legacy,n);
    live();
    n.progress=7;
    const result=scope.mode!=='audit'?await copy(ctx,snapshot,legacy,objects,n):null;
    n.progress=8;
    if(!same(snapshot,await readInventory(ctx)))n.drift++;
    live();
    if(verify){
      check(!n.drift&&!n.newCopies&&n.verifiedCopies===2&&n.excludedDeleted===1&&
        !n.photoErrors&&!n.photoMissing&&!n.photoMismatch&&!n.planErrors&&!n.planMissing&&!n.planMismatch);
      const {auditPlanPhotos,bindPhotoSeed}=await import('../../cloudflare/plan-photo-import-v3.mjs');
      const pilot={enabled:true,dataStore:'d1',syncLists:true,requirePhotoRegistry:true,
        org:scope.org,site:scope.site,baseline:scope.baseline};
      const {registry,receipts}=result;
      Object.assign(n,auditPlanPhotos(pilot,snapshot.reserves,snapshot.plans.map(p=>p.id),
        registry,receipts.map(r=>r.asset)));
      // Only a complete inventory can leave the diagnostic stage. Keep the
      // original active count, including every pending local reference.
      if(scope.deferredCovers){
        check(n.local===scope.deferredCovers.length&&n.pendingFiles===n.local&&n.localActive===n.local&&
          !n.invalid&&!n.ambiguous&&!n.unmatched&&!n.unreferenced&&!n.wrongPins&&!n.pairsUnknownPlan&&
          !n.copyMissing&&!n.pendingUnassigned&&n.eligiblePairs+n.pendingFiles===n.pairsActive&&
          n.unassignedPairs===n.pairsUnassigned);
        const {prepareDeferredCovers}=await import('../../cloudflare/plan-photo-deferred-v3.mjs');
        const prepared=prepareDeferredCovers(pilot,snapshot,registry,scope.deferredCovers,scope.expiry,ctx.verifiedPhotos);
        n.deferredCovers=prepared.deferredCovers;
        deliver(prepared.seed);
        n.readyToSeed=1;
      }else if(!n.local&&!n.pendingFiles&&!n.unreferenced&&!n.pairsUnknownPlan&&
        n.eligiblePairs===n.pairsActive&&n.unassignedPairs===n.pairsUnassigned){
        deliver(bindPhotoSeed(pilot,snapshot,registry,scope.expiry,ctx.verifiedPhotos));
        n.readyToSeed=1;
      }
      live();
    }
    n.progress=9;
    n.completed=1;
  }catch(error){
    n.failed=1;
    const stages=['PHOTO_COPY_SOURCE','PHOTO_COPY_LINK','PHOTO_COPY_HEADERS','PHOTO_COPY_BLOB',
      'PHOTO_COPY_HEAD','PHOTO_COPY_PUT','PHOTO_COPY_DIGEST','PHOTO_COPY_SIZE','PHOTO_COPY_TYPE',
      'PHOTO_COPY_DESTINATION','PHOTO_COPY_CONDITION','PHOTO_COPY_COLLISION','PHOTO_COPY_CONFIG',
      'PHOTO_COPY_REDIRECT','PHOTO_OBJECT','PHOTO_INVENTORY','ERR_MODULE_NOT_FOUND','ERR_UNKNOWN_FILE_EXTENSION','PHOTO_COPY_METADATA','PHOTO_COPY_INPUT',
      'PHOTO_COPY_MISSING','PHOTO_LINK','PHOTO_REFERENCE','PHOTO_COUNT','PHOTO_PLAN','PHOTO_HEAD'];
    n.failCode=Math.max(0,stages.indexOf(error?.message)+1,stages.indexOf(error?.code)+1);
  }
  finally{
    abort.abort();
    try{resources?.dispose?.();}catch{n.failed=1;}
  }
  if(n.drift||n.wrongPins)n.failed=1;
  // For verification, readiness means ready to seed, never published.
  if(verify&&n.failed)n.readyToSeed=0;
  n.notReady=Number(!!(n.failed||n.invalid||n.unmatched||n.ambiguous||n.local!==(n.deferredCovers??0)||n.pairsUnknownPlan||(verify?!n.readyToSeed:n.legacy)||
    n.photoErrors||n.photoMismatch||n.photoMissing||n.planErrors||n.planMismatch||n.planMissing));
  return n;
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  // Do not surface database errors, SDK warnings, paths or stack traces.
  for(const method of ['debug','info','log','warn','error','trace'])console[method]=()=>{};
  const result=await runOperator(process.env,process.argv.slice(2),connect);
  process.stdout.write(JSON.stringify(result)+'\n');
  process.exitCode=result.failed?1:0;
}
