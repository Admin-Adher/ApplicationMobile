import { euPdfReader } from './plan-pdf-eu';
import { planReaderSite, readPlanJson, signedReaderHeaders } from './plan-reader-v3';
import { checkPrivateMediaClient, verifiedBearer } from './server-auth';
import { checkRateLimit } from './rateLimit';
import { presignR2Read, r2EndpointHost } from './r2';

const path = '/private/plan-v3/media';
const maximum = 65_536;
const originPattern = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const record = (v: unknown): v is Record<string,unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, n: number): v is string => typeof v === 'string' && v.length > 0 &&
  v.length <= n && v.trim() === v && !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(v);
const headers = {'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff',
  'Cross-Origin-Resource-Policy':'same-origin'};
const reject = (status = 503) => new Response(null,{status,headers});
type Sheet = { id:string; ref:string };

async function sheets(req:Request,site:string):Promise<Sheet[]|null> {
  const size=req.headers.get('content-length');
  if (!req.body || req.headers.has('content-encoding') ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers.get('content-type') ?? '') ||
      (size!==null && (!/^[1-9]\d*$/.test(size) || Number(size)>maximum))) return null;
  const reader=req.body.getReader(), data=new Uint8Array(maximum);
  let length=0;
  try {
    for (;;) {
      req.signal.throwIfAborted();
      const p=await reader.read();
      if (p.done) break;
      if (p.value.length+length>maximum) return null;
      data.set(p.value,length);
      length+=p.value.length;
    }
  } finally { await reader.cancel().catch(()=>{}); }
  if (!length || (size!==null && Number(size)!==length)) return null;
  const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data.subarray(0,length));
  const value:unknown=JSON.parse(raw);
  if (!record(value) || Object.keys(value).length!==2 || value.site!==site ||
      JSON.stringify(value)!==raw || !Array.isArray(value.plans) ||
      value.plans.length<1 || value.plans.length>100) return null;
  const list:Sheet[]=[], seen=new Set<string>();
  for (const p of value.plans) {
    if (!record(p) || Object.keys(p).length!==2 || !text(p.id,255) || seen.has(p.id) ||
        !text(p.ref,4096) || /[?#]/.test(p.ref)) return null;
    seen.add(p.id);
    list.push({id:p.id,ref:p.ref});
  }
  return list;
}

// A D1 result is never a general media grant. Bind the exact ordered batch,
// site, resource and immutable reference before signing a single object.
function matchAsset(raw: unknown, sheet: Sheet, org:string) {
  if (!record(raw) || raw.id!==sheet.id || raw.ref!==sheet.ref || !record(raw.candidate)) return;
  const a=raw.candidate;
  if (a.organization_id!==org || a.resource_type!=='site_plans' || a.resource_id!==sheet.id ||
      a.provider!=='r2' || a.bucket!=='documents' || (a.status!=='ready' && a.status!=='legacy') ||
      typeof a.asset_id!=='string' || !uuid.test(a.asset_id) ||
      !text(a.object_key,4096) || /[\\?#]/.test(a.object_key) ||
      a.object_key.split('/').some(s=>!s || s==='.' || s==='..')) return;
  if (sheet.ref.startsWith('btmedia://')
    ? sheet.ref!=='btmedia://'+a.asset_id
    : sheet.ref!==a.legacy_url && sheet.ref.replace(/^\/?(photos|documents)\//i,'')!==a.object_key) return;
  return {assetId:a.asset_id,key:a.object_key,ref:sheet.ref,id:sheet.id,revision:raw.revision};
}

export async function resolvePlanFiles(request:Request):Promise<Response> {
  const org=process.env.PLAN_READER_V3_ORG, site=planReaderSite();
  const origin=process.env.BUILDTRACK_PLAN_MEDIA_ORIGIN, key=process.env.BUILDTRACK_PLAN_MEDIA_SECRET;
  if (process.env.PLAN_MEDIA_V3_MODE!=='active' || process.env.PLAN_READER_V3_MODE!=='active' ||
      process.env.PLAN_SYNC_V3_MODE!=='active' || !org || !uuid.test(org) || !site ||
      !origin || !originPattern.test(origin) || !key || !/^[0-9a-f]{64}$/.test(key) ||
      [process.env.BUILDTRACK_PLAN_READER_SECRET,process.env.BUILDTRACK_PLAN_SYNC_SECRET,
        process.env.BUILDTRACK_PLAN_COMMAND_SECRET].includes(key)) return reject();
  if (request.method!=='POST') return reject(405);
  const plans=await sheets(request,site).catch(()=>null);
  if (!plans) return reject(400);
  const platform=request.headers.get('x-buildtrack-client');
  const journal=process.env.PLAN_JOURNAL_READ_MODE!==undefined||process.env.PLAN_JOURNAL_READ_PG!==undefined||
    process.env.PLAN_JOURNAL_READ_MINIMUM!==undefined;
  const journalReady=()=>process.env.PLAN_JOURNAL_READ_MODE==='primary-v1'&&
    process.env.PLAN_LIVE_READS_V3_MODE==='active'&&process.env.PLAN_PDF_EU_MODE==='inventory-v1'&&
    process.env.BUILDTRACK_PLAN_LIVE_READER_ORIGIN===origin&&!!process.env.PLAN_JOURNAL_READ_PG&&
    !!process.env.PLAN_JOURNAL_READ_MINIMUM&&(platform==='android'||platform==='web');
  if(journal&&!journalReady())return reject();
  if (platform==='web') {
    // Separate opt-in for the single selected web PDF. The client header
    // is not identity. Session, membership and D1 scope still apply below.
    if (process.env.PLAN_WEB_MEDIA_V3_MODE!=='active') return reject(426);
    const url=new URL(request.url);
    const source=request.headers.get('sec-fetch-site');
    if (url.protocol!=='https:' || url.pathname!=='/api/plan-media-v3' || url.search || url.hash ||
        request.headers.get('origin')!==url.origin || (source!==null && source!=='same-origin') ||
        plans.length!==1) return reject(403);
  }
  if ((platform!=='android' && platform!=='ios' && platform!=='web') ||
      !/^[1-9]\d{0,7}$/.test(request.headers.get('x-buildtrack-media-protocol') ?? '') ||
      (platform==='android' && !/^[1-9]\d{0,9}$/.test(request.headers.get('x-buildtrack-build') ?? ''))) return reject(426);
  try {
    request.signal.throwIfAborted();
    const session=await verifiedBearer(request,undefined,{reportUnavailable:true,cancelAuthOnDisconnect:true});
    if (!session) return reject(401);
    const actor=session.authUser.id;
    if (!actor || !uuid.test(actor) || session.authUser.is_anonymous) return reject(403);
    if (!checkRateLimit('plan-media:'+actor,90,60000).allowed) return reject(429);
    request.signal.throwIfAborted();
    const query={actor,org,site,plans},body=JSON.stringify(query);
    if (Buffer.byteLength(body)>maximum) return reject(413);
    const signal=AbortSignal.any([request.signal,AbortSignal.timeout(4500)]);
    const fetchGrant=(active:AbortSignal)=>fetch(origin+path,{method:'POST',body,signal:active,
      cache:'no-store',credentials:'omit',redirect:'error',
      headers:signedReaderHeaders(origin,key,path,body,session.token)});
    let value:unknown,sessionUntil=Infinity;
    if(journal){
      // verifiedBearer validated this token. These claims only narrow the
      // lifetime of the approved media grant and cannot authorize a read.
      const claims=JSON.parse(Buffer.from(session.token.split('.')[1],'base64url').toString('utf8'));
      sessionUntil=claims.exp*1000;
      if(claims.sub!==actor||!Number.isSafeInteger(claims.exp)||!Number.isSafeInteger(sessionUntil)||
          sessionUntil<=Date.now())return reject(403);
      const {primaryJournalReader}=await import('./plan-journal-primary-v3.mjs');
      const reader=primaryJournalReader();
      value=await reader.readMedia(query,async(_:unknown,active:AbortSignal)=>
        readPlanJson(await fetchGrant(active),active,4_194_304,true),signal);
      if(!journalReady()||primaryJournalReader()!==reader)return reject();
    }else{
      const response=await fetchGrant(signal);
      if (response.status===403) { await response.body?.cancel(); return reject(403); }
      value=await readPlanJson(response,signal,1_048_576);
    }
    if (!record(value) || !record(value.control) || value.control.enabled!==true ||
        value.control.documents_private!==true || value.control.photos_private!==true ||
        typeof value.validUntil!=='number' || !Number.isSafeInteger(value.validUntil)) return reject();
    if (value.org!==org || value.actor!==actor || value.site!==site || typeof value.role!=='string' ||
        !['admin','conducteur','chef_equipe'].includes(value.role) ||
        !Array.isArray(value.assets) || value.assets.length!==plans.length) return reject(403);
    const details=value.control.details;
    if (details!=null && !record(details)) return reject();
    for (const name of ['minimum_android_build','minimum_media_protocol']) {
      const minimum=details?.[name];
      if (minimum!==undefined && (!Number.isSafeInteger(minimum) || Number(minimum)<0)) return reject();
    }
    const gate=checkPrivateMediaClient(request,{enabled:true,details:details ?? undefined});
    if (!gate.allowed) return reject(gate.status);
    const matches=[];
    for (const [i,entry] of value.assets.entries()) {
      const match=matchAsset(entry,plans[i],org);
      if (!match) return reject(403);
      matches.push(match);
    }
    signal.throwIfAborted();
    // The existing R2 signer clamps TTLs to at least 60 seconds. Never
    // extend a short-lived access grant to meet that minimum.
    const until=Math.min(value.validUntil,sessionUntil);
    const now=Date.now(), ttl=Math.min(180,Math.floor((until-now)/1000)-5);
    if (ttl<60) return reject(403);
    const copy=platform==='ios'?undefined:euPdfReader();
    const inventory=platform!=='ios' && process.env.PLAN_PDF_EU_MODE==='inventory-v1';
    if(journal&&(!journalReady()||!inventory||!copy))return reject();
    if (inventory && platform==='web' && new URL(request.url).origin!==process.env.BT_EU_WEB_ORIGIN) return reject(403);
    const host=inventory?undefined:r2EndpointHost();
    if (!inventory && (!host || !/^[a-z0-9]+\.r2\.cloudflarestorage\.com$/.test(host))) return reject();
    const assets=await Promise.all(matches.map(async match=>{
      const {key,ref,assetId}=match;
      const selected=await copy?.({...match,org,site},ttl,signal);
      if ((inventory||journal) && !selected) throw Error('PLAN_PDF_EU');
      const signed=selected??await presignR2Read(key,ttl);
      const url=new URL(signed.url);
      if (signed.expiresIn!==ttl || url.protocol!=='https:' || url.host!==(selected?.host??host) ||
          url.username || url.password || url.hash || !url.searchParams.get('X-Amz-Signature') ||
          url.searchParams.get('X-Amz-Expires')!==String(ttl)) throw Error('SIGNATURE');
      return {ref,assetId,url:signed.url,expiresAt:now+ttl*1000};
    }));
    signal.throwIfAborted();
    if (Date.now()+ttl*1000>=until || (journal&&!journalReady())) return reject(403);
    return Response.json({assets},{headers});
  } catch { return reject(); }
}
