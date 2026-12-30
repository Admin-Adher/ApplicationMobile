import {createHash} from 'node:crypto';

// A preference is a set of eight check categories. No drawings, individual
// assessments, free text, filenames or plan identifiers are stored here.
type Family='collective'|'unit'|'detached';
export type ProfileChange={projectId:string;owner:string;family:Family;add:number;remove:number};
export function validMask(v:unknown):v is number{
  return typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=255;
}
export function parseProfile(value:unknown):ProfileChange|undefined{
  if(!value||typeof value!=='object'||Array.isArray(value))return;
  if(Object.keys(value).sort().join()!=='add,family,owner,projectId,remove')return;
  const {projectId,owner,family,add,remove}=value as ProfileChange;
  const id=(s:unknown)=>typeof s==='string'&&s.length>0&&s.length<=255&&s.trim()===s&&!/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(s);
  if(!id(projectId)||!id(owner)||!['collective','unit','detached'].includes(family)||
     !validMask(add)||!validMask(remove)||(add&remove))return;
  return {projectId,owner,family,add,remove};
}
export function profileKey(environment:string,org:string,user:string,change:ProfileChange){
  if(!user||!org||user!==change.owner)throw Error('DENIED');
  const scope=JSON.stringify(['volume-review-v1',environment,org,user,change.projectId,change.family]);
  return 'private/volume-checks-v1/'+createHash('sha256').update(scope).digest('hex')+'.bin';
}
export type StoreCall=(args:{method:'GET'|'PUT';headers?:Record<string,string>;body?:string})=>Promise<Response>;

// An instrumentation layer may have cloned a response. Waiting for one
// stream branch to finish cancelling can then wait for the other branch.
// Once the status is definitive, release unused bytes independently.
function discard(response:Response){
  try{void response.body?.cancel().catch(()=>{});}catch{ /* already released */ }
}

// Apply deltas, never a stale replacement. In a race, reread and merge.
// Zero is written conditionally too, so reset cannot erase a later update.
export async function exchange(change:ProfileChange,call:StoreCall):Promise<number>{
  for(let i=0;i<3;i++){
    const response=await call({method:'GET'});
    let current=0,headers:Record<string,string>={'If-None-Match':'*'};
    if(response.status===200){
      const etag=response.headers.get('etag');
      if(!etag||!/^"[a-z0-9-]{1,100}"$/i.test(etag)||response.headers.get('content-length')!=='2')throw Error('PROFILE');
      const raw=await response.text();
      if(!/^[0-9a-f]{2}$/.test(raw))throw Error('PROFILE');
      current=parseInt(raw,16);
      headers={'If-Match':etag};
    }else{
      discard(response);
      if(response.status!==404)throw Error('STORAGE');
    }
    const next=(current|change.add)&~change.remove;
    if(next===current)return next;
    const updated=await call({method:'PUT',headers:{...headers,'Content-Type':'application/octet-stream',
      'Cache-Control':'private, no-store'},body:next.toString(16).padStart(2,'0')});
    discard(updated);
    if(updated.ok)return next;
    if(updated.status!==412&&updated.status!==409)throw Error('STORAGE');
  }
  throw Error('CONFLICT');
}
