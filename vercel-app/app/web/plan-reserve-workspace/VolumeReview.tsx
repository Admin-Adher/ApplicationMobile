'use client';

import {delta,repeated,type Share} from './volume-share';
import { useState } from 'react';
import type { Lang } from '../../../../lib/copilot/contracts';
import type { VolumeIssue } from './volume-audit';
import { categories, exportProfile, importProfile, profileCategories, updateReview,
  type Quality, type Review, type Vote } from './volume-learning';
import {VolumeShapeMemory} from './VolumeShapeMemory';
import css from './VolumeViewer.module.css';

const names={
  fr:{wall:'Murs',door:'Portes',glazing:'Baies',slab:'Dalles',outline:'Contours',stairs:'Escaliers',furniture:'Mobilier',sanitary:'Sanitaires',evidence:'Source à vérifier'},
  en:{wall:'Walls',door:'Doors',glazing:'Glazing',slab:'Slabs',outline:'Outlines',stairs:'Stairs',furniture:'Furniture',sanitary:'Bathroom fixtures',evidence:'Source to check'},
  es:{wall:'Muros',door:'Puertas',glazing:'Ventanas',slab:'Losas',outline:'Contornos',stairs:'Escaleras',furniture:'Muebles',sanitary:'Sanitarios',evidence:'Verificar fuente'},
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
    vote:t('Votre avis sur cette feuille','Your review of this sheet','Tu revisión de la hoja'),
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
    transfer:t('Transférer les contrôles','Transfer checks','Transferir controles'),
    privacy:t('Le code contient uniquement le type de plan et les écarts signalés sur au moins deux feuilles. Les contrôles importés restent locaux.',
      'The code contains only the plan family and issues reported on at least two sheets. Imported checks stay local.',
      'El código solo incluye el tipo de plano y las diferencias señaladas en al menos dos hojas. Los controles importados son locales.'),
    copy:t('Copier le code','Copy code','Copiar código'),
    copied:t('Code copié.','Code copied.','Código copiado.'),
    manual:t('Sélectionnez le code pour le copier.','Select the code to copy it.','Selecciona el código para copiarlo.'),
    none:t('Aucun écart répété à exporter.','No repeated issues to export.','No hay diferencias repetidas para exportar.'),
    paste:t('Code à importer','Code to import','Código para importar'),
    invalid:t('Code invalide ou type de plan différent.','Invalid code or different plan family.','Código no válido o tipo de plano distinto.'),
    add:t('Ajouter ces contrôles','Add these checks','Añadir estos controles'),
    imported:t('Contrôles importés','Imported checks','Controles importados'),
    forget:t('Retirer les imports','Remove imports','Quitar importaciones'),
    help:t('Avis conservés sur ce navigateur pour ce chantier. Deux feuilles similaires avec le même écart renforcent les prochains contrôles.',
      'Reviews stay in this browser for this project. The same issue on two similar sheets triggers additional checks.',
      'Las revisiones se guardan en este navegador para esta obra. La misma diferencia en dos hojas similares refuerza los controles.'),
    limits:t('Les contrôles ne couvrent pas toutes les portes, les hauteurs ni les sanitaires.','Checks do not cover every doorway, heights or bathroom fixtures.','Los controles no cubren todas las puertas, las alturas ni los sanitarios.'),
  };
}

