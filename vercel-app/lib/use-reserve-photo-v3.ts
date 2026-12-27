'use client';
import { useEffect, useState } from 'react';
import { fetchReservePhoto, reservePhotoTarget, type PhotoTarget } from '../../lib/reservePhotoAccessV3';
import { supabaseBrowser } from './supabase-browser';

type Profile={id:string;role:string;organization_id?:string|null};
type Reserve={id?:string;organization_id?:string|null;chantier_id?:string|null;chantierId?:string|null;
  deleted_at?:unknown;deletedAt?:unknown;archived_at?:unknown;archivedAt?:unknown};
export function webPhotoTarget(profile?:Profile|null,row?:Reserve|null){
  return reservePhotoTarget({
    org:process.env.NEXT_PUBLIC_PLAN_PHOTO_V3_ORG,
    site:process.env.NEXT_PUBLIC_PLAN_PHOTO_V3_SITE,
    syncOrg:process.env.NEXT_PUBLIC_PLAN_SYNC_V3_ORG,
  },{id:profile?.id,role:profile?.role,org:profile?.organization_id},{
    id:row?.id,org:row?.organization_id??null,site:row?.chantier_id??row?.chantierId,
    removed:Boolean(row?.deleted_at||row?.deletedAt||row?.archived_at||row?.archivedAt),
  });
}

async function session(){
  const {data,error}=await supabaseBrowser.auth.getSession();
  const auth=data?.session;
  return error||!auth?null:{userId:auth.user.id,accessToken:auth.access_token,expiresAt:auth.expires_at??0};
}

// Never save the image to the project's caches. Revoke the object URL on
// unmount, scope change, deadline, sign-out, tab hiding or navigation.
export function useWebReservePhoto(target:PhotoTarget|null,source:unknown,immediate:boolean) {
  const [node,observe]=useState<HTMLElement|null>(null);
  const [result,setResult]=useState<{key:string;url:string;deadline:number}|null>(null);
  const ref=typeof source==='string'?source:'';
  const key=target?JSON.stringify([target,ref]):'';
  useEffect(()=>{
    if(!key||!node)return;
    const [scope,value]=JSON.parse(key) as [PhotoTarget,string];
    let controller:AbortController|undefined;
    let timer:ReturnType<typeof setTimeout>|undefined;
    let url='',visible=immediate,stopped=false;
    const clear=()=>{
      clearTimeout(timer);
      controller?.abort();
      controller=undefined;
      if(url)URL.revokeObjectURL(url);
      url='';
    };
    const close=()=>{
      clear();
      if(!stopped)setResult({key,url:'',deadline:0});
    };
    const start=()=>{
      if(controller||stopped||!visible||document.hidden)return;
      if(!scope.allowed){close();return;}
      const active=controller=new AbortController();
      setResult(null);
      timer=setTimeout(close,18000);
      void fetchReservePhoto(scope,value,{origin:window.location.origin,session,headers:{
        'x-buildtrack-client':'web','x-buildtrack-media-protocol':'1',
      }},active.signal).then(({blob,deadline})=>{
        if(active.signal.aborted||stopped)return;
        if(document.hidden||deadline<=Date.now()){close();return;}
        url=URL.createObjectURL(blob);
        clearTimeout(timer);
        timer=setTimeout(close,deadline-Date.now());
        setResult({key,url,deadline});
      }).catch(()=>{if(!active.signal.aborted)close();});
    };
    const visibility=()=>{if(document.hidden)close();else start();};
    const observer=!immediate&&typeof IntersectionObserver!=='undefined'?new IntersectionObserver(entries=>{
      visible=entries.some(e=>e.isIntersecting);
      if(visible)start();else close();
    },{rootMargin:'280px'}):null;
    const {data}=supabaseBrowser.auth.onAuthStateChange((event,current)=>{
      if(event==='SIGNED_OUT'||!current||current.user.id!==scope.actor)close();
    });
    document.addEventListener('visibilitychange',visibility);
    window.addEventListener('pagehide',close);
    window.addEventListener('pageshow',visibility);
    if(observer)observer.observe(node);
    else {visible=true;start();}
    return ()=>{
      stopped=true;clear();
      observer?.disconnect();
      data.subscription.unsubscribe();
      document.removeEventListener('visibilitychange',visibility);
      window.removeEventListener('pagehide',close);
      window.removeEventListener('pageshow',visibility);
    };
  },[key,node,immediate]);
  const current=result?.key===key?result:null;
  const url=current&&current.deadline>Date.now()?current.url:'';
  return {observe,url,status:url?'ready':current?'unavailable':'resolving'};
}
