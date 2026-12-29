'use client';

import { useState } from 'react';
import type { Lang } from '../../../../lib/copilot/contracts';
import type { VolumeIssue } from './volume-audit';
import { categories, updateReview, type Quality, type Review, type Vote } from './volume-learning';
import css from './VolumeViewer.module.css';

const names={
  fr:{wall:'Murs',door:'Portes',glazing:'Baies',slab:'Dalles',outline:'Contours',stairs:'Escaliers',furniture:'Mobilier',evidence:'Source à vérifier'},
  en:{wall:'Walls',door:'Doors',glazing:'Glazing',slab:'Slabs',outline:'Outlines',stairs:'Stairs',furniture:'Furniture',evidence:'Source to check'},
  es:{wall:'Muros',door:'Puertas',glazing:'Ventanas',slab:'Losas',outline:'Contornos',stairs:'Escaleras',furniture:'Muebles',evidence:'Verificar fuente'},
};
export function siteLabel(lang:Lang,kind:VolumeIssue['kind']){return names[lang][kind];}

function assessment(lang:Lang){
  const t=(fr:string,en:string,es:string)=>lang==='en'?en:lang==='es'?es:fr;
  return {
    title:t('Contrôle 3D','3D checks','Control 3D'),
    metrics:[t('Contrôles','Checks','Controles'),t('Corrections','Repairs','Ajustes'),t('À vérifier','Review','Revisar')],
    locate:t('Localiser les points','Show locations','Mostrar puntos'),
    hide:t('Masquer les points','Hide locations','Ocultar puntos'),
    feedback:t('Comparer au PDF','Compare with PDF','Comparar con PDF'),
    learned:t('Contrôles renforcés','Additional checks','Controles adicionales'),
    vote:t('Ton avis sur cette feuille','Your review of this sheet','Tu revisión de la hoja'),
    ok:t('Conforme au PDF','Matches PDF','Coincide con PDF'),
    issue:t('Signaler un écart','Report a mismatch','Indicar diferencia'),
    other:t('Type d’écart','Mismatch type','Tipo de diferencia'),
    undo:t('Retirer mon avis','Undo my review','Retirar mi revisión'),
    reset:t('Effacer la mémoire de ce type de plan','Forget this plan family','Olvidar este tipo de plano'),
    confirm:t('Confirmer l’effacement','Confirm removal','Confirmar borrado'),
    cancel:t('Annuler','Cancel','Cancelar'),
    unavailable:t('Stockage local indisponible.','Local storage unavailable.','Almacenamiento local no disponible.'),
    saved:t('Mise à jour locale enregistrée.','Saved locally.','Guardado localmente.'),
    recheck:t('Relire le plan','Recheck sheet','Volver a leer el plano'),
    help:t('Avis conservés sur ce navigateur pour ce chantier. Deux feuilles similaires avec le même écart renforcent les prochains contrôles.',
      'Reviews stay in this browser for this project. The same issue on two similar sheets triggers additional checks.',
      'Las revisiones se guardan en este navegador para esta obra. La misma diferencia en dos hojas similares refuerza los controles.'),
    limits:t('Les contrôles ne couvrent pas toutes les portes, les hauteurs ni les sanitaires.','Checks do not cover every doorway, heights or bathroom fixtures.','Los controles no cubren todas las puertas, las alturas ni los sanitarios.'),
  };
}

function Feedback({initial,lang,retry}:{initial:Review;lang:Lang;retry?:()=>void}){
  const t=assessment(lang);
  const [last,setLast]=useState(initial);
  const [state,setState]=useState<'ready'|'saved'|'error'>('ready');
  const [confirm,setConfirm]=useState(false);
  const [kind,setKind]=useState<typeof categories[number]>(initial.vote&&initial.vote!=='ok'?initial.vote:'wall');
  function choose(action:Vote|'undo'|'reset'){
    const next=updateReview(last,action);
    setConfirm(false);
    if(next)setLast(next);
    setState(next?'saved':'error');
  }
  return <details className={css.feedback}>
    <summary>{t.feedback}</summary>
    <p>{t.help}</p>
    {last.vote&&<strong>{t.vote} · {last.vote==='ok'?t.ok:names[lang][last.vote]}</strong>}
    <div className={css.actions}>
      <select aria-label={t.other} value={kind} onChange={e=>setKind(e.currentTarget.value as typeof kind)}>
        {categories.map(k=><option key={k} value={k}>{names[lang][k]}</option>)}
      </select>
      <button type="button" onClick={()=>choose(kind)}>{t.issue}</button>
    </div>
    <div className={css.actions}>
      <button type="button" aria-pressed={last.vote==='ok'} onClick={()=>choose('ok')}>{t.ok}</button>
      {last.vote&&<button type="button" onClick={()=>choose('undo')}>{t.undo}</button>}
    </div>
    <div role="status">{state==='error'?t.unavailable:state==='saved'?t.saved:null}</div>
    {state==='saved'&&retry&&<button className={css.recheck} type="button" onClick={retry}>{t.recheck}</button>}
    {last.history&&(confirm?<div className={css.actions}>
      <button type="button" onClick={()=>choose('reset')}>{t.confirm}</button>
      <button type="button" onClick={()=>setConfirm(false)}>{t.cancel}</button>
    </div>:<button className={css.forget} type="button" onClick={()=>setConfirm(true)}>{t.reset}</button>)}
  </details>;
}

export function VolumeReview({quality,lang,showing,toggle,retry,label}:{
  quality:Quality;lang:Lang;showing:boolean;toggle?:()=>void;retry?:()=>void;label:string;
}){
  const {report,review}=quality,t=assessment(lang);
  const controls=review?[...review.watch,...review.automatic]:[];
  return <section className={css.review} aria-label={t.title}>
    <strong>{t.title} · {label}</strong>
    <div className={css.metrics}>{[report.checked,report.repaired,report.remaining].map((n,i)=>
      <span key={i}><b>{n}</b>{t.metrics[i]}</span>)}</div>
    {report.issues.map(i=><div key={i.kind+i.status} data-status={i.status}>
      {names[lang][i.kind]} · {t.metrics[i.status==='review'?2:1]} ({i.count})
    </div>)}
    {toggle&&!!report.sites?.length&&<button type="button" aria-pressed={showing} onClick={toggle}>
      {showing?t.hide:t.locate} ({report.sites.length})
    </button>}
    {controls.length>0&&<div>{t.learned} · {controls.map(k=>names[lang][k]).join(', ')}</div>}
    <small>{t.limits}</small>
    {review&&<Feedback key={review.revision} initial={review} lang={lang} retry={retry}/>}
  </section>;
}
