'use client';
import {useEffect,useState} from 'react';
import {usePrivateMediaAccess} from './usePrivateMedia';
import type {PrivateMediaAccess} from '../../../lib/private-media-client';
import type {VolumeLaunch} from './volume-launch';

// No signed URL in the shared media cache. The URL is held by this exact
// opening, only until the early refresh deadline or selection change.
export function useCloudflareSheet(source:string,planId:string|undefined,launch?:VolumeLaunch){
  const [result,setResult]=useState<{launch:VolumeLaunch;media?:PrivateMediaAccess}>();
  const current=launch && source && planId ? launch : undefined;
  const settled=current && current===result?.launch ? result : undefined;
  const delegated=!!current && (!settled || !!settled.media);
  const ordinary=usePrivateMediaAccess(delegated?'':source,
    {priority:'critical',planId:delegated?undefined:planId});
  useEffect(()=>{
    if(!current){setResult(undefined);return;}
    let active=true;
    let timer:ReturnType<typeof setTimeout>|undefined;
    void current.media().then(url=>{
      if(!active)return;
      if(!url){setResult({launch:current});return;}
      setResult({launch:current,media:{url,managed:true,status:'ready'}});
      timer=setTimeout(()=>{if(active)setResult({launch:current});},105000);
    },()=>{
      if(active)setResult({launch:current,media:{url:'',managed:true,status:'error',reason:'unavailable'}});
    });
    return ()=>{active=false;clearTimeout(timer);};
  },[current]);
  const loading:PrivateMediaAccess={url:'',managed:true,status:'resolving'};
  return {...(delegated ? settled?.media??loading : ordinary),joint:delegated};
}