function Feedback({initial,lang,retry,share}:{share?:Share;initial:Review;lang:Lang;retry?:()=>void}){
  const t=assessment(lang);
  const [last,setLast]=useState(initial);
  const [state,setState]=useState<'ready'|'saved'|'error'>('ready');
  const [confirm,setConfirm]=useState(false);
  const [kind,setKind]=useState<typeof categories[number]>(initial.vote&&initial.vote!=='ok'?initial.vote:'wall');
  const [code,setCode]=useState('');
  const [copy,setCopy]=useState<{code:string;message:'none'|'manual'|'copied'}>();
  const incoming=profileCategories(last,code);
  function save(next?:Review){
    setCopy(undefined);
    setCode('');
    setConfirm(false);
    if(next)setLast(next);
    setState(next?'saved':'error');
  }
  function choose(action:Vote|'undo'|'reset'|'forgetImport'){
    const before=repeated(last);
    const next=updateReview(last,action);
    save(next);
    if(next&&share&&action!=='forgetImport'){
      const change=delta(before,repeated(next),action==='reset');
      if(change.add||change.remove)share.send(change.add,change.remove);
    }
  }
  async function copyProfile(){
    const value=exportProfile(last);
    if(!value){setCopy({code:'',message:'none'});return;}
    setCopy({code:value,message:'manual'});
    try{
      await navigator.clipboard.writeText(value);
      setCopy(previous=>previous?.code===value?{code:value,message:'copied'}:previous);
    }catch{ /* The selectable field also works without clipboard permission. */ }
  }
  const tr=(fr:string,en:string,es:string)=>lang==='fr'?fr:lang==='es'?es:en;
  return <details className={css.feedback}>
    <summary>{t.feedback}</summary>
    <p>{t.help}</p>
    {share&&<>
      <p>{tr('Les contrôles récurrents sont partagés automatiquement entre vos appareils sur ce chantier. Les plans et avis individuels restent sur cet appareil.',
        'Repeated checks sync across your devices for this site. Drawings and individual votes stay local.',
        'Los controles repetidos se comparten entre tus dispositivos para esta obra. Los planos y votos individuales se quedan en este dispositivo.')}</p>
      <div role="status">{share.state==='ready'?tr('Contrôles synchronisés','Checks synced','Controles sincronizados'):
        share.state==='pending'?tr('Synchronisation des contrôles…','Syncing checks…','Sincronizando controles…'):
        tr('Mode local · Synchronisation indisponible','Local mode · Sync unavailable','Modo local · Sin sincronización')}
        {share.shared.length>0&&' · '+share.shared.map(k=>names[lang][k]).join(', ')}</div>
      {share.state==='local'&&<button type="button" onClick={()=>share.send(0,0)}>{tr('Réessayer','Retry','Reintentar')}</button>}
    </>}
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
    <details>
      <summary>{t.transfer}</summary>
      <p>{t.privacy}</p>
      <div className={css.actions}>
        <button type="button" onClick={copyProfile}>{t.copy}</button>
        {copy?.code&&<input aria-label={t.copy} readOnly size={14} value={copy.code} onFocus={e=>e.currentTarget.select()}/>}
      </div>
      <div role="status">{copy&&t[copy.message]}</div>
      <div className={css.actions}>
        <input aria-label={t.paste} placeholder={t.paste} value={code} autoComplete="off" spellCheck={false}
          onChange={e=>{setCode(e.currentTarget.value.slice(0,15));setState('ready');}}/>
      </div>
      {code&&<div role="status">{incoming?incoming.map(k=>names[lang][k]).join(', '):t.invalid}</div>}
      {incoming&&<button type="button" onClick={()=>save(importProfile(last,code))}>{t.add}</button>}
      {!!last.imported.length&&<>
        <p>{t.imported} · {last.imported.map(k=>names[lang][k]).join(', ')}</p>
        <button type="button" className={css.forget} onClick={()=>choose('forgetImport')}>{t.forget}</button>
      </>}
    </details>
    <div role="status">{state==='error'?t.unavailable:state==='saved'?t.saved:null}</div>
    {state==='saved'&&retry&&<button className={css.recheck} type="button" onClick={retry}>{t.recheck}</button>}
    {(last.history||!!share?.shared.length)&&(confirm?<div className={css.actions}>
      {share&&<small>{tr('Efface aussi les contrôles partagés pour cette famille sur vos appareils.','Also clears shared checks for this family across your devices.','También borra los controles compartidos de esta familia en tus dispositivos.')}</small>}
      <button type="button" onClick={()=>choose('reset')}>{t.confirm}</button>
      <button type="button" onClick={()=>setConfirm(false)}>{t.cancel}</button>
    </div>:<button className={css.forget} type="button" onClick={()=>setConfirm(true)}>{t.reset}</button>)}
  </details>;
}

