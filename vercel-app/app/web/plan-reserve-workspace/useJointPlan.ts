'use client';
import {useEffect,useState} from 'react';
import type {PrivateMediaAccess} from '../../../lib/private-media-client';
import type {VolumeLaunch,VolumeRequest} from './volume-launch';

const pending:PrivateMediaAccess={url:'',managed:true,status:'resolving'};
type JointLaunch=VolumeLaunch & {manualRetry?:'preview'|'blocked'};

// A lost permission also hides the local preview until reauthorization.
export function allowJointPreview(launch?:JointLaunch,media?:PrivateMediaAccess){
  return !media || media.status==='ready' || (launch?.manualRetry!=='blocked' &&
    (media.status!=='error'||media.reason==='temporary_failure'));
}

// Invoked by the retry button only. Rebuild the grant from the current
// selection, never from a cached URL or a previous session.
export function retryJointPlan<T extends VolumeLaunch & {resume:boolean}>(
  previous:T, target:VolumeRequest, media:PrivateMediaAccess, restoreView:boolean,
  open:(target:VolumeRequest,resume:boolean)=>T,
){
  if((media.status!=='error'&&media.status!=='ready') || !target.version || !target.revision ||
      !previous.matches(target))return;
  const fresh=open(target,previous.resume||restoreView);
  const manualRetry=allowJointPreview(previous,media)?'preview' as const:'blocked' as const;
  return Object.assign(fresh,{manualRetry});
}

// Only this mounted reader holds the URL. A missing joint capability can
// fall back to a normal grant. A failed identity check cannot.
export function watchJointPlan(launch:JointLaunch,publish:(media?:PrivateMediaAccess)=>void){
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
        if(refresh||launch.manualRetry)throw Error('FORBIDDEN');
        publish(undefined);return;
      }
      publish({managed:true,status:'ready',url});
      timer=setTimeout(()=>void check(true),105000);
    }catch(error){
      const code=error instanceof Error?error.message:'';
      if(live)publish({managed:true,url:'',status:'error',
        reason:code==='SESSION'?'session_required':
          ['TIMEOUT','NETWORK','UNAVAILABLE'].includes(code)||error instanceof TypeError?'temporary_failure':'unavailable'});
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
