'use client';

import { lazy, Suspense, useMemo, useState, useEffect, type ReactNode, type CSSProperties } from 'react';
import type { Lang, PlanPin } from '../../../../lib/copilot/contracts';
import {readCamera, type CameraOwner} from './volume-position';
import { groupSheetLevels } from './sheet-catalog';
import type { SwitchPlan } from './plan-switcher-model';
import { useVolumeSource } from './useVolumeSource';
import { hasVolumeGeometry, volumeRoomAt } from './volume-source';
import { volumePins } from './volume-text';
import { clampMode, splitPercent, type StudioMode } from './studio-model';
import { WorkspaceIcon } from './WorkspaceChrome';
import ui from './PlanStudio.module.css';

const Viewer = lazy(() => import('./VolumeViewer').then(m => ({ default: m.VolumeViewer })));

const labels = {
  fr: ['Affichage du plan','Plan','3D','Côte à côte','Répartition du plan et de la 3D','Lecture des contours…','Réessayer','Retour au plan','Ajouter un niveau','Cette feuille ne contient pas assez de contours fiables.','Fermez l’outil de modification pour voir la 3D.','Cette réserve n’a pas de position sur cette page.'],
  en: ['Plan view','Plan','3D','Side by side','Plan and 3D divider','Reading outlines…','Retry','Back to plan','Add a level','Not enough reliable outlines on this sheet.','Close the editing tool to view 3D.','This punch item has no pin on this page.'],
  es: ['Vista de plano','Plano','3D','En paralelo','Divisor de plano y 3D','Leyendo contornos…','Reintentar','Volver al plano','Añadir planta','No hay suficientes contornos fiables en esta hoja.','Cierra la herramienta de edición para ver el 3D.','La incidencia no tiene posición en esta página.'],
};

export type StudioSelection = {
  launch?:import('./volume-launch').VolumeLaunch;
  resuming?:boolean;
  timing?:import('./plan-timing').PlanTiming;
  mode:StudioMode;
  change:(mode:StudioMode)=>void;
  selectedId?:string;
  userId:string;
  revision:string;
  version?:string;
  level:string;
  building?:string;
  openOverview?:()=>void;
  choices:(SwitchPlan & {version?:string;caption?:string})[];
  pins:PlanPin[];
  pilot:boolean;
  compact:boolean;
  footer?:ReactNode;
};

