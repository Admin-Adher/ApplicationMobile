import {isDeepStrictEqual} from 'node:util';
import {planReaderSite,readPlanJson,signedReaderHeaders} from './plan-reader-v3';
import {checkPrivateMediaClient,type ServerAuthority} from './server-auth';

type Row = Record<string,unknown>;
type Language = 'fr'|'en'|'es';
type Format = 'global_reserves'|'individual_reserve'|'csv_reserves';
type Selection = [string,number][];
type Report = {type:Format;language:Language;site:string;selection:Selection};
type Service = {
  reauthenticate:()=>Promise<ServerAuthority|null>;
  photo:(request:Request,actor:string,generation:string)=>Promise<Response>;
  thumbnail:(bytes:Buffer)=>Promise<Buffer>;
  render:(type:Format,payload:{language:Language;chantierName:string;reserves:Row[];reserve?:Row;
    companyFilter:string;generatedAt:string})=>Promise<Uint8Array>;
};
const path='/private/plan-v3/reserve-report';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const endpoint=/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/;
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
  'Cross-Origin-Resource-Policy':'same-origin'};
const reject=(status=503)=>new Response(null,{status,headers});
const row=(x:unknown):x is Row=>!!x&&typeof x==='object'&&!Array.isArray(x);
const id=(x:unknown):x is string=>typeof x==='string'&&x.length>0&&x.length<=255&&x===x.trim()&&
  !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(x);
const live=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>Date.now();
const lang={fr:'Sélection de réserves · sans photos',en:'Selected issues · no photos',es:'Reservas seleccionadas · sin fotos'};

// Both sides of a partial rollout must select the guarded path. A stale
// client cannot opt into the legacy renderer by omitting the new envelope.
export function protectedReport(org:string|null,payload:unknown) {
  if(row(payload)&&(Object.hasOwn(payload,'reportV3')||payload.type==='csv_reserves'))return true;
  if(!org)return false;
  if(journalConfigured()&&(!process.env.PLAN_READER_V3_ORG||process.env.PLAN_READER_V3_ORG===org))return true;
  return org===process.env.NEXT_PUBLIC_PLAN_SYNC_V3_ORG||org===process.env.NEXT_PUBLIC_PLAN_WRITES_V3_ORG||
    org===process.env.NEXT_PUBLIC_PLAN_MEDIA_V3_ORG||org===process.env.NEXT_PUBLIC_PLAN_PHOTO_V3_ORG||
    (org===process.env.PLAN_READER_V3_ORG&&[process.env.PLAN_SYNC_V3_MODE,process.env.PLAN_MEDIA_V3_MODE,
      process.env.PLAN_PHOTO_V3_MODE,process.env.PLAN_WEB_MEDIA_V3_MODE,
      process.env.PLAN_WRITES_V3_MODE,process.env.PLAN_REPORT_V3_MODE,process.env.PLAN_REPORT_V3_NATIVE_MODE].includes('active'));
}

function input(payload:unknown,native:ServerAuthority|null):payload is Report {
  if(!row(payload)||Object.keys(payload).length!==(native?8:5)||payload.reportV3!==true||!id(payload.site)||
    (native&&(payload.owner!==native.userId||payload.org!==native.organizationId||payload.role!==native.role))||
    !['fr','en','es'].some(x=>x===payload.language)||
    !['global_reserves','individual_reserve','csv_reserves'].some(x=>x===payload.type)||
    !Array.isArray(payload.selection)||!payload.selection.length||payload.selection.length>2000||
    (payload.type==='individual_reserve'&&payload.selection.length!==1))return false;
  return payload.selection.every(x=>Array.isArray(x)&&x.length===2&&id(x[0])&&Number.isSafeInteger(x[1])&&x[1]>0)&&
    new Set(payload.selection.map(x=>x[0])).size===payload.selection.length;
}

