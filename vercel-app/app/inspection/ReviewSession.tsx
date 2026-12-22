'use client';
import { useState,useRef,useEffect } from 'react';
import { encodePhoto,type CallInspection } from './client';
import type { InspectionLanguage, InspectionDetail, InspectionItem } from '../../lib/inspection-types';
import InspectionReview from './InspectionReview';
import styles from './session.module.css';

const copy={
  fr:['Inspection vidéo','Analyse des images et de la voix…','Tu peux fermer cet écran. La vidéo reste enregistrée et le traitement continue.','Retour','Réessayer','Impossible de charger cette inspection. Vérifiez la connexion et les droits du chantier.','Analyse indisponible. Vous pouvez relever les défauts sur la vidéo.','Ouvrir en mode manuel','Relancer avec Cloudflare Workers AI','Autoriser l’envoi de cette vidéo et du son à Cloudflare Workers AI pour une nouvelle analyse ?','Limite quotidienne d’analyse atteinte. Vous pouvez reprendre demain.','Chargement du plan et de la vidéo…'],
  en:['Video inspection','Analyzing video and voice…','You can close this screen. The recording is saved and processing continues.','Back','Retry','Unable to open the inspection. Check your connection and project access.','Analysis unavailable. You can identify issues in the recording.','Review manually','Retry with Cloudflare Workers AI','Send this video and audio to Cloudflare Workers AI for a new analysis?','Daily limit reached. Try again tomorrow.','Loading the plan and video…'],
  es:['Inspección de vídeo','Analizando imágenes y voz…','Puedes cerrar esta pantalla. La grabación está guardada y el análisis continúa.','Volver','Reintentar','No se puede abrir la inspección. Verifica la conexión y los permisos de la obra.','Análisis no disponible. Puedes señalar defectos en el vídeo.','Revisar manualmente','Reintentar con Cloudflare Workers AI','¿Enviar vídeo y sonido a Cloudflare Workers AI para un nuevo análisis?','Límite diario alcanzado. Vuelve a intentarlo mañana.','Cargando el plano y el vídeo…'],
};
type Props={ id:string; language:InspectionLanguage; call:CallInspection; onClose:(committed:boolean)=>void };
const received={
  fr:['Vidéo reçue. Ouvrez-la pour vérifier les images et relever les défauts.','Analyser avec l’IA'],
  en:['Video received. Open it to review the footage and record issues.','Analyze with AI'],
  es:['Vídeo recibido. Ábrelo para revisar las imágenes y registrar incidencias.','Analizar con IA'],
};
export default function ReviewSession({id,language,call,onClose}:Props) {
  const c=copy[language];
  const [detail,setDetail]=useState<InspectionDetail|null>(null);
  const [state,setState]=useState<'load'|'analyzing'|'error'|'failed'|'ready'|'review'>('load');
  const choice=state==='failed'||state==='ready';
  const submitting=useRef(false);
  const [refresh,setRefresh]=useState(0);
  const version=useRef(0);
  const committed=useRef(false);
  useEffect(()=>{
    let live=true;
    let timer:number|undefined;
    async function read() {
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
      } catch { if(live) setState('error'); }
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
    } catch {setState('error');}
    finally { submitting.current=false; }
  }
  if(state==='review'&&detail) return <InspectionReview detail={detail} language={language} onSave={save} onCommit={commit} onClose={()=>onClose(committed.current)} />;
  return <section className={styles.center}>
    <strong>{c[0]}</strong>
    <p role="status">{state==='ready'?received[language][0]:state==='failed'?(detail?.error==='ai_quota'?c[10]:c[6]):state==='error'?c[5]:state==='analyzing'?c[1]:c[11]}</p>
    {state==='analyzing'&&<small>{c[2]}</small>}
    {choice&&<button data-primary onClick={()=>void retry(true)}>{c[7]}</button>}
    {choice && detail?.aiAvailable && detail.error!=='ai_quota' && <button onClick={()=>void retry()}>{state==='ready'?received[language][1]:c[8]}</button>}
    {state==='error'&&<button data-primary onClick={()=>void retry()}>{c[4]}</button>}
    <button onClick={()=>onClose(committed.current)}>{c[3]}</button>
  </section>;
}
