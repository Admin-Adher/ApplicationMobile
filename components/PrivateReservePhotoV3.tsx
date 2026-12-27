import { useEffect, useState, type ComponentProps } from 'react';
import { ActivityIndicator, AppState, Text, View } from 'react-native';
import type { Reserve, User } from '@/constants/types';
import { canonicalApiBaseUrl } from '@/lib/apiBase';
import { privateMediaClientHeaders } from '@/lib/clientVersion';
import { getSupabaseAuthenticatedSession } from '@/lib/supabaseRest';
import { supabase } from '@/lib/supabase';
import { fetchReservePhoto, reservePhotoTarget, type PhotoTarget } from '@/lib/reservePhotoAccessV3';
import { PhotoWithAnnotations } from './PhotoAnnotator';

export function nativePhotoTarget(user:User|null|undefined,reserve?:Reserve) {
  return reservePhotoTarget({
    org:process.env.EXPO_PUBLIC_PLAN_PHOTO_V3_ORG,
    site:process.env.EXPO_PUBLIC_PLAN_PHOTO_V3_SITE,
    syncOrg:process.env.EXPO_PUBLIC_PLAN_SYNC_V3_ORG,
  },{id:user?.id,role:user?.role,org:user?.organizationId},{
    id:reserve?.id,site:reserve?.chantierId,removed:Boolean(reserve?.archivedAt||reserve?.deletedAt),
  });
}

type Props=ComponentProps<typeof PhotoWithAnnotations>&{target:PhotoTarget|null};
type Preview={key:string;uri:string;deadline:number};

export function PrivateReservePhotoV3({target,...props}:Props){
  const [preview,setPreview]=useState<Preview|null>(null);
  const key=target?JSON.stringify([target,props.uri]):'';
  useEffect(()=>{
    if(!key)return;
    const [scope,ref]=JSON.parse(key) as [PhotoTarget,string];
    let controller:AbortController|undefined;
    let timer:ReturnType<typeof setTimeout>|undefined;
    let reader:FileReader|undefined;
    let stopped=false;
    const close=()=>{
      clearTimeout(timer);
      controller?.abort();
      controller=undefined;
      if(reader?.readyState===1)reader.abort();
      reader=undefined;
      if(!stopped)setPreview({key,uri:'',deadline:0});
    };
    const start=()=>{
      if(controller||stopped||AppState.currentState!=='active')return;
      if(!scope.allowed){close();return;}
      const active=controller=new AbortController();
      setPreview(null);
      timer=setTimeout(close,18000);
      void fetchReservePhoto(scope,ref,{
        origin:canonicalApiBaseUrl(),headers:privateMediaClientHeaders(),session:getSupabaseAuthenticatedSession,
      },active.signal).then(({blob,deadline})=>{
        if(active.signal.aborted||stopped)return;
        // Never hand the original reference to Image.getSize or MediaImage.
        const file=reader=new FileReader();
        file.onload=()=>{
          if(active.signal.aborted||stopped)return;
          if(typeof file.result!=='string'||!file.result.startsWith('data:'+blob.type+';base64,')||
             AppState.currentState!=='active'||deadline<=Date.now()){close();return;}
          clearTimeout(timer);
          timer=setTimeout(close,deadline-Date.now());
          setPreview({key,uri:file.result,deadline});
        };
        file.onerror=()=>{if(!active.signal.aborted)close();};
        file.readAsDataURL(blob);
      }).catch(()=>{if(!active.signal.aborted)close();});
    };
    if(!supabase){close();return;}
    const state=AppState.addEventListener('change',value=>{if(value==='active')start();else close();});
    const auth=supabase.auth.onAuthStateChange((event,session)=>{
      if(event==='SIGNED_OUT'||!session||session.user.id!==scope.actor)close();
    });
    start();
    return ()=>{stopped=true;close();state.remove();auth.data.subscription.unsubscribe();};
  },[key]);
  if(!target)return <PhotoWithAnnotations {...props}/>;
  const current=preview?.key===key?preview:null;
  if(current?.uri&&current.deadline>Date.now())
    return <PhotoWithAnnotations {...props} key={key} uri={current.uri}/>;
  return <View style={[props.style,{alignItems:'center',justifyContent:'center',backgroundColor:'#F3F4F6'}]}>
    {current?<Text style={{color:'#374151',textAlign:'center'}}>Photo indisponible</Text>:<ActivityIndicator/>}
  </View>;
}