function allowed(user:ServerAuthority|null,org:string):user is ServerAuthority {
  if(!user||!user.email||user.isPlatformAdmin||!uuid.test(user.userId)||user.organizationId!==org||
     user.membershipStatus!=='active'||!Number.isSafeInteger(user.roleVersion)||user.roleVersion<=0||
     !['admin','conducteur','chef_equipe'].includes(user.role)||!row(user.permissionsOverride)||
     !Object.values(user.permissionsOverride).every(x=>typeof x==='boolean'))return false;
  return Object.hasOwn(user.permissionsOverride,'canExport')
    ? user.permissionsOverride.canExport===true : ['admin','conducteur'].includes(user.role);
}

// Keep only display fields. In particular photo URLs, signatures and nested
// document metadata must never be copied into an HTML or CSV template.
function display(r:Row) {
  const item:Row={};
  for(const key of ['id','title','building','zone','level','description','company','deadline','status','priority',
    'created_at','closed_at','closed_by','plan_id','plan_name','plan_revision','kind']) {
    if(r[key]!=null&&typeof r[key]!=='string')throw Error('FIELD');
    item[key]=r[key];
  }
  if(!['open','in_progress','waiting','verification','closed'].includes(String(r.status))||
    (r.priority!=null&&!['low','medium','high','critical'].includes(String(r.priority))))throw Error('LABEL');
  if(r.plan_id!=null&&(!id(r.plan_id)||typeof r.plan_number!=='number'||!Number.isSafeInteger(r.plan_number)||
    r.plan_number<1))throw Error('NUMBER');
  if(r.plan_id==null&&(r.plan_name!=null||r.plan_revision!=null||r.plan_number!=null))throw Error('PLAN');
  item.version=r.version;
  item.plan_number=r.plan_id?r.plan_number:null;
  if(r.companies!=null&&(!Array.isArray(r.companies)||!r.companies.every(x=>typeof x==='string')))throw Error('COMPANY');
  item.companies=r.companies;
  item.company=r.company||(Array.isArray(r.companies)?r.companies[0]:undefined);
  item.createdAt=r.created_at;
  item.closedAt=r.closed_at;
  item.closedBy=r.closed_by;
  return item;
}

function annotation(value:unknown) {
  if(!row(value))throw Error('ANNOTATION');
  const pct=(n:unknown)=>{
    if(typeof n!=='number'||!Number.isFinite(n)||n<0||n>100)throw Error('POINT');
    return n;
  };
  const tool=value.tool??'dot';
  if(typeof tool!=='string'||!['dot','arrow','rect','text','measure','pen'].includes(tool)||
     (value.points!=null&&!Array.isArray(value.points)))throw Error('TOOL');
  const points=Array.isArray(value.points)?value.points.map(p=>{
    if(!row(p))throw Error('POINT');
    return {x:pct(p.x),y:pct(p.y)};
  }):[];
  const label=value.label||value.text||'';
  const strokeWidth=value.strokeWidth??8;
  if(typeof strokeWidth!=='number'||!Number.isFinite(strokeWidth)||strokeWidth<=0||
     (tool==='text'&&(typeof label!=='string'||!label.trim())))throw Error('ANNOTATION');
  if(typeof label!=='string'||(tool==='pen'&&!points.length))throw Error('ANNOTATION');
  // Never send CSS paint servers, document URLs or raw attributes into SVG.
  const color=typeof value.color==='string'&&/^#(?:[a-f0-9]{3}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(value.color)
    ?value.color:'#EF4444';
  return {tool,label,color,points,strokeWidth,coordSpace:value.coordSpace==='image'?'image':'legacy',x:pct(value.x??points[0]?.x),y:pct(value.y??points[0]?.y)};
}

