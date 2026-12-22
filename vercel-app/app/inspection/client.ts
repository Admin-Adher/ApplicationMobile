'use client';
import { supabaseBrowser } from '../../lib/supabase-browser';

type Body = Record<string, unknown>;
export type CallInspection = (body:Body)=>Promise<any>;
export function webInspection(owner:string): CallInspection {
  return async body => {
    const { data:{session} }=await supabaseBrowser.auth.getSession();
    if (!session || session.user.id!==owner.split('/')[0]) throw Error('SESSION');
    const req=await fetch('/api/inspections',{method:'POST', cache:'no-store', signal:AbortSignal.timeout(60000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+session.access_token,
        'X-BuildTrack-Client':'web','X-BuildTrack-Client-Version':'web-current','X-BuildTrack-Media-Protocol':'1'},
      body:JSON.stringify({...body,owner}),
    });
    const data=await req.json();
    if(!req.ok) throw Error(data?.code || 'NETWORK');
    return data;
  };
}
export function encodePhoto(blob:Blob) {
  return new Promise<string>((resolve,reject)=>{
    if(blob.type!=='image/jpeg' || blob.size>1572864) { reject(Error('PHOTO'));return; }
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result));
    reader.onerror=()=>reject(Error('PHOTO'));
    reader.readAsDataURL(blob);
  });
}
