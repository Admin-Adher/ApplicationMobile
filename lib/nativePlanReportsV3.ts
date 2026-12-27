type Flags={org?:string;site?:string;sync?:string;writes?:string;media?:string;mediaSite?:string;photo?:string;photoSite?:string};
type Actor={id:string;organizationId?:string|null;role:string;permissionsOverride?:{canExport?:boolean}};
export type ReportRow={id:string;version?:number;chantierId?:string|null;planId?:string|null;archivedAt?:string;deletedAt?:string};
export type ReportType='individual_reserve'|'global_reserves'|'csv_reserves';
export type Language='fr'|'en'|'es';
type Target={owner:string;org:string;site:string;role:string;platform:string;allowed:boolean};
type Session={user:{id:string;is_anonymous?:boolean};access_token:string;expires_at?:number};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const valid=(s:unknown):s is string=>typeof s==='string'&&s.length>0&&s.length<=255&&s.trim()===s&&
  s!=='*'&&!/[\x00-\x1f\x7f\ud800-\udfff]/u.test(s);
function check(ok:unknown):asserts ok {if(!ok)throw Error('REPORT_UNAVAILABLE');}

// null selects the unmodified export path outside the pilot. An incomplete
// configuration in a scoped tenant instead disables every legacy action.
export function nativeReportTarget(flags:Flags,platform:string,user:Actor|null|undefined,
  currentSite:string|null|undefined,canExport:boolean,ready:boolean):Target|null {
  if(platform!=='ios'&&platform!=='android')return null;
  const org=user?.organizationId??'',owner=user?.id??'',site=currentSite??'',role=user?.role??'';
  const tenants=[flags.org,flags.sync,flags.writes,flags.media,flags.photo].filter(Boolean);
  const sites=[flags.site,flags.mediaSite,flags.photoSite].filter(Boolean);
  if(!tenants.length&&!sites.length)return null;
  if(org&&!tenants.includes(org)&&!sites.includes(site))return null;
  const enabled=flags.sync===org&&flags.org===org&&flags.site===site&&
    tenants.every(x=>x===org)&&sites.every(x=>x===site);
  const permission=user?.permissionsOverride?.canExport??(role==='admin'||role==='conducteur');
  const allowed=enabled&&uuid.test(owner)&&uuid.test(org)&&valid(site)&&
    ['admin','conducteur','chef_equipe'].includes(role)&&canExport&&permission===true&&ready;
  return {owner,org,site,role,allowed,platform};
}

