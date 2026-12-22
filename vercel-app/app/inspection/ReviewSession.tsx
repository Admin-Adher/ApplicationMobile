'use client';
import { useState,useRef,useEffect } from 'react';
import { encodePhoto,type CallInspection } from './client';
import type { InspectionLanguage, InspectionDetail, InspectionItem } from '../../lib/inspection-types';
import InspectionReview from './InspectionReview';
import styles from './session.module.css';

const copy={
  fr:['Inspection vidéo','Analyse des images et de la voix…','Tu peux fermer cet écran. La vidéo reste enregistrée et le traitement continue.','Retour','Réessayer','Inspection temporairement indisponible. Réessayez dans un instant.','Analyse indisponible. Vous pouvez relever les défauts sur la vidéo.','Ouvrir en mode manuel','Relancer avec Cloudflare Workers AI','Autoriser l’envoi de cette vidéo et du son à Cloudflare Workers AI pour une nouvelle analyse ?','Limite quotidienne d’analyse atteinte. Vous pouvez reprendre demain.','Chargement du plan et de la vidéo…'],
  en:['Video inspection','Analyzing video and voice…','You can close this screen. The recording is saved and processing continues.','Back','Retry','Inspection temporarily unavailable. Try again shortly.','Analysis unavailable. You can identify issues in the recording.','Review manually','Retry with Cloudflare Workers AI','Send this video and audio to Cloudflare Workers AI for a new analysis?','Daily limit reached. Try again tomorrow.','Loading the plan and video…'],
  es:['Inspección de vídeo','Analizando imágenes y voz…','Puedes cerrar esta pantalla. La grabación está guardada y el análisis continúa.','Volver','Reintentar','Inspección no disponible temporalmente. Reintenta en un momento.','Análisis no disponible. Puedes señalar defectos en el vídeo.','Revisar manualmente','Reintentar con Cloudflare Workers AI','¿Enviar vídeo y sonido a Cloudflare Workers AI para un nuevo análisis?','Límite diario alcanzado. Vuelve a intentarlo mañana.','Cargando el plano y el vídeo…'],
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
const received={
  fr:['Vidéo reçue. Ouvrez-la pour vérifier les images et relever les défauts.','Analyser avec l’IA'],
  en:['Video received. Open it to review the footage and record issues.','Analyze with AI'],
  es:['Vídeo recibido. Ábrelo para revisar las imágenes y registrar incidencias.','Analizar con IA'],
};
export default function ReviewSession({id,language,call,onClose}:Props) {
  const c=copy[language];
  const [detail,setDetail]=useState<InspectionDetail|null>(null);
  const [issue,setIssue]=useState('');
  const [state,setState]=useState<'load'|'analyzing'|'error'|'failed'|'ready'|'review'>('load');
  const choice=state==='failed'||state==='ready';
  const submitting=useRef(false);
  const [refresh,setRefresh]=useState(0);
  const version=useRef(0);
  const committed=useRef(false);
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
        setState(response.status==='failed'||response.status==='ready'?response.status:'review');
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
    const saved=await call({id,action:'save',version:version.current,items});
    version.current=saved.version;
  }
  async function commit(items:InspectionItem[],photos:Map<string,Blob>) {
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
  async function retry(manual=false) {
    if(submitting.current || (choice && !manual && !window.confirm(c[9]))) return;
    submitting.current=true;
    setState('load');
    try {
      if(manual) await save([]);
      else if(choice) await call({action:'analyze',id,allowAI:true});
      setRefresh(n=>n+1);
    } catch(error) {setIssue(issueCode(error));setState('error');}
    finally { submitting.current=false; }
  }
  if(state==='review'&&detail) return <InspectionReview detail={detail} language={language} onSave={save} onCommit={commit} onClose={()=>onClose(committed.current)} />;
  return <section className={styles.center}>
    <strong>{c[0]}</strong>
    {(state==='load'||state==='analyzing') && <span className={styles.spinner} aria-hidden="true"/>}
    <p role={state==='error'?'alert':'status'}>{state==='ready'?received[language][0]:state==='failed'?(detail?.error==='ai_quota'?c[10]:c[6]):state==='error'?(issues[issue]?.[language] || c[5]):state==='analyzing'?c[1]:c[11]}</p>
    {state==='analyzing'&&<small>{c[2]}</small>}
    {choice&&<button data-primary onClick={()=>void retry(true)}>{c[7]}</button>}
    {choice && detail?.aiAvailable && detail.error!=='ai_quota' && <button onClick={()=>void retry()}>{state==='ready'?received[language][1]:c[8]}</button>}
    {state==='error'&&<button data-primary onClick={()=>void retry()}>{c[4]}</button>}
    <button onClick={()=>onClose(committed.current)}>{c[3]}</button>
  </section>;
}
