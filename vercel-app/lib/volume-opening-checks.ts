import {boundedRead} from './bounded-read';
import {exchange,parseProfile} from './volume-profile';
import {volumeProfileStore} from './volume-profile-store';

// Only called after a live grant for this owner's PDF. The family depends
// on the resulting geometry, so hand off all three masks or none of them.
export async function openingChecks(owner:string,projectId:string,org:string,signal:AbortSignal){
  if(signal.aborted)return;
  const started=performance.now();
  const siblings=new AbortController();
  try{
    const masks=await boundedRead(async deadline=>{
      const active=AbortSignal.any([deadline,siblings.signal]);
      active.throwIfAborted();
      const store=volumeProfileStore(org,owner);
      if(!store)return;
      const read=async(family:string)=>{
        const change=parseProfile({owner,projectId,family,add:0,remove:0});
        if(!change)throw Error('PROFILE');
        return exchange(change,async({method})=>{
          active.throwIfAborted();
          if(method!=='GET')throw Error('READ_ONLY');
          const options={signal:active,redirect:'error',cache:'no-store'} as const;
          const request=await store.client.sign(store.url(change),{...options,method,
            headers:{'Accept-Encoding':'identity'}});
          active.throwIfAborted();
          return fetch(request,options);
        });
      };
      const [collective,unit,detached]=await Promise.all([read('collective'),read('unit'),read('detached')]);
      return {collective,unit,detached};
    },{signal,timeoutMs:800,retries:0});
    if(!signal.aborted&&performance.now()-started<=800)return masks;
  }catch{return;}
  finally{siblings.abort();}
}
