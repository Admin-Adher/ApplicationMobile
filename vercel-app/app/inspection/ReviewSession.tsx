'use client';
import { useState,useRef,useEffect } from 'react';
import { encodePhoto,type CallInspection } from './client';
import type { InspectionLanguage, InspectionDetail, InspectionItem } from '../../lib/inspection-types';
import InspectionReview from './InspectionReview';
import styles from './session.module.css';

const copy={
  fr:['Inspection vidéo','Analyse des images et de la voix…','Tu peux fermer cet écran. La vidéo reste enregistrée et le traitement continue.','Retour','Réessayer','Inspection temporairement indisponible. Réessayez dans un instant.','Chargement du plan et de la vidéo…'],
  en:['Video inspection','Analyzing video and voice…','You can close this screen. The recording is saved and processing continues.','Back','Retry','Inspection temporarily unavailable. Try again shortly.','Loading the plan and video…'],
  es:['Inspección de vídeo','Analizando imágenes y voz…','Puedes cerrar esta pantalla. La grabación está guardada y el análisis continúa.','Volver','Reintentar','Inspección no disponible temporalmente. Reintenta en un momento.','Cargando el plano y el vídeo…'],
};
type Props={ id:string; language:InspectionLanguage; call:CallInspection; onClose:(committed:boolean)=>void };
const issues:Record<string, Record<InspectionLanguage,string>>={
  BRIDGE:{
    fr:'Le lecteur ne communique plus avec BuildTrack. Rouvrez l’inspection. Si le problème persiste, mettez l’application à jour sans la désinstaller.',
    en:'The viewer cannot reach BuildTrack. Reopen this inspection. If this continues, update the app without uninstalling it.',
    es:'El visor no se comunica con BuildTrack. Vuelve a abrir la inspección. Si continúa, actualiza la aplicación sin desinstalarla.',
  },
  SESSION:{fr:'Session expirée. Reconnectez-vous avec le même compte.',en:'Session expired. Sign in again with the same account.',es:'La sesión caducó. Vuelve a entrar con la misma cuenta.'},
  FORBIDDEN:{fr:'Cette inspection a expiré ou votre compte n’y a plus accès.',en:'This inspection expired or your account no longer has access.',es:'Esta inspección caducó o tu cuenta ya no tiene acceso.'},
  CLIENT:{fr:'Mettez BuildTrack à jour pour ouvrir cette inspection.',en:'Update BuildTrack to open this inspection.',es:'Actualiza BuildTrack para abrir esta inspección.'},
  TIMEOUT:{fr:'La demande a pris trop de temps. Réessayez.',en:'The request timed out. Try again.',es:'La solicitud tardó demasiado. Vuelve a intentarlo.'},
  NETWORK:{fr:'Connexion interrompue. Réessayez une fois le réseau rétabli.',en:'Connection lost. Retry when you’re back online.',es:'Se perdió la conexión. Reintenta cuando tengas red.'},
  REVISION:{fr:'Le plan a changé. Revenez à la liste et vérifiez sa révision.',en:'The plan changed. Go back and check the revision.',es:'El plano cambió. Vuelve a la lista y comprueba la revisión.'},
  UPLOAD:{fr:'L’envoi est encore en attente. Revenez à la liste pour le reprendre.',en:'Upload pending. Go back to the list to resume.',es:'Envío pendiente. Vuelve a la lista para reanudarlo.'},
  RATE:{fr:'Trop de demandes. Réessayez dans une minute.',en:'Too many requests. Try again in a minute.',es:'Demasiadas solicitudes. Reintenta en un minuto.'},
};
function issueCode(error:unknown) {
  if (error instanceof TypeError) return 'NETWORK';
  if (error instanceof Error) return error.name==='TimeoutError'?'TIMEOUT':error.message;
  return '';
}
export default function ReviewSession({id,language,call,onClose}:Props) {
  const c=copy[language];
  const [detail,setDetail]=useState<InspectionDetail|null>(null);
  const [issue,setIssue]=useState('');
  const [state,setState]=useState<'load'|'analyzing'|'error'|'review'>('load');
  const [analysisPending,setAnalysisPending]=useState(false);
  const mounted=useRef(false);
  const submitting=useRef(false);
  const [refresh,setRefresh]=useState(0);
  const version=useRef(0);
  const committed=useRef(false);
  useEffect(()=>{
    mounted.current=true;
    return ()=>{mounted.current=false;};
  },[]);
  useEffect(()=>{
    if(state==='review') return; // The editor handles its own dirty state.
    function back(event:Event) {
      event.preventDefault();
      onClose(committed.current);
    }
    window.addEventListener('inspection.back',back);
    return ()=>window.removeEventListener('inspection.back',back);
  },[state,onClose]);
  useEffect(()=>{
    let live=true;
    let timer:number|undefined;
    async function read(retried=false) {
      const start=Date.now();
      try {
        const response=await call({action:'get',id}) as InspectionDetail;
        if(!live) return;
        if(response.id!==id) throw Error();
        if(response.status==='analyzing') {
          setState('analyzing');
          timer=window.setTimeout(read,3800);
          return;
        }
        version.current=response.version;
        committed.current=response.status==='committed';
        setDetail(response);
        setState('review');
      } catch(error) {
        if(!live) return;
        const code=issueCode(error);
        // Only a quick, transient read failure warrants one extra attempt.
        // Never repeat a save, an analysis or a commitment automatically.
        if(!retried && Date.now()-start<5_000 && (code==='NETWORK'||code==='UNAVAILABLE')) {
          timer=window.setTimeout(()=>void read(true),1200);
          return;
        }
        setIssue(code);
        setState('error');
      }
    }
    void read();
    return ()=>{live=false;window.clearTimeout(timer);};
  },[call,id,refresh]);

  async function save(items:InspectionItem[]) {
    const saved=await call({id,action:'save',version:version.current,items,editDraft:true,clearDraft:items.length===0});
    if(saved?.version!==version.current+1) throw Error('CONFLICT');
    version.current=saved.version;
  }
  async function analyze(items:InspectionItem[],dirty:boolean):Promise<InspectionDetail> {
    if(submitting.current || committed.current) throw Error('CONFLICT');
    submitting.current=true;
    try {
      if(dirty) {
        try { await save(items); }
        catch(error) { throw Error(issueCode(error)==='CONFLICT'?'CONFLICT':'SAVE'); }
      }
      if(!mounted.current) throw Error('SESSION');
      const base=version.current;
      const receipt=await call({action:'analyze',allowAI:true,version:base,id}).catch(error=>{
        const code=issueCode(error);
        // A missing receipt is ambiguous. Reload the persisted draft instead
        // of resending the video or assuming the launch failed.
        throw Error(['NETWORK','TIMEOUT','BRIDGE','UNAVAILABLE'].includes(code)?'PENDING':code);
      });
      if(receipt?.id!==id || !['analyzing','failed'].includes(receipt.status)) throw Error('CONFLICT');
      // The server has acknowledged the draft. Leaving now is safe. Only
      // reads are retried, never a save, an AI request or a commitment.
      setAnalysisPending(true);
      const deadline=Date.now()+205_000;
      let failures=0;
      while(mounted.current && Date.now()<deadline) {
        let result:InspectionDetail;
        try {
          result=await call({action:'get',id});
          failures=0;
        } catch(error) {
          const code=issueCode(error);
          if(!['NETWORK','TIMEOUT','BRIDGE','UNAVAILABLE'].includes(code)) throw Error(code);
          if(++failures>3) throw Error('PENDING');
          await new Promise(resolve=>window.setTimeout(resolve,1500*failures));
          continue;
        }
        if(result.id!==id) throw Error('CONFLICT');
        if(result.status==='analyzing') {
          await new Promise(resolve=>window.setTimeout(resolve,2400));
          continue;
        }
        // One write claims the draft, a second finishes the job. Refuse
        // to adopt a newer edit made on another device while we waited.
        if(!['review','failed'].includes(result.status) || result.version!==base+2 ||
           !items.every(item=>result.items.some(row=>row.id===item.id))) throw Error('CONFLICT');
        version.current=result.version;
        return result;
      }
      throw Error('PENDING');
    } finally {
      submitting.current=false;
      if(mounted.current) setAnalysisPending(false);
    }
  }
  async function commit(items:InspectionItem[],photos:Map<string,Blob>,draft:InspectionItem[],onDraftSaved:()=>void) {
    // Persist the entire review (also unselected suggestions) before posting
    // individual frames. A failed transfer can be resumed from the draft.
    await save(draft);
    onDraftSaved();
    const prepared:InspectionItem[]=[];
    for(const item of items) {
      const photo=photos.get(item.id);
      if(!photo) throw Error('PHOTO');
      const jpeg=await encodePhoto(photo);
      const { photoRef }=await call({id,action:'frame',itemId:item.id,version:version.current,jpeg});
      prepared.push({...item,photoRef});
    }
    const result=await call({id,action:'commit',version:version.current,items:prepared});
    committed.current=true;
    return result.created;
  }
  function resume() {
    setState('load');
    setRefresh(n=>n+1);
  }
  if(state==='review'&&detail) return <InspectionReview detail={detail} language={language} onSave={save}
    onAnalyze={analyze} onResume={resume} analysisPending={analysisPending} onCommit={commit} onClose={()=>onClose(committed.current)} />;
  return <section className={styles.center}>
    <strong>{c[0]}</strong>
    {(state==='load'||state==='analyzing') && <span className={styles.spinner} aria-hidden="true"/>}
    <p role={state==='error'?'alert':'status'}>{state==='error'?(issues[issue]?.[language] || c[5]):state==='analyzing'?c[1]:c[6]}</p>
    {state==='analyzing'&&<small>{c[2]}</small>}
    {state==='error'&&<button data-primary onClick={resume}>{c[4]}</button>}
    <button onClick={()=>onClose(committed.current)}>{c[3]}</button>
  </section>;
}
