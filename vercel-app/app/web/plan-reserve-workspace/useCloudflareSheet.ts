'use client';
import {useEffect,useState} from 'react';
import type {PrivateMediaAccess} from '../../../lib/private-media-client';
import type {VolumeLaunch} from './volume-launch';

// Drop the old grant before rechecking. A denial must leave the viewer
// closed until an explicit retry. Only the initial non-joint reader may
// fall through to the separate private media resolver.
export function watchSheet(current:VolumeLaunch,renew:boolean,publish:(media?:PrivateMediaAccess)=>void){
  let active=true;
  let timer:ReturnType<typeof setTimeout>|undefined;
  let refreshing=false;
  async function load(next=false){
    if(!active)return;
    if(next){
      refreshing=true;
      publish({url:'',managed:true,status:'resolving'});
    }
    try{
      const url=await (next?current.renew():current.media());
      if(!active)return;
      if(!url){
        if(next)throw Error('FORBIDDEN');
        publish();return;
      }
      publish({url,managed:true,status:'ready'});
      timer=setTimeout(()=>{
        if(!active)return;
        if(renew)void load(true);
        else publish();
      },105000);
    }catch{
      if(active)publish({url:'',managed:true,status:'error',reason:'unavailable'});
    }finally{refreshing=false;}
  }
  void load();
  return ()=>{active=false;clearTimeout(timer);if(refreshing)current.dispose();};
}

// No signed URL in the shared media cache. The URL is held by this exact
// opening, only until the early refresh deadline or selection change.
export function useCloudflareSheet(source:string,planId:string|undefined,launch?:VolumeLaunch){
  const [result,setResult]=useState<{launch:VolumeLaunch;media?:PrivateMediaAccess}>();
  const current=launch && source && planId ? launch : undefined;
  const settled=current && current===result?.launch ? result : undefined;
  const delegated=!!current && (!settled || !!settled.media);
  useEffect(()=>{
    if(!current){setResult(undefined);return;}
    // The parent only supplies a launch in preview. The server additionally
    // scopes the joint proof to the authorized split branch.
    const renew=new URLSearchParams(window.location.search).get('choose')==='split';
    return watchSheet(current,renew,media=>setResult({launch:current,media}));
  },[current]);
  const loading:PrivateMediaAccess={url:'',managed:true,status:'resolving'};
  return delegated ? settled?.media??loading : undefined;
}