async function individual(req:Request,site:string,r:Row,out:Row,service:Service,signal:AbortSignal,
  actor:string,generation:string) {
  if(r.history!=null&&!Array.isArray(r.history)||r.photos!=null&&!Array.isArray(r.photos))throw Error('FIELDS');
  out.history=Array.isArray(r.history)?r.history.map(h=>{
    if(!row(h)||!['createdAt','author','action'].every(k=>typeof h[k]==='string')||
       ['oldValue','newValue'].some(k=>h[k]!=null&&typeof h[k]!=='string'))throw Error('ENTRY');
    return Object.fromEntries(['createdAt','author','oldValue','newValue','action']
      .filter(k=>typeof h[k]==='string').map(k=>[k,h[k]]));
  }):[];
  const items=Array.isArray(r.photos)?[...r.photos]:[];
  // Older records may have a separate cover, or may repeat the first photo.
  if(r.photo_uri&&!items.some(p=>p?.uri===r.photo_uri))items.unshift({uri:r.photo_uri});
  // Refuse the entire sheet on overflow, omitted evidence or invalid metadata.
  if(!r.plan_id&&(items.length||(r.photo_annotations!=null&&
      (!Array.isArray(r.photo_annotations)||r.photo_annotations.length))))throw Error('PLAN');
  if(items.length>24)throw Error('COUNT');
  const evidence=items.map(p=>{
    if(!row(p)||typeof p.uri!=='string'||!p.uri||p.uri.length>4096||
       (p.kind!=null&&p.kind!=='defect'&&p.kind!=='resolution'))throw Error('PHOTO');
    const marks:unknown=p.annotations??(p.uri===r.photo_uri?r.photo_annotations:null);
    if(marks!=null&&!Array.isArray(marks))throw Error('ANNOTATIONS');
    return {uri:p.uri,kind:p.kind??'defect',annotations:Array.isArray(marks)?marks.map(annotation):[]};
  });
  let deadline=Number.MAX_SAFE_INTEGER;
  let budget=3145728;
  const photos=[];
  for(const p of evidence){
    if(!live(deadline))throw Error('EXPIRED');
    signal.throwIfAborted();
    const h=new Headers({'Content-Type':'application/json'});
    for(const k of ['authorization','origin','sec-fetch-site','x-buildtrack-client','x-buildtrack-media-protocol',
      'x-buildtrack-build','x-buildtrack-client-version']){
      const value=req.headers.get(k);
      if(value)h.set(k,value);
    }
    const response=await service.photo(new Request(new URL('/api/plan-photo-v3',req.url),{
      method:'POST',headers:h,signal,body:JSON.stringify({site,reserve:r.id,ref:p.uri})}),actor,generation);
    const mime=response.headers.get('content-type');
    const until=Number(response.headers.get('x-bt-photo-until'));
    if(response.status!==200||response.redirected||!mime||!/^image\/(jpeg|png|webp)$/.test(mime)||!live(until)){
      await response.body?.cancel();
      throw Error('PHOTO');
    }
    const bytes=Buffer.from(await response.arrayBuffer());
    if(!bytes.length||bytes.length>4194304)throw Error('PHOTO');
    signal.throwIfAborted();
    const jpeg=await service.thumbnail(bytes);
    if(!jpeg.length||jpeg.length>budget)throw Error('SIZE');
    budget-=jpeg.length;
    deadline=Math.min(deadline,until);
    photos.push({...p,uri:'data:image/jpeg;base64,'+jpeg.toString('base64')});
  }
  out.photos=photos;
  return deadline;
}

function journalConfigured(){
  return process.env.PLAN_JOURNAL_SYNC_MODE!==undefined||process.env.PLAN_JOURNAL_PHOTO_MODE!==undefined||
    process.env.PLAN_JOURNAL_READ_MODE!==undefined||process.env.PLAN_JOURNAL_READ_PG!==undefined||
    process.env.PLAN_JOURNAL_READ_MINIMUM!==undefined;
}
function ensure(ok:unknown):asserts ok {if(!ok)throw Error('REPORT_CLOSED');}

async function beforeDeadline<T>(signal:AbortSignal,deadline:number,work:(active:AbortSignal)=>Promise<T>){
  ensure(!signal.aborted&&live(deadline));
  const active=AbortSignal.any([signal,AbortSignal.timeout(Math.max(0,Math.min(52000,deadline-Date.now())))]);
  let stop=()=>{};
  const closed=new Promise<never>((_,reject)=>{
    stop=()=>reject(Error('REPORT_CLOSED'));
    active.addEventListener('abort',stop,{once:true});
  });
  try{
    const data=await Promise.race([work(active),closed]);
    ensure(!active.aborted&&live(deadline));
    return data;
  }finally{active.removeEventListener('abort',stop);}
}