type Options={
  target:Target;type:ReportType;language:Language;rows:readonly ReportRow[];
  signal:AbortSignal;current:()=>boolean;records:()=>readonly ReportRow[];pending:(id:string)=>boolean;
  origin:string;headers:Record<string,string>;session:()=>Promise<Session|null>;
  available:()=>Promise<boolean>;cache:string|null;randomId:()=>string;
  encode:(blob:Blob)=>Promise<string>;write:(uri:string,body:string)=>Promise<void>;
  share:(uri:string,mime:string)=>Promise<void>;remove:(uri:string)=>Promise<void>;
};
const held=new Set<string>();
const cacheRoot=(path:string|null):path is string=>!!path&&/^file:\/\/\/[^?#\\]+\/$/.test(path)&&!path.includes('/../');
const prefix='bt-pilot-report-';
// Remove crash leftovers from this feature only. Never clean up files owned
// by other screens, another export in progress or gallery storage.
export async function cleanReportCache(cache:string|null,list:(uri:string)=>Promise<string[]>,remove:(uri:string)=>Promise<void>) {
  check(cacheRoot(cache));
  for(const name of await list(cache)){
    if(!/^bt-pilot-report-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.(pdf|csv)$/.test(name))continue;
    const uri=cache+name;
    if(!held.has(uri))await remove(uri);
  }
}

// The share sheet is the only handoff, after an explicit button press.
// There is no local HTML generation, email, SQL or offline export fallback.
export async function sharePlanReport(options:Options) {
  const {target,type,language,rows,origin,headers,signal,cache}=options;
  const {owner,org,site,role,platform}=target;
  check(target.allowed&&uuid.test(owner)&&uuid.test(org)&&valid(site)&&cacheRoot(cache)&&
    /^https:\/\/[a-z\d.-]+(?::\d+)?$/i.test(origin)&&['ios','android'].includes(platform)&&
    headers['X-BuildTrack-Client']===platform&&headers['X-BuildTrack-Media-Protocol']==='1'&&
    /^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(headers['X-BuildTrack-Client-Version']??'')&&
    headers['X-BuildTrack-Client-Version']!=='0.0.0'&&
    (platform!=='android'||/^[1-9]\d{0,9}$/.test(headers['X-BuildTrack-Build']??''))&&
    rows.length>0&&rows.length<=2000&&(type!=='individual_reserve'||rows.length===1));
  const usable=(r:ReportRow)=>r.chantierId===site&&!r.deletedAt&&!r.archivedAt&&valid(r.id)&&
    Number.isSafeInteger(r.version)&&(r.version??0)>0;
  const selection=rows.map(r=>{check(usable(r));return [r.id,r.version] as const;});
  check(new Set(selection.map(([id])=>id)).size===selection.length);
  const start=Date.now();
  let until=start+55000;
  function active(){
    const now=Date.now();
    check(!signal.aborted&&now>=start&&now<until&&options.current());
    const live=new Map(options.records().map(r=>[r.id,r]));
    for(const [id,version] of selection){
      const row=live.get(id);
      check(row&&usable(row)&&row.version===version&&!options.pending(id));
    }
  }
  async function token(){
    active();
    const session=await options.session();
    active();
    check(session?.access_token&&session.user.id===owner&&!session.user.is_anonymous&&
      Number.isSafeInteger(session.expires_at)&&(session.expires_at??0)*1000>Date.now());
    until=Math.min(until,session.expires_at!*1000);
    return session.access_token;
  }
  active();
  check(await options.available());
  const bearer=await token();
  const csv=type==='csv_reserves',mime=csv?'text/csv':'application/pdf';
  const url=origin+'/api/generate-pdf';
  const response=await fetch(url,{
    method:'POST',signal,cache:'no-store',redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',
    headers:{...headers,Accept:mime,'Content-Type':'application/json',Authorization:'Bearer '+bearer},
    body:JSON.stringify({reportV3:true,owner,org,role,site,type,language,selection}),
  });
  const expiry=Number(response.headers.get('x-bt-report-until'));
  if(response.status!==200||response.url!==url||response.redirected||
    response.headers.get('content-type')?.split(';')[0]!==mime||!Number.isSafeInteger(expiry)||
    response.headers.get('x-bt-report-rows')!==String(selection.length)||
    Number(response.headers.get('content-length'))>4194304||expiry<=Date.now()){
    await response.body?.cancel().catch(()=>{});
    throw Error('REPORT_UNAVAILABLE');
  }
  until=Math.min(until,expiry);
  active();
  const file=await response.blob();
  check(file.size>5&&file.size<=4194304&&file.type.split(';')[0]===mime);
  active();
  const body=await options.encode(file);
  check(body.length===4*Math.ceil(file.size/3)&&body.startsWith(csv?'77u/IklE':'JVBERi0'));
  check(await token()===bearer);
  const id=options.randomId();
  check(uuid.test(id));
  const uri=cache+prefix+id+(csv?'.csv':'.pdf');
  check(!held.has(uri));
  held.add(uri);
  const discard=()=>{void options.remove(uri).catch(()=>{});};
  const timer=setTimeout(discard,Math.max(0,until-Date.now()));
  signal.addEventListener('abort',discard,{once:true});
  try {
    active();
    await options.write(uri,body);
    check(await token()===bearer);
    active();
    await options.share(uri,mime);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort',discard);
    try {await options.remove(uri);} finally {held.delete(uri);}
  }
}
