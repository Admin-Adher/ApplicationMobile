'use client';

import {useState} from 'react';
import type {Lang} from '../../../../lib/copilot/contracts';
import {dimensionNames,elevationFromText,type FloorElevation} from './volume-elevation';
import type {ElevationSession} from './volume-elevation-session';
import css from './VolumeViewer.module.css';

export function VolumeElevation({session,lang,label,manual,scaled}:{
  session:ElevationSession;lang:Lang;label:string;manual:boolean;scaled:boolean;
}){
  const t=(fr:string,en:string,es:string)=>lang==='en'?en:lang==='es'?es:fr;
  const names:Record<keyof FloorElevation,string>={
    ceiling:t('Sous plafond','Ceiling','Techo'),
    opening:t('Passage intérieur','Interior opening','Paso interior'),
    wardrobe:t('Armoire','Wardrobe','Armario'),
    nightstand:t('Dessus du chevet','Nightstand top','Mesita de noche'),
    headboard:t('Haut de tête de lit','Headboard top','Parte alta del cabecero'),
    headboardBase:t('Bas de tête de lit','Headboard base','Base del cabecero'),
    tubRim:t('Rebord de baignoire','Bathtub rim','Borde de la bañera'),
    counter:t('Plan de vasque','Vanity top','Encimera de lavabo'),
    basinRim:t('Bord de vasque','Basin rim','Borde del lavabo'),
  };
  const {elevation:profile,state}=session;
  const fmt=(v:number)=>v.toLocaleString(lang,{minimumFractionDigits:2,maximumFractionDigits:3,useGrouping:false});
  const [values,setValues]=useState<Partial<Record<keyof FloorElevation,string>>>({});
  const [editing,setEditing]=useState(false);
  const draft=elevationFromText(values);
  const busy=state==='pending'||state==='saving';
  const refresh=state==='conflict'||state==='unavailable';
  const editable=editing&&session.canEdit;
  function edit(){
    const next:typeof values={};
    if(profile)for(const k of dimensionNames)next[k]=fmt(profile[k]);
    setValues(next);setEditing(true);
  }
  if(!profile&&!session.canEdit&&state==='ready')return null;
  const status=state==='pending'?t('Vérification…','Checking…','Verificando…'):
    state==='saving'?t('Publication…','Publishing…','Publicando…'):
    state==='saved'?t('Cotes publiées pour ce niveau.','Heights published for this level.','Alturas publicadas para esta planta.'):
    state==='conflict'?t('Les cotes ont changé. Recharge les valeurs avant de modifier.','Heights changed. Reload before editing.','Las alturas cambiaron. Vuelve a cargar los valores.'):
    state==='unavailable'?t('Lecture ou publication non confirmée. Recharge les valeurs.','Read or save unconfirmed. Reload the heights.','Lectura o publicación sin confirmar. Vuelve a cargar las alturas.'):'';
  const complete=dimensionNames.every(k=>values[k]?.trim());
  const shown=editable?draft:profile;
  return <details className={css.measure}>
    <summary>{t('Cotes du niveau','Level heights','Alturas de planta')} · {profile?fmt(profile.ceiling)+' m':label}</summary>
    {status&&<p role="status">{status}</p>}
    {refresh&&<button type="button" onClick={()=>{setEditing(false);session.refresh();}}>
      {t('Recharger les cotes','Reload heights','Recargar alturas')}</button>}
    {manual&&<p>{t('Une hauteur temporaire est active dans cette vue.','A temporary height is active here.','Hay una altura temporal en esta vista.')}</p>}
    {!scaled&&<p>{t('L’échelle du plan est nécessaire au rendu.','A drawing scale is required to render these heights.','Se necesita la escala para representar las alturas.')}</p>}
    {(profile||editable)&&<>
      <p>{t('En mètres depuis le sol fini.','Metres above finished floor.','Metros desde el suelo terminado.')}</p>
      {[false,true].map(estimated=><div key={String(estimated)} className={css.heightGroup}>
        <strong>{estimated?t('Estimations 3D','3D estimates','Estimaciones 3D'):
          t('Cotes de référence','Reference heights','Alturas de referencia')}</strong>
        {dimensionNames.slice(estimated?4:0,estimated?undefined:4).map(k=>
          editable?<label key={k}><span>{names[k]}</span>
            <input maxLength={6} inputMode="decimal" autoComplete="off" disabled={busy||refresh}
              value={values[k]??''} onChange={event=>setValues({...values,[k]:event.currentTarget.value})}/>
          </label>:profile?<div key={k}><span>{names[k]}</span><b>{fmt(profile[k])} m</b></div>:null)}
        {!estimated&&shown&&<div><span>{t('Bandeau calculé','Calculated header','Dintel calculado')}</span>
          <b>{fmt(shown.ceiling-shown.opening)} m</b></div>}
      </div>)}
      {editable&&complete&&!draft&&<p role="alert">{t('Vérifie les hauteurs et leur ordre.','Check heights and their order.','Comprueba las alturas y su orden.')}</p>}
    </>}
    {session.canEdit&&!refresh&&(editable?<>
      <small>{t('Applique ces valeurs à toutes les pièces de cette feuille pour les utilisateurs autorisés. Les autres niveaux restent inchangés.',
        'Apply to every room on this sheet for authorized readers. Other levels stay unchanged.',
        'Se aplica a todas las estancias de esta hoja para los usuarios autorizados. No afecta a otras plantas.')}</small>
      <button type="button" className={css.publishHeights} disabled={!draft||busy}
        onClick={()=>{if(draft)session.save(draft);}}>{t('Publier les cotes du niveau','Publish level heights','Publicar alturas de planta')}</button>
      <button type="button" disabled={busy} onClick={()=>setEditing(false)}>{t('Annuler','Cancel','Cancelar')}</button>
    </>:<button type="button" disabled={busy} onClick={edit}>{profile?t('Modifier les cotes','Edit heights','Editar alturas'):
      t('Définir les cotes du niveau','Set level heights','Definir alturas de planta')}</button>)}
  </details>;
}