function ModeIcon({mode}:{mode:StudioMode}) {
  if (mode === 'plan') return <WorkspaceIcon name="plan" size={18}/>;
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
    {mode === 'volume' ? <path d="M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10"/>
      : <><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M12 4v16"/></>}
  </svg>;
}

function Divider({width, update, label, stacked}:{width:number; update:(n:number)=>void; label:string; stacked:boolean}) {
  return <div role="separator" aria-orientation={stacked?'horizontal':'vertical'} tabIndex={0} aria-label={label}
    aria-valuemin={33} aria-valuemax={67} aria-valuenow={width} className={ui.divider}
    onDoubleClick={()=>update(50)}
    onKeyDown={e=>{
      const n = ({ArrowLeft:width-2,ArrowRight:width+2,ArrowUp:width-2,ArrowDown:width+2,Home:33,End:67,Enter:50} as Record<string,number>)[e.key];
      if (typeof n === 'number') { e.preventDefault(); update(splitPercent(n)); }
    }}
    onPointerDown={e=>{ if (e.button===0) e.currentTarget.setPointerCapture(e.pointerId); }}
    onPointerMove={e=>{
      if(!e.currentTarget.hasPointerCapture(e.pointerId)) return;
      const rect=e.currentTarget.parentElement?.getBoundingClientRect();
      if(rect?.width && rect.height) update(splitPercent(stacked
        ? (e.clientY-rect.top)*100/rect.height : (e.clientX-rect.left)*100/rect.width));
    }}><span aria-hidden="true">⠿</span></div>;
}

// The original PDF stays mounted, retaining the current page, drafts, zoom and access lifetime.
// Geometry is requested only after a deliberate switch; neither view edits the source file.
export function PlanStudio({selection, cameraOwner, mountedPdf, projectId, planId, page, lang, url, locked, fullscreen, onPin, children}:{
  cameraOwner?:CameraOwner;
  mountedPdf?:()=>Promise<Blob|undefined>;
  selection?:StudioSelection; projectId:string; planId:string; page:number; lang:Lang; url:string;
  locked:boolean; fullscreen:boolean; onPin:(id:string)=>void; children:(overlay:ReactNode)=>ReactNode;
}) {
  const [divider,setDivider]=useState<{key:string;value:number}>();
  const owner=cameraOwner?.owner,sheet=cameraOwner?.sheet;
  const key=JSON.stringify([planId,page,owner,sheet]);
  const savedRatio=useMemo(()=>owner && sheet && !selection?.pilot ?
    readCamera({owner,sheet})?.split : undefined,[owner,sheet,selection?.pilot]);
  const ratio=divider?.key===key?divider.value:savedRatio??50;
  const setRatio=(value:number)=>setDivider({key,value});
  const [stacked,setStacked]=useState(false);
  const [markers,setMarkers]=useState<boolean>();
  useEffect(()=>{
    const screen=window.matchMedia('(orientation: portrait) and (min-height: 740px)');
    const update=()=>setStacked(screen.matches);
    update();
    screen.addEventListener('change',update);
    return ()=>screen.removeEventListener('change',update);
  },[]);
  const [compare,setCompare]=useState('');
  const t=labels[lang];
  const available=!!(selection && url && !fullscreen);
  const mode=clampMode(selection?.mode ?? 'plan',locked,available,!!selection?.compact);
  const spatial=mode!=='plan';
  const split=mode==='split';
  const companion = selection && !selection.pilot && page===1 ? selection.choices.find(s=>s.id===compare) : undefined;
  const pins=useMemo(()=>page===1 ? selection?.pins ?? [] : [],[page,selection?.pins]);
  const showPins=!spatial || (markers ?? pins.length<=12);
  const pinText=volumePins(lang);
  const {levels,error,warning,loading,progress,retry,provisional}=useVolumeSource({
    enabled:spatial, mountedPdf, userId:selection?.userId ?? '',projectId,planId,lang,page,
    label:selection?.level || String(page), revision:selection?.revision ?? '', version:selection?.version,
    currentUrl:url, pilotUrl:selection?.pilot ? url : undefined, pins, building:selection?.building,
    other:companion && selection?.building ? {planId:companion.id,label:companion.level,
      revision:companion.source,version:companion.version,building:selection.building,projectId:companion.project,page:1} : undefined,
  },selection?.launch);
  const primary=levels.find(level=>level.id===planId);
  const selected=selection?.selectedId ? primary?.pins.find(p=>p.id===selection.selectedId) : undefined;
  const room=split && primary && selected ? volumeRoomAt(primary.rooms,selected) : undefined;
  const polygon=room?.polygon;
  const [floor,setFloor]=useState(planId);
  const activeId=split || !levels.some(l=>l.id===floor) ? planId : floor;
  useEffect(()=>{setFloor(planId);},[planId,page,selection?.selectedId,mode]);
  useEffect(()=>{setCompare('');setMarkers(undefined);},[page,planId,projectId,selection?.revision,selection?.userId]);
  // A temporarily narrow viewport may show the volume alone. Preserve
  // the chosen comparison across resize, but always leave 3D for editing.
  useEffect(()=>{if(selection && mode==='plan' && mode!==selection.mode)selection.change(mode);},[selection,mode]);
  const overlay=polygon?.length ? <svg className={ui.selection} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
    <polygon vectorEffect="non-scaling-stroke" points={polygon.map(p=>p.x+','+p.y).join(' ')}/>
  </svg> : null;
  // Overlap public code loading with the authorized read. Never prefetch
  // drawing bytes, sessions, grants or adjacent sheets on speculation.
  useEffect(()=>{
    if(!spatial)return;
    void Promise.all([
      import('./VolumeViewer'),import('./volume-tools'),
    ]).catch(()=>undefined);
  },[spatial]);
  const pending=<div className={ui.state} role="status">{progress??t[5]}</div>;
  return <div className={ui.studio} data-mode={mode} data-enabled={available} data-plan-studio="" data-stacked={stacked} data-show-pins={showPins}>
    {available && <div className={ui.bar} data-bt-i18n-skip="true" lang={lang}>
      <div className={ui.tabs} role="group" aria-label={t[0]}>
        {(['plan','volume','split'] as const).map((value,index)=>
          (value!=='split'||!selection.compact) && <button key={value} type="button" disabled={locked && index>0}
            aria-pressed={mode===value} title={locked && index>0 ? t[10] : t[index+1]}
            onClick={()=>selection.change(value)}><ModeIcon mode={value}/>{t[index+1]}</button>)}
      </div>
      {page===1 && selection.openOverview && !locked && <button className={ui.markers} type="button" onClick={selection.openOverview}
        title={lang==='en'?'Open the general drawing and its own pins':lang==='es'?'Abrir el plano general con sus incidencias':'Ouvrir le plan d’ensemble avec ses propres réserves'}>
        {lang==='en'?'General plan + 3D':lang==='es'?'Plano general + 3D':'Plan d’ensemble + 3D'}
      </button>}
      {spatial && page===1 && selection.choices.length>0 && <select aria-label={t[8]} value={companion?.id ?? ''}
        onChange={event=>{setFloor(planId);setCompare(event.currentTarget.value);}}>
        <option value="">{t[8]}</option>
        {groupSheetLevels(selection.choices).map(group=><optgroup key={group.key} label={group.label}>
          {group.general.map(sheet=><option key={sheet.id} value={sheet.id}>{group.label} · {sheet.caption ? sheet.caption+' · ' : ''}{sheet.name}</option>)}
        </optgroup>)}
      </select>}
      {spatial && pins.length>0 && <button className={ui.markers} type="button" aria-pressed={showPins}
        title={showPins?pinText.hide:pinText.show}
        onClick={()=>setMarkers(!showPins)}>
        <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.7" aria-hidden="true">
          <path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3.3"/>
          {!showPins && <path d="M3 3L21 21" strokeWidth="2.3" />}
        </svg>{pinText.button(pins.length)}</button>}
    </div>}
    <div className={ui.views} style={{'--plan-share':ratio+'%'} as CSSProperties}>
      <div className={ui.paper} inert={mode==='volume'}>{children(overlay)}</div>
      {split && <Divider width={ratio} update={setRatio} label={t[4]} stacked={stacked}/>}
      {spatial && <section className={ui.volume} aria-label={t[2]} data-bt-i18n-skip="true" lang={lang}>
        {warning && <div className={ui.note} role="status">{warning}</div>}
        {selection?.selectedId && primary && !selected && !provisional && <div className={ui.note} role="status">{t[11]}</div>}
        {loading ? pending : error || !primary || !hasVolumeGeometry(primary) ? <div role="status" className={ui.state}>
          <span>{error || t[9]}</span><div><button type="button" onClick={()=>selection?.change('plan')}>{t[7]}</button>
          <button type="button" onClick={retry}>{t[6]}</button></div></div> :
          <div className={ui.model}><Suspense fallback={pending}>
            <Viewer key={JSON.stringify([planId,page,companion?.id])}
              splitRatio={ratio}
              cameraOwner={!provisional && !companion && !selection?.pilot ? cameraOwner : undefined}
              onRecheck={retry} levels={levels} activeId={activeId} selectedPinId={selected?.id} showPins={showPins}
              onPainted={split && !provisional && page===1 ? selection?.timing?.volume : undefined}
              timing={split && !provisional && page===1 ? selection?.timing : undefined}
              onSelectPin={id=>{if(primary.pins.some(p=>p.id===id)){setFloor(planId);onPin(id);}}}
              onLevel={split ? undefined : setFloor} lang={lang} compact={split || !!selection?.compact}/>
          </Suspense></div>}
      </section>}
    </div>
    {split && page===1 && selection?.footer}
  </div>;
}
