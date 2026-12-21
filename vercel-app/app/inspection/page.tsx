'use client';

import {useEffect,useState} from 'react';
import ReviewSession from './ReviewSession';
import { nativeClose, nativeInspection, type CallInspection } from './client';
import type { InspectionLanguage } from '../../lib/inspection-types';
import styles from './session.module.css';

export default function InspectionPage() {
  const [session,setSession]=useState<{id:string; language:InspectionLanguage; call:CallInspection}|null>(null);
  useEffect(()=>{
    const params=new URLSearchParams(location.search);
    const id=params.get('id')||'';
    const lang=params.get('lang');
    if(params.get('native')==='1' && /^[a-f0-9-]{36}$/i.test(id) && 'ReactNativeWebView' in window) {
      setSession({id,language:lang==='en'||lang==='es'?lang:'fr',call:nativeInspection(id)});
    }
  },[]);
  return <main className={styles.native} lang={session?.language}>
    {session ? <ReviewSession {...session} onClose={done=>nativeClose(session.id,done)}/> :
      <a className={styles.home} href="/web">BuildTrack · Plans</a>}
  </main>;
}