// Read full server-authorized views on both sides of rendering. No caller
// row, revision hint or Worker-generated report is used in this branch.
function journalReportSource(req:Request,user:ServerAuthority,org:string,site:string,origin:string,syncKey:string){
  const readKey=process.env.BUILDTRACK_PLAN_READER_SECRET;
  const token=req.headers.get('authorization')?.match(/^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/)?.[1];
  ensure(token&&readKey&&/^[a-f0-9]{64}$/.test(readKey)&&readKey!==syncKey);
  const claims=JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString('utf8'));
  // The account and Worker authenticate the bearer. This only shortens the
  // lifetime of the report if the session would expire earlier.
  const actor=user.userId;
  let deadline=claims.exp*1000;
  ensure(claims.sub===actor&&Number.isSafeInteger(claims.exp)&&live(deadline));
  const ready=()=>process.env.PLAN_JOURNAL_SYNC_MODE==='complete-v1'&&process.env.PLAN_JOURNAL_READ_MODE==='primary-v1'&&
    !!process.env.PLAN_JOURNAL_READ_PG&&!!process.env.PLAN_JOURNAL_READ_MINIMUM&&
    process.env.PLAN_LIVE_READS_V3_MODE==='active'&&process.env.PLAN_READER_V3_MODE==='active'&&
    process.env.PLAN_SYNC_V3_MODE==='active'&&process.env.PLAN_REPORT_V3_MODE==='active'&&
    process.env.PLAN_READER_V3_ORG===org&&planReaderSite()===site&&
    process.env.BUILDTRACK_PLAN_READER_ORIGIN===origin&&process.env.BUILDTRACK_PLAN_SYNC_ORIGIN===origin&&
    process.env.BUILDTRACK_PLAN_SYNC_SECRET===syncKey&&process.env.BUILDTRACK_PLAN_READER_SECRET===readKey&&
    process.env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN===origin;
  ensure(ready());
  let stamp:string|undefined;
  return async(report:Row,signal:AbortSignal)=>{
    const [{primaryJournalReader},{reportData}]=await Promise.all([
      import('./plan-journal-primary-v3.mjs'),import('../../cloudflare/plan-sync-reader-v3.mjs')]);
    const reader=primaryJournalReader();
    const fresh=()=>ensure(ready()&&reader===primaryJournalReader()&&!signal.aborted&&live(deadline));
    let generation='';
    const view=async(selector:{kind:'reserves'|'site_plans'}|{plan:string;compare:false}):Promise<Row>=>{
      fresh();
      const query={actor,org,site,...selector},sync='kind' in selector;
      const body=JSON.stringify(sync?{...query,known:{}}:query);
      const route=sync?'/private/plan-v3/sync':'/private/plan-v3/read';
      const key=sync?syncKey:readKey;
      const value=await reader.read(query,async(_:unknown,active:AbortSignal)=>{
        fresh();
        const response=await fetch(origin+route,{method:'POST',body,signal:active,cache:'no-store',
          redirect:'error',credentials:'omit',headers:signedReaderHeaders(origin,key,route,body,token)});
        const until=response.headers.get('x-bt-journal-until');
        if(!until||!/^\d{13}$/.test(until)||!live(Number(until))||response.headers.get('x-bt-journal-export')!=='1'){
          void response.body?.cancel().catch(()=>{});
          throw Error('REPORT_CLOSED');
        }
        deadline=Math.min(deadline,Number(until));
        const envelope=await readPlanJson(response,active,sync?12582912:4194304,true);
        fresh();
        ensure(row(envelope)&&typeof envelope.generation==='string'&&uuid.test(envelope.generation)&&
          typeof envelope.manifest==='string'&&typeof envelope.revision==='string');
        const attested=JSON.stringify([envelope.generation,envelope.revision,envelope.manifest]);
        stamp??=attested;
        ensure(stamp===attested&&(report.generation===null||report.generation===envelope.generation));
        generation=envelope.generation;
        return envelope;
      },signal);
      fresh();
      ensure(row(value));
      return value;
    };
    const [plans,reserves]=await Promise.all([view({kind:'site_plans'}),view({kind:'reserves'})]);
    ensure(row(plans.data)&&Array.isArray(plans.data.items)&&row(reserves.data)&&
      Array.isArray(reserves.data.items)&&isDeepStrictEqual(plans.control,reserves.control));
    const active=new Map<string,Row>();
    for(const entry of plans.data.items){
      const p=entry[2];
      if(p.deleted_at||p.file_deleted_at||p.replaced_by_plan_id||p.is_latest_revision===false||
        !['pdf','image'].includes(p.file_type))continue;
      ensure(id(p.id)&&!active.has(p.id));
      active.set(p.id,p);
    }
    const first=active.keys().next().value;
    ensure(first&&active.size<=500);
    const plan=await view({plan:first,compare:false});
    const v=plan.visible,s=plan.service;
    ensure(row(v)&&row(s)&&row(v.site)&&row(v.plan)&&row(s.authority)&&Array.isArray(v.plans)&&
      v.plans.length===active.size&&isDeepStrictEqual(s.control,plans.control)&&
      s.authority.role===user.role&&isDeepStrictEqual(s.authority.permissions_override,user.permissionsOverride));
    const matches=(a:Row,b:Row)=>Object.entries(a).every(([k,x])=>Object.hasOwn(b,k)&&isDeepStrictEqual(b[k],x));
    ensure(matches(v.plan,active.get(first)!));
    const catalog=v.plans.map(meta=>{
      ensure(row(meta)&&id(meta.id));
      const record=active.get(meta.id);
      ensure(record&&matches(meta,record)&&meta.file_type===record.file_type&&meta.revision_number===record.revision_number);
      active.delete(meta.id);
      return [meta.id,meta.name,meta.revision_code||meta.revision_number];
    });
    ensure(active.size===0&&generation);
    const data=reportData({gen:generation,deadline,site_name:v.site.name,role:s.authority.role,
      permissions:JSON.stringify(s.authority.permissions_override),expected_plans:catalog.length,
      catalog:JSON.stringify(catalog)},s.control,reserves.data.items,report);
    fresh();
    ensure(data);
    return {control:s.control,data};
  };
}

