import {useCallback,useLayoutEffect,useRef} from 'react';
import {AppState,Platform} from 'react-native';
import {useFocusEffect} from 'expo-router';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import {randomUUID} from 'expo-crypto';
import {useAuth} from '../context/AuthContext';
import {useNetwork} from '../context/NetworkContext';
import {supabase} from './supabase';
import {canonicalApiBaseUrl} from './apiBase';
import {privateMediaClientHeaders} from './clientVersion';
import {planCommandPending} from './nativePlanCommandsV3';
import {cleanReportCache,nativeReportTarget,sharePlanReport,type Language,type ReportRow,type ReportType} from './nativePlanReportsV3';

const remove=(uri:string)=>FileSystem.deleteAsync(uri,{idempotent:true});
const clean=()=>cleanReportCache(FileSystem.cacheDirectory,FileSystem.readDirectoryAsync,remove);
const encode=(file:Blob)=>new Promise<string>((resolve,reject)=>{
  const reader=new FileReader();
  reader.onload=()=>{
    const result=reader.result;
    if(typeof result!=='string'||!result.includes(';base64,'))return reject(Error('REPORT_ENCODING'));
    resolve(result.slice(result.indexOf(';base64,')+8));
  };
  reader.onerror=reader.onabort=()=>reject(Error('REPORT_ENCODING'));
  reader.readAsDataURL(file);
});

export function useNativePlanReportsV3(site:string|null,records:readonly ReportRow[],language:Language,view?:string|null){
  const {user,permissions,isSessionValidationPending}=useAuth();
  const {isOnline,queue}=useNetwork();
  const target=nativeReportTarget({
    org:process.env.EXPO_PUBLIC_PLAN_REPORT_V3_ORG,site:process.env.EXPO_PUBLIC_PLAN_REPORT_V3_SITE,
    sync:process.env.EXPO_PUBLIC_PLAN_SYNC_V3_ORG,writes:process.env.EXPO_PUBLIC_PLAN_WRITES_V3_ORG,
    media:process.env.EXPO_PUBLIC_PLAN_MEDIA_V3_ORG,mediaSite:process.env.EXPO_PUBLIC_PLAN_MEDIA_V3_SITE,
    photo:process.env.EXPO_PUBLIC_PLAN_PHOTO_V3_ORG,photoSite:process.env.EXPO_PUBLIC_PLAN_PHOTO_V3_SITE,
  },Platform.OS,user,site,permissions.canExport,isOnline&&!isSessionValidationPending);
  const scope=JSON.stringify([target,user?.id,user?.organizationId,user?.companyId,user?.role,
    user?.permissionsOverride,permissions.canExport,site,language,view]);
  const pilot=!!target;
  const live=useRef({scope,records,queue});
  live.current={scope,records,queue};
  const active=useRef<AbortController|null>(null);
  const focused=useRef(false);
  useLayoutEffect(()=>()=>{active.current?.abort();},[scope]);
  useFocusEffect(useCallback(()=>{
    focused.current=true;
    if(pilot)void clean().catch(()=>{});
    return ()=>{focused.current=false;active.current?.abort();};
  },[pilot]));
  const legacy=()=>!target&&live.current.scope===scope&&focused.current;

  async function share(type:ReportType,rows:readonly ReportRow[]){
    const auth=supabase?.auth;
    if(!auth||!target?.allowed||active.current||!focused.current||live.current.scope!==scope)
      throw Error('REPORT_UNAVAILABLE');
    const controller=active.current=new AbortController();
    const cancel=()=>controller.abort();
    let handedOff=false;
    const timeout=setTimeout(cancel,55000);
    // Opening the OS chooser can background the app. No bytes may be
    // prepared in the background, and expiry still deletes the shared file.
    const state=AppState.addEventListener('change',value=>{if(value!=='active'&&!handedOff)cancel();});
    const {data:{subscription}}=auth.onAuthStateChange((event,session)=>{
      if(!session||session.user.id!==target.owner||event==='SIGNED_OUT'||event==='USER_UPDATED')cancel();
    });
    try {
      await clean();
      await sharePlanReport({
        target,type,rows,language,signal:controller.signal,cache:FileSystem.cacheDirectory,randomId:randomUUID,
        current:()=>focused.current&&scope===live.current.scope&&AppState.currentState==='active',
        records:()=>live.current.records,
        pending:id=>planCommandPending(live.current.queue,id)||planCommandPending(live.current.queue,id,true),
        origin:canonicalApiBaseUrl(),headers:privateMediaClientHeaders(),
        async session(){
          const {data,error}=await auth.getSession();
          return error?null:data.session;
        },
        available:Sharing.isAvailableAsync,encode,remove,
        write:(uri,body)=>FileSystem.writeAsStringAsync(uri,body,{encoding:FileSystem.EncodingType.Base64}),
        async share(uri,mimeType){
          handedOff=true;
          await Sharing.shareAsync(uri,{mimeType,UTI:mimeType==='text/csv'?'public.comma-separated-values-text':'com.adobe.pdf'});
        },
      });
    } finally {
      clearTimeout(timeout);
      subscription.unsubscribe();
      state.remove();
      active.current=null;
    }
  }
  return {pilot,allowed:target?.allowed??false,share,legacy};
}
