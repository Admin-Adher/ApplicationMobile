type Session = {access_token:string;user:{id:string;is_anonymous?:boolean}};
type Row = {id:string;organization_id?:string;chantier_id?:string;version?:number;
  archived_at?:string|null;deleted_at?:string|null};
type Options = {
  user:string;org:string;language:'fr'|'en'|'es';
  type:'global_reserves'|'individual_reserve'|'csv_reserves';
  rows:Row[];signal:AbortSignal;
  current:()=>boolean;confirmed:()=>readonly Row[];
  getSession:()=>Promise<Session|null>;
  download:(blob:Blob,filename:string)=>void;
};
const valid=(s:unknown):s is string=>typeof s==='string'&&s.length>0&&s.length<=255&&s.trim()===s&&
  !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(s);
const error=()=>new Error('Export indisponible. Actualisez le chantier et vérifiez les réserves sélectionnées.');

// Send only an ordered selection. No report fields, JWT or downloaded
// bytes are ever put in local storage, a print window or a query string.
export async function downloadPlanReport(options:Options) {
  const {org,user,language,type,rows}=options;
  const site=rows[0]?.chantier_id;
  if(!valid(site)||site==='*'||!valid(org)||!valid(user)||!rows.length||rows.length>2000||
    (type==='individual_reserve'&&rows.length!==1))throw error();
  const active=(r:Row|undefined)=>r&&r.organization_id===org&&r.chantier_id===site&&
    r.archived_at===null&&r.deleted_at===null;
  const selection=rows.map(r=>{
    if(!active(r)||!valid(r.id)||!Number.isSafeInteger(r.version)||!r.version||r.version<1)throw error();
    return [r.id,r.version] as const;
  });
  if(new Set(selection.map(([id])=>id)).size!==rows.length)throw error();
  const signal=AbortSignal.any([options.signal,AbortSignal.timeout(55000)]);
  const check=()=>{
    if(signal.aborted||!options.current())throw error();
    const records=new Map(options.confirmed().map(r=>[r.id,r]));
    for(const [id,version] of selection) {
      const row=records.get(id);
      if(!active(row)||row?.version!==version)throw error();
    }
  };
  const token=async()=>{
    check();
    const session=await options.getSession();
    check();
    if(!session?.access_token||session.user?.id!==user||session.user.is_anonymous)throw error();
    return session.access_token;
  };
  const csv=type==='csv_reserves',mime=csv?'text/csv':'application/pdf';
  const bearer=await token();
  const response=await fetch('/api/generate-pdf',{
    method:'POST',mode:'same-origin',credentials:'omit',cache:'no-store',redirect:'error',signal,
    headers:{Accept:mime,'Content-Type':'application/json',Authorization:'Bearer '+bearer,
      'X-BuildTrack-Client':'web','X-BuildTrack-Media-Protocol':'1'},
    body:JSON.stringify({reportV3:true,site,language,type,selection}),
  });
  const until=Number(response.headers.get('x-bt-report-until'));
  if(response.status!==200||response.redirected||response.headers.get('content-type')?.split(';')[0]!==mime||
    response.headers.get('x-bt-report-rows')!==String(selection.length)||
    !Number.isSafeInteger(until)||until<=Date.now()||Number(response.headers.get('content-length'))>4194304){
    await response.body?.cancel();
    throw error();
  }
  const file=await response.blob();
  if(!file.size||file.size>4194304||(await token())!==bearer||Date.now()>=until)throw error();
  check();
  options.download(file,'BuildTrack_'+type+'_'+language+(csv?'.csv':'.pdf'));
}