export async function planReport(req:Request,user:ServerAuthority,payload:unknown,service:Service) {
  try {
    const org=process.env.PLAN_READER_V3_ORG,site=planReaderSite();
    const origin=process.env.BUILDTRACK_PLAN_SYNC_ORIGIN,key=process.env.BUILDTRACK_PLAN_SYNC_SECRET;
    if(process.env.PLAN_READER_V3_MODE!=='active'||process.env.PLAN_SYNC_V3_MODE!=='active'||
       process.env.PLAN_REPORT_V3_MODE!=='active'||!org||!uuid.test(org)||!site||!origin||!endpoint.test(origin)||
       !key||!/^[a-f0-9]{64}$/.test(key)||key===process.env.BUILDTRACK_PLAN_READER_SECRET)return reject();
    const url=new URL(req.url);
    const client=req.headers.get('x-buildtrack-client');
    const native=client==='android'||client==='ios';
    if(req.method!=='POST'||url.protocol!=='https:'||url.pathname!=='/api/generate-pdf'||url.search||
      req.headers.get('content-type')?.split(';')[0]!=='application/json'||
      req.headers.get('x-buildtrack-media-protocol')!=='1'||!allowed(user,org))return reject(403);
    if(native){
      // Native fetches do not have a browser origin. Never let a browser
      // suppress the same-origin check by changing a client label.
      if(process.env.PLAN_REPORT_V3_NATIVE_MODE!=='active'||req.headers.has('origin')||
         req.headers.has('sec-fetch-site')||req.headers.has('sec-fetch-mode')||
         !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(req.headers.get('x-buildtrack-client-version')??'')||
         req.headers.get('x-buildtrack-client-version')==='0.0.0'||
         (client==='android'&&!/^[1-9]\d{0,9}$/.test(req.headers.get('x-buildtrack-build')??'')))return reject(403);
    }else if(client!=='web'||req.headers.get('origin')!==url.origin||
      req.headers.get('sec-fetch-site')!=='same-origin')return reject(403);
    if(!input(payload,native?user:null)||payload.site!==site)return reject(400);
    const journal=journalConfigured();
    if(journal)user=structuredClone(user);
    const {type,selection,language}=journal?structuredClone(payload):payload;
    const verifiedReport=journal?journalReportSource(req,user,org,site,origin,key):undefined;
    const signal=AbortSignal.any([req.signal,AbortSignal.timeout(52000)]);
    const read=async(generation:string|null,requestSignal=signal)=>{
      requestSignal.throwIfAborted();
      const report={actor:user.userId,org,site,role:user.role,permissions:user.permissionsOverride,
        generation,selection,format:type};
      const body=JSON.stringify(report);
      if(Buffer.byteLength(body)>270336)throw Error('SIZE');
      const readSignal=AbortSignal.any([requestSignal,AbortSignal.timeout(6000)]);
      let response:unknown;
      if(verifiedReport)response=await verifiedReport(report,readSignal);
      else{
        const result=await fetch(origin+path,{method:'POST',body,signal:readSignal,redirect:'error',cache:'no-store',
          credentials:'omit',headers:signedReaderHeaders(origin,key,path,body,req.headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1])});
        response=await readPlanJson(result,readSignal,4194304);
      }
      if(native&&row(response)&&row(response.control)&&row(response.control.details)){
        const build=response.control.details.minimum_android_build??0;
        if(!Number.isSafeInteger(build)||Number(build)<0)return null;
      }
      if(!row(response)||!row(response.control)||response.control.enabled!==true||
        response.control.photos_private!==true||response.control.documents_private!==true||
        !checkPrivateMediaClient(req,{enabled:true,details:row(response.control.details)?response.control.details:undefined}).allowed||
        !row(response.data))return null;
      const data=response.data;
      if(data.format!==type||data.org!==org||data.site!==site||data.owner!==user.userId||!id(data.name)||!live(data.deadline)||
        typeof data.generation!=='string'||!uuid.test(data.generation)||(generation&&generation!==data.generation)||
        !Array.isArray(data.rows)||data.rows.length!==(generation?0:selection.length))return null;
      const rows:Row[]=[];
      for(const [i,x] of data.rows.entries()) {
        if(!row(x)||x.organization_id!==org||x.chantier_id!==site||x.id!==selection[i][0]||
          x.version!==selection[i][1]||x.archived_at!==null||x.deleted_at!==null)return null;
        rows.push(x);
      }
      return {rows,deadline:data.deadline,generation:data.generation,name:data.name};
    };
    const first=await read(null);
    if(!first)return reject(403);
    const reserves=first.rows.map(display);
    const one=type==='individual_reserve';
    const evidence=(active:AbortSignal)=>individual(req,site,first.rows[0],reserves[0],service,active,user.userId,first.generation);
    const deadline=one?Math.min(first.deadline,await (journal?
      beforeDeadline(signal,first.deadline,evidence):evidence(signal))):first.deadline;
    if(!live(deadline))return reject(403);
    signal.throwIfAborted();
    const render=()=>service.render(type,{language,chantierName:first.name,reserves,
      ...(one?{reserve:reserves[0]}:{}),companyFilter:lang[language],generatedAt:new Date().toISOString()});
    const result=await (journal?beforeDeadline(signal,deadline,render):render());
    if(!result.length||result.length>4194304||signal.aborted||!live(deadline))return reject();
    // Rendering can outlive a session or publication. Recheck both the live
    // account and the exact immutable generation before any bytes leave.
    const current=await (journal?beforeDeadline(signal,deadline,()=>service.reauthenticate()):service.reauthenticate());
    if(!allowed(current,org)||!isDeepStrictEqual(user,current))return reject(403);
    const confirmation=await (journal?beforeDeadline(signal,deadline,active=>read(first.generation,active)):read(first.generation));
    if(!confirmation||confirmation.name!==first.name||confirmation.deadline!==first.deadline||
      !live(deadline)||signal.aborted)return reject(403);
    const csv=type==='csv_reserves';
    return new Response(new Uint8Array(result),{headers:{...headers,
      'Content-Type':csv?'text/csv;charset=utf-8':'application/pdf',
      'Content-Disposition':'attachment; filename="BuildTrack_'+type+'_'+language+(csv?'.csv"':'.pdf"'),
      'X-BT-Report-Until':String(deadline),'X-BT-Report-Rows':String(selection.length)}});
  }catch{return reject();}
}