export function VolumeReview({quality,lang,showing,toggle,retry,label}:{
  quality:Quality;lang:Lang;showing:boolean;toggle?:()=>void;retry?:()=>void;label:string;
}){
  const {report,review}=quality,t=assessment(lang);
  const c=report.coverage;
  const controls=review?[...review.watch,...review.automatic]:[];
  return <section className={css.review} aria-label={t.title}>
    <strong>{t.title} · {label}</strong>
    <div className={css.metrics}>{[report.checked,report.repaired,report.remaining].map((n,i)=>
      <span key={i}><b>{n}</b>{t.metrics[i]}</span>)}</div>
    {report.issues.map(i=><div key={i.kind+i.status} data-status={i.status}>
      {names[lang][i.kind]} · {t.metrics[i.status==='review'?2:1]} ({i.count})
    </div>)}
    {!!c?.stairCuts&&<small>{lang==='fr'
      ?'Coupes d’escalier repérées sur le plan ('+c.stairCuts+'). Seules les marches entières visibles sont tracées.'
      :lang==='es'?'Cortes de escalera identificados en el plano ('+c.stairCuts+'). Solo se dibujan los peldaños completos visibles.'
      :'Stair breaks detected on the plan ('+c.stairCuts+'). Only fully visible steps are drawn.'}</small>}
    {toggle&&!!report.sites?.length&&<button type="button" aria-pressed={showing} onClick={toggle}>
      {showing?t.hide:t.locate} ({report.sites.length})
    </button>}
    {controls.length>0&&<div>{t.learned} · {controls.map(k=>names[lang][k]).join(', ')}</div>}
    {quality.shapes&&<VolumeShapeMemory key={'shapes-'+review?.revision} memory={quality.shapes} lang={lang}/>}
    {c&&<details className={css.feedback}>
      <summary>{lang==='fr'?'Lecture des passages':lang==='es'?'Lectura de pasos':'Doorway analysis'}</summary>
      <p>{c.width} × {c.height} px · {c.walls} {lang==='fr'?'segments de mur':lang==='es'?'segmentos de muro':'wall segments'} · {c.rooms} {lang==='fr'?'zones':lang==='es'?'zonas':'zones'}</p>
      <p>{c.symbols} {lang==='fr'?'arcs candidats':lang==='es'?'arcos candidatos':'candidate swings'} · {c.interior} {lang==='fr'?'passages intérieurs retenus':lang==='es'?'pasos interiores admitidos':'accepted interior spans'}</p>
      <p>{c.ink} {lang==='fr'?'pixels de tracé':lang==='es'?'píxeles de trazado':'ink pixels'}</p>
      {(c.edge+c.obstruction+c.overlap)>0&&<p>
        {lang==='fr'?'Limite de dalle':lang==='es'?'Borde de losa':'Slab boundary'} {c.edge} ·
        {lang==='fr'?' Escalier ou terrasse':lang==='es'?' Escalera o terraza':' Stairs or deck'} {c.obstruction} ·
        {lang==='fr'?' Autre ouverture ou obstacle':lang==='es'?' Otro vano u obstáculo':' Other opening or obstacle'} {c.overlap}
      </p>}
      {c.secondPass&&<p>{lang==='fr'?'Seconde lecture sur les deux faces des cloisons.':lang==='es'?'Segunda lectura en ambas caras de los tabiques.':'Both partition faces were checked again.'}</p>}
      {!c.interior&&<p>{lang==='fr'?'Aucun passage intérieur confirmé. Vérifiez le tracé PDF.':lang==='es'?'No se ha confirmado ningún paso interior. Comprueba el trazado PDF.':'No confirmed interior passages. Check the PDF.'}</p>}
    </details>}
    <small>{t.limits}</small>
    {review&&<Feedback share={quality.share} key={'feedback-'+review.revision} initial={review} lang={lang} retry={retry}/>}
  </section>;
}
