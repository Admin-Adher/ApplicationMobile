'use client';
import { lazy, Suspense, useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { waitForInspectionCatalog } from '../../lib/plan-read-priority';
import { webInspection } from './client';
import { saveClip, listClips, removeClip, sendClip, type LocalCapture } from './web-queue';
import type { InspectionLanguage, InspectionSummary } from '../../lib/inspection-types';
import styles from './session.module.css';

const WebCapture=lazy(()=>import('./WebCapture'));
const ReviewSession=lazy(()=>import('./ReviewSession'));
const labels={
  fr:['Inspection vidéo','Filmer ou importer','Mes inspections','Fermer','Envoi de la vidéo…','À envoyer','Envoyer','Supprimer','Supprimer cette inspection et son enregistrement ?','Vidéo enregistrée sur cet appareil. Relancez l’envoi à la reconnexion.','Analyse en cours','À vérifier','Validée','Reprendre l’inspection','Aucune inspection sur ce plan.','Les vidéos sont conservées 30 jours après leur envoi. Seules les réserves validées sont partagées.','Connexion indisponible.','Réseau rétabli.','Inspection IA'],
  en:['Video inspection','Record or import','My inspections','Close','Uploading video…','Saved locally','Upload','Delete','Delete this inspection and its recording?','Video saved on this device. Retry the upload when connected.','Analyzing','To review','Approved','Resume review','No inspections on this plan.','Videos are kept for 30 days after upload. Only approved issues are shared.','Connection unavailable.','Back online.','AI inspection'],
  es:['Inspección de vídeo','Grabar o importar','Mis inspecciones','Cerrar','Enviando vídeo…','Por enviar','Enviar','Eliminar','¿Eliminar la inspección y su grabación?','Vídeo guardado en este dispositivo. Reintenta el envío cuando tengas conexión.','En análisis','Por revisar','Validada','Retomar inspección','Sin inspecciones en este plano.','Los vídeos se conservan 30 días tras el envío. Solo se comparten las incidencias validadas.','Sin conexión.','Conexión restablecida.','Inspección IA'],
};
const feedback={
  fr:{checking:'Vérification de l’accès…',denied:'Inspection indisponible sur ce plan.',retry:'Vérification impossible. Réessayer'},
  en:{checking:'Checking access…',denied:'Inspection unavailable for this plan.',retry:'Access check failed. Retry'},
  es:{checking:'Comprobando acceso…',denied:'Inspección no disponible para este plano.',retry:'No se pudo verificar. Reintentar'},
};
type Props = {language:InspectionLanguage; owner:string; planId:string; revision:string; planName:string; planUrl:string;
  fileType:string; onRefresh:()=>void};
type Catalog = { enabled:boolean; aiAvailable:boolean; inspections:InspectionSummary[] };
// The standalone inspection viewer is also bundled without Next.js.
// An absent build-time environment can never opt that viewer in.
function splitPicker(){
  if(typeof window==='undefined'||new URLSearchParams(window.location.search).get('choose')!=='split')return false;
  try{return process.env.NEXT_PUBLIC_VERCEL_ENV==='preview';}catch{return false;}
}
export default function InspectionEntry(props:Props) {
  const {language,owner,planId,revision,planName,planUrl,fileType}=props;
  // Only the explicit preview picker opts in. This hint changes scheduling
  // only. Even in that flow the catalog must authorize the actual click.
  const catalogOnDemand=splitPicker();
  const c=labels[language];
  const call=useMemo(()=>webInspection(owner),[owner]);
  const [catalog,setCatalog]=useState<Catalog|null>(null);
  const [local,setLocal]=useState<LocalCapture[]>([]);
  const [mode,setMode]=useState<'closed'|'home'|'capture'|'sending'|'review'>('closed');
  const [message,setMessage]=useState('');
  const [review,setReview]=useState('');
  const dialog=useRef<HTMLDialogElement>(null);
  const busy=useRef(false);
  const [access,setAccess]=useState<'automatic'|'ready'|'checking'|'denied'|'retry'>('automatic');
  const checking=useRef<AbortController|null>(null);
  const enabled=!!catalog?.enabled;
  const open=mode!=='closed';
  const refresh=useCallback(async(signal?:AbortSignal,enter=false)=>{
    const clips=await listClips(owner,planId).catch(()=>null);
    if(signal?.aborted) return;
    if(!enter) setLocal(clips??[]);
    if(signal && !enter){
      // Only a confirmed empty queue may skip the automatic server check.
      if(catalogOnDemand && clips?.length===0){setAccess('ready'); return;}
      setAccess('automatic');
      await waitForInspectionCatalog(signal,!!clips?.length);
      if(signal.aborted) return;
    }
    try {
      const res:Catalog=await call({action:'list',planId},signal);
      if(signal?.aborted) return;
      if(enter){
        if(res?.enabled!==true || !Array.isArray(res.inspections)){
          setCatalog(null); setAccess('denied'); return;
        }
        setLocal(clips??[]);
        setAccess('ready');
        setMode('home');
      }
      setCatalog(res);
    } catch(error) {
      if(signal?.aborted) return;
      if(enter){
        setCatalog(null);
        setAccess(error instanceof Error && ['SESSION','FORBIDDEN'].includes(error.message)?'denied':'retry');
      } else setMessage(c[16]);
    }
  },[owner,planId,call,c,catalogOnDemand]);
  useEffect(()=>{
    const initial=new AbortController();
    void refresh(initial.signal);
    return ()=>{initial.abort();checking.current?.abort();checking.current=null;};
  },[refresh]);
  function openInspection(){
    if(checking.current) return;
    setMessage('');
    if(!catalogOnDemand || access==='automatic' || local.length){
      if(enabled){setMode('home');void refresh();}
      return;
    }
    const controller=new AbortController();
    checking.current=controller;
    setAccess('checking');
    void refresh(controller.signal,true).finally(()=>{
      if(checking.current===controller) checking.current=null;
    });
  }
  useEffect(()=>{
    if(!open || !enabled) return;
    const modal=dialog.current;
    modal?.showModal();
    return ()=>modal?.close();
  },[open,enabled]);
  const submit=useCallback(async(clip:LocalCapture,foreground:boolean)=>{
    if(busy.current) return;
    busy.current=true;
    if(foreground) setMode('sending');
    try {
      const id=await sendClip(clip,call);
      setMessage('');
      if(foreground) {setReview(id); setMode('review');}
    } catch {
      setMessage(c[9]);
      if(foreground) setMode('home');
    } finally {busy.current=false;await refresh();}
  },[call,c,refresh]);
  useEffect(()=>{
    if(!enabled || !local.length) return;
    const resume=async()=>{
      if(mode==='capture' || mode==='review' || busy.current) return;
      for(const clip of local) if(clip.start.revision===revision) await submit(clip,false);
    };
    window.addEventListener('online',resume);
    return ()=>window.removeEventListener('online',resume);
  },[local,revision,enabled,mode,submit]);

  const notice=feedback[language];
  if(catalogOnDemand && access==='denied') return <span role="status">{notice.denied}</span>;
  if(!enabled && (!catalogOnDemand || access==='automatic')) return null;
  const visible=(catalog?.inspections || []).filter(r=>r.planId===planId && !local.some(l=>l.start.id===r.id));
  const title=access==='checking'||access==='retry'?notice[access]:catalog?.aiAvailable?c[18]:c[0];
  const stamp=(date:string)=>new Date(date).toLocaleString(language,{dateStyle:'medium',timeStyle:'short'});
  async function discard(id:string,offline:boolean) {
    if(!window.confirm(c[8])) return;
    try {
      if(offline) {
        if(catalog?.inspections.some(r=>r.id===id)) await call({action:'discard',id});
        await removeClip(owner,id);
      } else await call({action:'discard',id});
      await refresh();
    } catch {setMessage(c[16]);}
  }
  return <>
    <button className={styles.trigger} data-inspection-button type="button" aria-label={title} title={title}
      aria-busy={access==='checking'} aria-disabled={access==='checking'} aria-live="polite" onClick={openInspection}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinejoin="round" strokeWidth="1.8" aria-hidden="true">
        <rect x="2" y="5" width="13" height="14" rx="3"/><path d="M15 10l7-4v12l-7-4z"/></svg>
      <span>{title}</span>
    </button>
    {open && enabled && createPortal(<dialog data-bt-i18n-skip="true" ref={dialog} className={styles.dialog}
      onCancel={e=>{e.preventDefault();if(mode==='home') setMode('closed');
        else if(mode==='review') window.dispatchEvent(new CustomEvent('inspection.back',{cancelable:true}));}} aria-label={c[0]} lang={language}>
      <div className={styles.body}>
      <Suspense fallback={<div className={styles.center} role="status">{c[0]}…</div>}>
        {mode==='home' && <section className={styles.homePanel}>
          <div className={styles.title}><div><small>{planName} {revision}</small><h2>{c[0]}</h2></div>
          <button type="button" onClick={()=>setMode('closed')}>{c[3]}</button></div>
          <button type="button" data-primary onClick={()=>setMode('capture')}>{c[1]}</button>
          <h3>{c[2]}</h3>
          {message&&<p role="status">{message}</p>}
          {!visible.length && !local.length && <p>{c[14]}</p>}
          {local.map(clip=><article key={clip.start.id}>
            <strong>{c[5]}<small>{stamp(clip.createdAt)}</small></strong>
            <button type="button" onClick={()=>void submit(clip,true)}>{c[6]}</button>
            <button type="button" onClick={()=>void discard(clip.start.id,true)}>{c[7]}</button>
          </article>)}
          {visible.map(r=><article key={r.id}>
            <button type="button" className={styles.item} disabled={r.status==='uploading'}
              onClick={()=>{setReview(r.id);setMode('review');}}>
              <strong>{r.status==='analyzing'?c[10]:r.status==='committed'?c[12]:r.status==='failed'?c[13]:r.status==='uploading'?c[5]:c[11]} · {Math.ceil(r.duration)} s{r.count?' ('+r.count+')':''}</strong>
              <small>{stamp(r.createdAt)}</small>
            </button>
            {!['committed','analyzing'].includes(r.status)&&<button type="button" onClick={()=>void discard(r.id,false)}>{c[7]}</button>}
          </article>)}
          <p>{c[15]}</p>
        </section>}
        {mode==='capture' && <WebCapture {...{language,planName,planUrl,fileType}} aiAvailable={!!catalog?.aiAvailable}
          initialPoint={null} onCancel={()=>setMode('home')}
          onCapture={async({file,zones,duration,language:outputLanguage,allowAI})=>{
            const clip:LocalCapture={owner,file,createdAt:new Date().toISOString(),start:{id:crypto.randomUUID(),planId,revision,duration,size:file.size,
              mime:file.type as LocalCapture['start']['mime'],zones,language:outputLanguage,allowAI}};
            await saveClip(clip);
            await submit(clip,true);
          }}/>}
        {mode==='sending' && <div className={styles.center} role="status">{c[4]}</div>}
        {mode==='review' && <ReviewSession id={review} language={language} call={call}
          onClose={done=>{setMode(done?'closed':'home'); if(done) props.onRefresh();void refresh();}}/>}
      </Suspense>
      </div>
    </dialog>,document.body)}
  </>;
}
