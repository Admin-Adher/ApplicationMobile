// The private PDF path never accepts the legacy resolver as a dependency.
// A failed or incomplete pilot configuration must not select that resolver.
type User = { id:string; organization_id?:string|null; role:string; membership_status?:string|null; company_id?:string|null };
type Plan = {
  organization_id?:string; chantier_id?:string; id:string; uri?:string; file_type?:string;
  deleted_at?:string; file_deleted_at?:string; replaced_by_plan_id?:string; is_latest_revision?:boolean;
  revision_code?:string; revision_number?:number; uploaded_at?:string;
};
type Session = { access_token:string; user:{id:string;is_anonymous?:boolean} };
export type WebPdfClaim = { owner:string; id:string; ref:string; site:string; version:string };
export type WebPdfAccess = {status:'ready';url:string;expiresAt:number} | {status:'error';url:''};
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const text = (value:unknown,max:number):value is string => typeof value==='string' && !!value &&
  value.length <= max && value.trim()===value && !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(value);

export function webPdfPilot(profileOrg?:string|null, rowOrg?:string|null) {
  const org=process.env.NEXT_PUBLIC_PLAN_MEDIA_V3_ORG;
  return !!org && org!=='*' && (profileOrg===org || rowOrg===org || !profileOrg);
}

export function webPdfClaim(owner:string, profile:User|null, plan:Plan|null, delegated:boolean):WebPdfClaim|null {
  const org=process.env.NEXT_PUBLIC_PLAN_MEDIA_V3_ORG;
  const site=process.env.NEXT_PUBLIC_PLAN_MEDIA_V3_SITE;
  const ref=plan?.uri;
  if (!delegated || !org || !uuid.test(org) || process.env.NEXT_PUBLIC_PLAN_SYNC_V3_ORG!==org ||
      !text(site,255) || site==='*' || !profile || profile.organization_id!==org || profile.id!==owner ||
      !uuid.test(owner) || !['admin','conducteur','chef_equipe'].includes(profile.role) ||
      (profile.membership_status!=null && profile.membership_status!=='active') ||
      !plan || plan.organization_id!==org || plan.chantier_id!==site || !text(plan.id,255) ||
      plan.file_type!=='pdf' || plan.deleted_at || plan.file_deleted_at || plan.replaced_by_plan_id ||
      plan.is_latest_revision===false || !text(ref,4096) || /[?#\\]/.test(ref) ||
      !(ref.startsWith('btmedia://') && uuid.test(ref.slice(10)) ||
        /^https:\/\/[a-z\d.-]+\/.+/i.test(ref) || /^\/?documents\/[^:]+$/i.test(ref))) return null;
  return {owner,id:plan.id,site,ref,version:JSON.stringify([org,profile.role,profile.company_id,
    profile.membership_status,plan.uploaded_at,plan.revision_code,plan.revision_number])};
}

function requireValid(value:unknown):asserts value {
  if (!value) throw Error('PDF inaccessible.');
}

function verifyGrant(body:unknown,ref:string) {
  const payload=body as {assets?:{assetId:string;ref:string;url:string;expiresAt:number}[]};
  requireValid(payload && Object.keys(payload).length===1 && Array.isArray(payload.assets) && payload.assets.length===1);
  const grant=payload.assets[0];
  const now=Date.now();
  requireValid(grant && Object.keys(grant).sort().join(',')==='assetId,expiresAt,ref,url' &&
    grant.ref===ref && typeof grant.assetId==='string' && uuid.test(grant.assetId) &&
    (!ref.startsWith('btmedia://') || ref==='btmedia://'+grant.assetId) &&
    Number.isSafeInteger(grant.expiresAt) && grant.expiresAt>now && grant.expiresAt<=now+180000 &&
    text(grant.url,16384) && /^https:\/\/(?:[a-z\d]+|[a-f\d]{32}\.eu)\.r2\.cloudflarestorage\.com\/[^?#\\\s]+\?[^#\\\s]+$/i.test(grant.url));
  const query=new URL(grant.url).searchParams;
  const signatures=query.getAll('X-Amz-Signature'), ttl=query.getAll('X-Amz-Expires');
  requireValid(signatures.length===1 && /^[a-f\d]{64}$/i.test(signatures[0]) &&
    ttl.length===1 && /^(?:[6-9]\d|1[0-7]\d|180)$/.test(ttl[0]) && Number(ttl[0])*1000>=grant.expiresAt-now);
  return grant;
}

// Check the actual decoded byte count even when the response is chunked.
export async function boundedBlob(response:Response,limit:number,signal:AbortSignal,type:string) {
  const declared=response.headers.get('content-length');
  requireValid(response.body && (declared===null || (/^\d+$/.test(declared) && Number(declared)<=limit)));
  const reader=response.body.getReader(), chunks:BlobPart[]=[];
  let length=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      requireValid(!signal.aborted);
      if (done) break;
      length+=value.byteLength;
      requireValid(length<=limit);
      chunks.push(value);
    }
    return new Blob(chunks,{type});
  } finally { void reader.cancel().catch(()=>{}); }
}

// Exactly one request and one private object per explicit selection or retry.
// Only the revocable object URL reaches React. Never publish or log a signed URL.
export function openWebPdf(
  claim:WebPdfClaim, getSession:()=>Promise<Session|null>, publish:(access:WebPdfAccess)=>void,
) {
  const controller=new AbortController();
  const {signal}=controller;
  let local='';
  const timer=setTimeout(deny,30000);
  let expiry:ReturnType<typeof setTimeout>|undefined;
  function close() {
    clearTimeout(timer);
    clearTimeout(expiry);
    controller.abort();
    if (local) URL.revokeObjectURL(local);
    local='';
  }
  function deny() {
    if (signal.aborted) return;
    close();
    publish({status:'error',url:''});
  }
  async function load() {
    const {id,owner,site,ref}=claim;
    const session=await getSession();
    requireValid(!signal.aborted && session?.user?.id===owner && !session.user.is_anonymous &&
      session.access_token && !/\s/.test(session.access_token));
    const common={signal,credentials:'omit',cache:'no-store',redirect:'error'} as const;
    const response=await fetch('/api/plan-media-v3',{
      ...common,method:'POST',mode:'same-origin',referrerPolicy:'strict-origin',body:JSON.stringify({site,plans:[{id,ref}]}),
      headers:{'Content-Type':'application/json',Accept:'application/json',Authorization:'Bearer '+session.access_token,
        'X-BuildTrack-Client':'web','X-BuildTrack-Client-Version':'web-current','X-BuildTrack-Media-Protocol':'1'},
    });
    requireValid(!signal.aborted && response.status===200 && !response.redirected &&
      response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()==='application/json');
    const json=await boundedBlob(response,65536,signal,'application/json');
    const grant=verifyGrant(JSON.parse(await json.text()),ref);
    requireValid(!signal.aborted);
    expiry=setTimeout(deny,Math.max(0,grant.expiresAt-Date.now()));
    const file=await fetch(grant.url,{...common,mode:'cors',referrerPolicy:'no-referrer'});
    requireValid(!signal.aborted && file.status===200 && !file.redirected);
    const blob=await boundedBlob(file,100*1024*1024,signal,'application/pdf');
    requireValid(!signal.aborted && blob.size>5 && (await blob.slice(0,5).text())==='%PDF-');
    const verified=await getSession();
    requireValid(!signal.aborted && verified?.user?.id===owner && !verified.user.is_anonymous &&
      verified.access_token===session.access_token && Date.now()<grant.expiresAt);
    local=URL.createObjectURL(blob);
    clearTimeout(timer);
    publish({status:'ready',url:local,expiresAt:grant.expiresAt});
  }
  void load().catch(deny);
  return {close,deny};
}
