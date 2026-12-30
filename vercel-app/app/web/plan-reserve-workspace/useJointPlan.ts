'use client';
import {useEffect,useState} from 'react';
import type {PrivateMediaAccess} from '../../../lib/private-media-client';
import type {VolumeLaunch} from './volume-launch';

const pending:PrivateMediaAccess={url:'',managed:true,status:'resolving'};

// Only this mounted reader holds the URL. A missing joint capability can
// fall back to a normal grant. A failed identity check cannot.
export function watchJointPlan(launch:VolumeLaunch,publish:(media?:PrivateMediaAccess)=>void){
  let live=true;
  let timer:ReturnType<typeof setTimeout>|undefined;
  async function check(refresh:boolean){
    if(!live)return;
    if(refresh){
      // The reader can move off page one before consuming the initial grant.
      if(!launch.canRenew()){publish(undefined);return;}
      publish(pending);
    }
    try{
      const url=await (refresh?launch.renew():launch.media());
      if(!live)return;
      if(!url){
        if(refresh)throw Error('FORBIDDEN');
        publish(undefined);return;
      }
      publish({managed:true,status:'ready',url});
      timer=setTimeout(()=>void check(true),105000);
    }catch(error){
      if(live)publish({managed:true,url:'',status:'error',
        reason:error instanceof Error&&error.message==='SESSION'?'session_required':'unavailable'});
    }
  }
  void check(false);
  return ()=>{live=false;clearTimeout(timer);};
}

export function useJointPlan(launch?:VolumeLaunch){
  const [result,setResult]=useState<{launch:VolumeLaunch;media?:PrivateMediaAccess}>();
  useEffect(()=>{
    if(!launch){setResult(undefined);return;}
    return watchJointPlan(launch,media=>setResult({launch,media}));
  },[launch]);
  return launch ? (result?.launch===launch ? result.media : pending) : undefined;
}
