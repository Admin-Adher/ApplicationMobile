// Shared by Next.js and Expo. A disabled pilot returns null. A configured
// pilot that cannot prove ownership returns a denial, never a legacy URL.
type Actor = { id?:string; role?:string; org?:string|null };
type RecordRef = { id?:string; site?:string|null; org?:string|null; removed?:boolean };
type Flags = { org?:string; site?:string; syncOrg?:string };
export type PhotoTarget = { actor:string; org:string; site:string; reserve:string; allowed:boolean };
type Session = { userId:string; accessToken:string; expiresAt:number };
type Source = { origin:string; headers:Record<string,string>; session:()=>Promise<Session|null> };
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const valid=(s:string,n:number)=>typeof s==='string'&&s.length>0&&s.length<=n&&s.trim()===s&&
  !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(s);

export function reservePhotoTarget(flags:Flags,user:Actor,row:RecordRef):PhotoTarget|null {
  if(!flags.org&&!flags.site)return null;
  const org=flags.org??'',actor=user.id??'',site=row.site??'',reserve=row.id??'';
  const tenant=(v?:string|null)=>!!v&&(v===org||v===flags.syncOrg);
  if(user.org&&!tenant(user.org)&&!tenant(row.org)&&site!==flags.site)return null;
  const allowed=uuid.test(actor)&&uuid.test(org)&&flags.syncOrg===org&&user.org===org&&
    (row.org===undefined||row.org===org)&&['admin','conducteur','chef_equipe'].includes(user.role??'')&&
    !row.removed&&site===flags.site&&valid(site,255)&&site!=='*'&&valid(reserve,255)&&reserve!=='*';
  return {actor,org,site,reserve,allowed};
}

export function remotePhotoRef(value:unknown):value is string {
  if(typeof value!=='string'||!valid(value,4096)||/[?#\\]/.test(value))return false;
  if(value.startsWith('btmedia://'))return uuid.test(value.slice(10));
  if(value.startsWith('https://'))return /^https:\/\/[^/@\s]+\/.+/.test(value);
  return !value.includes(':')&&!value.startsWith('//')&&value.split('/').every(s=>s!=='.'&&s!=='..');
}

// Only the canonical API receives the bearer. No file path, public storage
// URL or object key is dereferenced by either client.
export async function fetchReservePhoto(target:PhotoTarget,ref:unknown,source:Source,signal:AbortSignal){
  const {actor,site,reserve}=target,{origin,headers,session}=source;
  if(signal.aborted||!target.allowed||!remotePhotoRef(ref)||!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin))
    throw Error('PHOTO_UNAVAILABLE');
  const before=await session();
  if(signal.aborted||!before?.accessToken||before.userId!==actor||!(before.expiresAt*1000>Date.now()))
    throw Error('PHOTO_SESSION');
  const started=Date.now();
  const response=await fetch(origin+'/api/plan-photo-v3',{method:'POST',signal,cache:'no-store',
    redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',headers:{...headers,
      'Content-Type':'application/json','Authorization':'Bearer '+before.accessToken},
    body:JSON.stringify({site,reserve,ref})});
  const type=response.headers.get('content-type'),until=Number(response.headers.get('x-bt-photo-until'));
  if(response.status!==200||response.redirected||!type||!['image/jpeg','image/webp','image/png'].includes(type)||
    !Number.isSafeInteger(until)||until<=Date.now()||Number(response.headers.get('content-length'))>4194304){
    await response.body?.cancel().catch(()=>{});
    throw Error('PHOTO_UNAVAILABLE');
  }
  const blob=await response.blob();
  const after=await session();
  const deadline=Math.min(started+60000,before.expiresAt*1000,until);
  if(signal.aborted||blob.size<12||blob.size>4194304||blob.type!==type||!(deadline>Date.now())||
    after?.accessToken!==before.accessToken||after.userId!==actor)throw Error('PHOTO_UNAVAILABLE');
  return {blob,deadline};
}
