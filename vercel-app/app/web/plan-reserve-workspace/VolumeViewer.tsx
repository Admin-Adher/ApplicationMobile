'use client';

import { useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {defaultCeiling,heightChoice,type HeightChoice,type HeightError} from './volume-heights';
import { pinLabels } from '../../../../lib/copilot/planPinView';
import type { Lang } from '../../../../lib/copilot/contracts';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { fitCamera, modelSpan, readCamera, rememberCamera, type CameraOwner } from './volume-position';
import { cameraLimits, zoomAt, zoomMax, zoomMin } from './volume-navigation';
import { useVolumeNavigation } from './use-volume-navigation';
import { initialCamera, orbitCamera, prepareVolumes, projectVolumes, type Camera, type Inspection, type ProjectedFloor, type VolumeLevel } from './volume-geometry';
import { WorkspaceIcon } from './WorkspaceChrome';
import { paintModel } from './volume-light';
import {stairArrow,stairCamera} from './volume-stair-view';
import { afterVisiblePaint } from './plan-timing';
import {VolumeElevation} from './VolumeElevation';
import { VolumeReview, siteLabel } from './VolumeReview';
import css from './VolumeViewer.module.css';

export type { VolumeLevel } from './volume-geometry';

type Props = {
  cameraOwner?: CameraOwner;
  levels: VolumeLevel[];
  activeId: string;
  selectedPinId?: string;
  onSelectPin: (id:string)=>void;
  onLevel?: (id:string)=>void;
  lang: Lang;
  compact?: boolean;
  showPins?: boolean;
  onRecheck?:()=>void;
  onPainted?:()=>void;
  timing?:import('./plan-timing').PlanTiming;
};

function OpenTimes({timing,lang}:{timing:NonNullable<Props['timing']>;lang:Lang}){
  const sample=useSyncExternalStore(timing.subscribe,timing.snapshot,timing.snapshot);
  if(sample.total===undefined)return null;
  const pdf=sample.r2===undefined?'PDF':lang==='fr'?'PDF sans cache':lang==='es'?'PDF sin caché':'Uncached PDF';
  return <small>{pdf} {sample.pdf} ms · 3D {sample.volume} ms</small>;
}

const copy = {
  fr: {
    title:'Vue 3D de repérage', empty:'Aucun contour de pièce exploitable sur cette feuille.',
    note:'Hauteurs estimées', partial:'Contours partiels', single:'Un niveau', exploded:'Vue éclatée',
    reset:'Recentrer', left:'Tourner à gauche', right:'Tourner à droite', plus:'Agrandir', minus:'Réduire',
    pan:'Déplacer', orbit:'Pivoter', controls:'Navigation 3D', auto:'Automatique', mouse:'Souris', trackpad:'Pavé tactile',
    help:'Glissez pour déplacer. Clic droit ou Alt + glisser pour pivoter. Molette ou pincement pour zoomer sur le pointeur.',
    tips:['Double-cliquez sur un détail pour zoomer. Maj + double-clic pour dézoomer.','En automatique, défilez verticalement pour zoomer ou en diagonale pour déplacer. Choisissez Pavé tactile pour déplacer dans toutes les directions à deux doigts.','Flèches pour pivoter, Maj + flèches pour déplacer, 0 pour recentrer.'],
    room:'Pièce', unknown:'Repère hors des contours', close:'Fermer', estimated:'Maquette indicative. Pour les métrés, utilisez le plan étalonné.',
  },
  en: {
    title:'3D location view', empty:'No usable room outlines on this sheet.',
    note:'Estimated heights', partial:'Partial outlines', single:'One floor', exploded:'Exploded view',
    reset:'Recenter', left:'Rotate left', right:'Rotate right', plus:'Zoom in', minus:'Zoom out',
    pan:'Pan', orbit:'Orbit', controls:'3D navigation', auto:'Automatic', mouse:'Mouse', trackpad:'Trackpad',
    help:'Drag to pan. Right-drag or Alt + drag to orbit. Scroll or pinch to zoom at the pointer.',
    tips:['Double-click a detail to zoom in. Shift + double-click to zoom out.','In automatic mode, scroll vertically to zoom and diagonally to pan. Choose Trackpad for two-finger panning in any direction.','Arrow keys to orbit, Shift + arrows to pan, 0 to reset.'],
    room:'Room', unknown:'Marker outside the outlines', close:'Close', estimated:'Approximate model. Use the calibrated drawing for measurements.',
  },
  es: {
    title:'Vista de ubicación 3D', empty:'No hay contornos de habitaciones utilizables en esta hoja.',
    note:'Alturas estimadas', partial:'Contornos parciales', single:'Un nivel', exploded:'Vista desglosada',
    reset:'Centrar', left:'Girar a la izquierda', right:'Girar a la derecha', plus:'Ampliar', minus:'Reducir',
    pan:'Mover', orbit:'Girar', controls:'Navegación 3D', auto:'Automático', mouse:'Ratón', trackpad:'Panel táctil',
    help:'Arrastra para mover. Arrastra con el botón derecho o Alt para girar. Usa la rueda o pellizca para ampliar sobre el puntero.',
    tips:['Doble clic para acercar. Mayús + doble clic para alejar.','En automático, desplaza en vertical para ampliar y en diagonal para mover. Elige Panel táctil para mover con dos dedos en todas las direcciones.','Flechas para girar, Mayús + flechas para mover, 0 para centrar.'],
    room:'Habitación', unknown:'Marcador fuera de los contornos', close:'Cerrar', estimated:'Modelo indicativo. Utiliza el plano calibrado para las mediciones.',
  },
};

const clamp=(v:number,min:number,max:number)=>Math.max(min,Math.min(max,v));
const pair=(p:Point,dy=0)=>p.x.toFixed(2)+','+(p.y+dy).toFixed(2);
type Pin = ProjectedFloor['markers'][number];

function pinGroups(pins:Pin[],selected?:string) {
  const groups:{at:Point; pins:Pin[]}[]=[];
  const ordered=pins.slice().sort((a,b)=>Number(b.pin.id===selected)-Number(a.pin.id===selected));
  for (const item of ordered) {
    const near=groups.find(g=>Math.abs(g.at.x-item.at.x)<40 && Math.abs(g.at.y-item.at.y)<39);
    if (near) near.pins.push(item);
    else groups.push({at:item.at,pins:[item]});
  }
  return groups;
}

type Paint = 'normal'|'active'|'focus';

// The slab is an independent observed surface, never a set of new walls.
// Draw the vertical section below the surface with a small illustrative
// thickness. The same even-odd contours mask both the slab and its shadow.
function Slab({floor,uid,d}:{floor:ProjectedFloor;uid:string;d:string}) {
  const depth=clamp(floor.rise*.13,2,8);
  const lit:string[]=[], shaded:string[]=[];
  for (const ring of floor.footprints) {
    for(let i=0;i<ring.length;i++) {
      let a=ring[i], b=ring[(i+1)%ring.length];
      if (a.x===b.x) continue;
      if (a.x>b.x) [a,b]=[b,a];
      const side=Math.abs(b.y-a.y)>b.x-a.x ? shaded : lit;
      side.push('M'+pair(a)+'L'+pair(b)+'L'+pair(b,depth)+'L'+pair(a,depth)+'Z');
    }
  }
  return <g data-volume-slab="">
    <path d={d} fillRule="evenodd" transform={'translate(0 '+depth+')'} className={css.shadow} fill="#bcbab5"/>
    <path d={lit.join('')} fill="#d2cfc8" />
    <path d={shaded.join('')} fill="#aaa9a5" />
    <path d={d} fillRule="evenodd" fill={'url(#'+uid+'slab)'} strokeLinejoin="round"
      stroke={floor.active?'#88abe8':'#d5d3cf'} strokeWidth={floor.active?1.4:1}/>
  </g>;
}

function Floor({floor,focus,uid,choose}:{
  floor:ProjectedFloor; focus?:string; uid:string; choose:(room?:string)=>void;
}) {
  const {rooms,walls,rise,active,structural,texture}=floor;
  const clip=useId().replace(/:/g,'')+'-sheet';
  const d=floor.footprints.map(ring=>'M'+ring.map(p=>pair(p)).join('L')+'Z').join('');
  const wallWidth=clamp(rise*.069,1.25,5.5);
  const paint=(ids:string[]):Paint=>!active?'normal':focus && ids.includes(focus)?'focus':'active';
  const floorPoints=rooms.map(room=>room.points.map(p=>pair(p)).join(' '));
  return <g onClick={()=>choose()}>
    {texture && floor.reference && <g aria-hidden="true" pointerEvents="none">
      <defs><clipPath id={clip+'-grid'} clipPathUnits="userSpaceOnUse">
        <polygon points={floor.reference.map(p=>pair(p)).join(' ')} />
      </clipPath></defs>
      <g clipPath={'url(#'+clip+'-grid)'} style={{mixBlendMode:'multiply'}}>
        <image href={texture.source} width={100} height={100} opacity={.42}
          preserveAspectRatio="none" transform={'matrix('+texture.matrix.join(' ')+')'} />
      </g>
    </g>}
    {d && <Slab floor={floor} uid={uid} d={d} />}
    {!structural && <g className={d?css.contact:css.shadow}>
      {rooms.map((room,i)=><polygon key={room.id} points={floorPoints[i]} fill="#dedbd6" />)}
    </g>}
    {rooms.map((room,i)=><polygon key={room.id} points={floorPoints[i]}
      stroke={structural?'none':active?'#c5cbd6':'#c6c3bf'}
      strokeWidth={wallWidth} strokeLinejoin="round"
      fill={structural && paint([room.id])!=='focus'?'#f7f6f3':'url(#'+uid+paint([room.id])+')'}
      onClick={e=>{ e.stopPropagation(); choose(room.id); }}>
      <title>{room.label}</title>
    </polygon>)}
    {texture && d && <g pointerEvents="none" aria-hidden="true">
      <defs><clipPath id={clip} clipPathUnits="userSpaceOnUse">
        <path d={d} clipRule="evenodd" fillRule="evenodd"/>
      </clipPath></defs>
      <g clipPath={'url(#'+clip+')'}>
        <image href={texture.source} width={100} height={100} preserveAspectRatio="none"
          opacity={0.45} transform={'matrix('+texture.matrix.join(' ')+')'} />
      </g>
    </g>}
    {walls.map(({a,b,rooms:ids},i)=>{
      const tone=paint(ids);
      const side=Math.abs(b.x-a.x)>Math.abs(b.y-a.y);
      const fill=tone==='focus'?(side?'#91b6ff':'#6395ff'):tone==='active'?
        (side?'#e5e3dd':'#c7c7c5'):(side?'#e7e5df':'#cac9c7');
      return <g key={i} onClick={e=>{
        if (ids.length===1) { e.stopPropagation(); choose(ids[0]); }
      }}>
        <polygon points={[pair(a),pair(b),pair(b,-rise),pair(a,-rise)].join(' ')}
          stroke={fill} strokeWidth={wallWidth*.66} strokeLinejoin="round"
          fill={'url(#'+uid+tone+(side?'front':'side')+')'} />
        <path d={'M'+pair(a,-rise)+'L'+pair(b,-rise)}
          stroke={tone==='focus'?'#235af3':'#fffdf9'} strokeLinecap="round" strokeWidth={wallWidth} />
      </g>;
    })}
  </g>;
}

function HeightControl({level,choice,change,lang}:{level:VolumeLevel;choice?:HeightChoice;change:(v?:HeightChoice)=>void;lang:Lang}){
  const t=(fr:string,en:string,es:string)=>lang==='fr'?fr:lang==='es'?es:en;
  const fmt=(n:number)=>n.toLocaleString(lang,{minimumFractionDigits:2,maximumFractionDigits:6,useGrouping:false});
  const initial=level.ceilingMeters?fmt(level.ceilingMeters):'';
  const spacing=level.floorToFloorMeters?fmt(level.floorToFloorMeters):'';
  const [height,setHeight]=useState(choice?.ceilingMeters?fmt(choice.ceilingMeters):initial);
  const [pitch,setPitch]=useState(choice?(choice.floorToFloorMeters?fmt(choice.floorToFloorMeters):''):spacing);
  const shown=choice?.ceilingMeters??level.ceilingMeters;
  const calibrated=Number.isFinite(level.metersPerWidth)&&(level.metersPerWidth??0)>0;
  const measured=!!(calibrated||level.printScale||choice?.scale);
  const usedPitch=choice?choice.floorToFloorMeters:level.floorToFloorMeters;
  const warnings=level.heightWarnings??{};
  const warning=(kind:keyof typeof warnings)=>{
    const code=warnings[kind];
    const name=kind==='ceiling'?t('Hauteur libre','Clear height','Altura libre'):
      kind==='pitch'?t('Sol à sol','Floor spacing','Entre pisos'):t('Sol fini','Finished floor','Piso terminado');
    if(code==='partial')return t('Lecture PDF incomplète. Vérifiez les cotes.','Partial PDF reading. Check dimensions.','Lectura parcial del PDF. Comprueba las cotas.');
    if(code==='incompatible')return t('Cotes écartées. Le sol à sol indiqué est inférieur à la hauteur libre.','Dimensions ignored. Floor spacing is less than ceiling height.','Medidas descartadas. La distancia entre pisos es menor que la altura libre.');
    if(code==='local')return name+' · '+t('cote locale uniquement','local dimension only','solo cota local');
    if(code==='conflict')return name+' · '+t('cotes contradictoires écartées','conflicting dimensions ignored','cotas contradictorias descartadas');
    if(code==='ambiguous')return name+' · '+t('indication ambiguë écartée','ambiguous note ignored','indicación ambigua descartada');
  };
  const [scale,setScale]=useState(String(choice?.scale??level.printScale??''));
  const [invalid,setInvalid]=useState<HeightError>();
  return <details className={css.measure}>
    <summary>{t('Hauteur des murs','Wall height','Altura de muros')} · {!measured?t('Relative','Relative','Relativa'):
      shown?fmt(shown)+' m · '+(choice?.ceilingMeters?t('saisie','manual','manual'):level.elevation?t('niveau','level','planta'):t('plan','drawing','plano')):
      t('2,70 m estimés','2.70 m estimated','2,70 m estimados')}</summary>
    {(['ceiling','pitch','datum'] as const).map(kind=>warnings[kind]&&<p key={kind} role="status">{warning(kind)}</p>)}
    <p>{calibrated?t('Plan étalonné','Calibrated plan','Plano calibrado'):
      choice?.scale&&choice.scale!==level.printScale?t('Échelle saisie','Manual scale','Escala manual')+' 1/'+choice.scale:
      level.printScale?t('Échelle imprimée','Printed scale','Escala impresa')+' 1/'+level.printScale:
      t('Échelle à préciser','Enter the scale','Introduce la escala')}</p>
    {level.finishedFloorMeters!==undefined&&<p>{t('Repère du sol fini','Finished floor datum','Nivel de piso terminado')} · {fmt(level.finishedFloorMeters)} m</p>}
    {!shown&&<p>{t('Aucune hauteur libre globale vérifiée. Consultez la coupe du niveau.','No verified clear height for this floor. Check its section.','Sin altura libre general verificada. Consulta el corte de esta planta.')}</p>}
    {shown&&!measured&&<p>{t('Hauteur libre','Clear height','Altura libre')} · {fmt(shown)} m</p>}
    {usedPitch&&<p>{t('Sol à sol','Floor spacing','Entre pisos')} · {fmt(usedPitch)} m · {usedPitch===level.floorToFloorMeters?t('plan','drawing','plano'):t('saisie','manual','manual')}</p>}
    {usedPitch&&usedPitch<(shown??defaultCeiling)&&<p role="status">{t('Sol à sol non appliqué. Précisez la hauteur libre.','Floor spacing not applied. Enter ceiling height.','Distancia entre pisos no aplicada. Indica la altura libre.')}</p>}
    <small>{t('Unités acceptées · m, cm, mm','Accepted units · m, cm, mm','Unidades admitidas · m, cm, mm')}</small>
    {!calibrated&&<label>{t('Échelle 1 /','Scale 1 /','Escala 1 /')}<input maxLength={14} inputMode="decimal" value={scale} onChange={e=>setScale(e.target.value)}/></label>}
    <label>{t('Sous plafond (m)','Ceiling height (m)','Altura libre (m)')}<input maxLength={15} inputMode="decimal" placeholder={fmt(defaultCeiling)} value={height} onChange={e=>setHeight(e.target.value)}/></label>
    <label>{t('Sol à sol (m)','Floor to floor (m)','Entre pisos (m)')}<input maxLength={15} inputMode="decimal" placeholder={t('Facultatif','Optional','Opcional')} value={pitch} onChange={e=>setPitch(e.target.value)}/></label>
    <button type="button" onClick={()=>{
      const edit=heightChoice(level,height,pitch,scale);
      if(typeof edit==='string'){setInvalid(edit);return;}
      change(edit);setInvalid(undefined);
    }}>{t('Appliquer à ce niveau','Apply to this level','Aplicar a esta planta')}</button>
    {choice&&<button type="button" onClick={()=>{setInvalid(undefined);setHeight(initial);setPitch(spacing);setScale(String(level.printScale??''));change();}}>
      {t('Réinitialiser','Reset','Restablecer')}</button>}
    {invalid&&<p role="alert">{invalid==='scale'?t('Précisez l’échelle.','Enter the scale.','Indica la escala.'):
      invalid==='ceiling'?t('Vérifiez la hauteur libre et son unité.','Check ceiling height and units.','Comprueba la altura libre y la unidad.'):
      invalid==='pitch'?t('Vérifiez la hauteur sol à sol et son unité.','Check floor spacing and units.','Comprueba la distancia entre pisos y la unidad.'):
      t('Le sol à sol doit au moins égaler la hauteur libre affichée.','Floor spacing must be at least the displayed ceiling height.','La distancia entre pisos debe alcanzar la altura libre indicada.')}</p>}
    <small>{t('Réglage temporaire. Le sol à sol règle l’écart entre les niveaux superposés. L’épaisseur de dalle reste inconnue.','Temporary view. Floor spacing sets stacked levels apart. Slab thickness is unknown.','Ajuste temporal. La distancia entre pisos separa los niveles superpuestos. Espesor de losa desconocido.')}</small>
  </details>;
}

export function VolumeViewer({cameraOwner,levels,activeId,selectedPinId,onSelectPin,onLevel,lang,compact,showPins=true,onRecheck,onPainted,timing}:Props) {
  const t=copy[lang], labels=pinLabels(lang);
  const uid=useId().replace(/:/g,'');
  const paint=useRef<HTMLCanvasElement>(null);
  const [inspection,setInspection]=useState<Inspection>();
  const [ink,setInk]=useState(false);
  const [showInfo,setShowInfo]=useState(false);
  const [siteLevel,setSiteLevel]=useState<string>();
  const [details,setDetails]=useState(true);
  const [guide,setGuide]=useState(false);
  const [fallback,setFallback]=useState(false);
  const box=useRef<HTMLDivElement>(null);
  const [size,setSize]=useState({w:0,h:0});
  const [exploded,setExploded]=useState(true);
  const [picked,setPicked]=useState<{floor:string;room?:string;pin?:string}>();
  const [popup,setPopup]=useState<string>();
  useLayoutEffect(()=>{
    const el=box.current;
    if (!el) return;
    const measure=()=>setSize({w:el.clientWidth,h:el.clientHeight});
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(el);
    return ()=>observer.disconnect();
  },[]);
  const [heights,setHeights]=useState(new Map<string,HeightChoice>());
  const selectedSheet=levels.find(l=>l.id===activeId);
  const floors=useMemo(()=>prepareVolumes(levels.map(l=>{
    const manual=heights.get(l.id);
    return manual?{...l,ceilingMeters:manual.ceilingMeters??l.ceilingMeters,
      floorToFloorMeters:manual.floorToFloorMeters,printScale:manual.scale??l.printScale}:l;
  }),activeId),[levels,activeId,heights]);
  const canExplode=floors.length>1;
  const all=exploded && canExplode;
  const padX=all ? Math.min(93,size.w*.15):Math.min(42,size.w*.07);
  const padY=Math.min(size.h*.23,compact?62:68);
  const width=Math.max(0,size.w-2*padX),height=Math.max(0,size.h-2*padY);
  const calibrated=levels.every(l=>Number.isFinite(l.metersPerWidth) && l.metersPerWidth!>0);
  const assembled=canExplode && !exploded;
  // A nearly square unit is easier to compare with the PDF from above.
  // Look over long facades so the front glazing does not hide the beds.
  const unit=useMemo(()=>{
    if(floors.length!==1)return false;
    const floor=floors[0];
    const points=floor.footprints.length?floor.footprints.flat():floor.rooms.flatMap(r=>r.points);
    if(!points.length)return false;
    const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
    const x=Math.max(...xs)-Math.min(...xs),y=Math.max(...ys)-Math.min(...ys);
    return Math.max(x,y)<1.55*Math.min(x,y);
  },[floors]);
  const highView=lang==='fr'?'Vue plongeante':lang==='es'?'Vista cenital':'Overhead view';
  const yawOffset=unit?15:canExplode?0:5;
  const tiltOffset=all?-9:assembled?-4:unit?26:31;
  // A small bowl or a doorway along a partition can disappear behind
  // the cut wall in the normal overhead view. Keep a nonzero depth.
  // In inspection mode the highlight is on the PDF plane. Keep the
  // cut surface within a fraction of a pixel without zeroing its depth.
  const inspectionAngle=89.98;
  const ceiling=inspection?.id===activeId?inspectionAngle:80;
  function orbit(c:Camera,horizontal:number,vertical:number):Camera {
    const from={...c,yaw:c.yaw+yawOffset,elevation:clamp(c.elevation+tiltOffset,14,ceiling)};
    const to={...from,yaw:from.yaw+horizontal,elevation:clamp(from.elevation+vertical,14,ceiling)};
    const result=orbitCamera(floors,from,to,width,height,activeId,calibrated,assembled,inspection);
    return {...result,yaw:result.yaw-yawOffset,elevation:result.elevation-tiltOffset};
  }
  const nav=useVolumeNavigation(activeId,!!floors.length&&width>0&&height>0,{
    orbit,limit:(c:Camera):Camera=>limitCamera(c),
    dismiss:()=>{setPopup(undefined);setShowInfo(false);setGuide(false);},
  },cameraOwner?.owner);
  const {camera,move,moving}=nav;
  const yaw=camera.yaw+yawOffset, elevation=clamp(camera.elevation+tiltOffset,14,ceiling);
  const overhead=yaw===0 && elevation>=80;
  const scene=useMemo(()=>projectVolumes(floors,{...camera,yaw,elevation},
    width,height,activeId,calibrated,assembled,inspection),
    [floors,camera,yaw,elevation,width,height,activeId,calibrated,assembled,inspection]);
  const limitCamera=cameraLimits(scene,camera,width,height);
  const current=scene.find(f=>f.active);
  const owner=cameraOwner?.owner, sheet=cameraOwner?.sheet;
  const writer=useRef<ReturnType<typeof rememberCamera>|undefined>(undefined);
  const resumed=useRef(false);
  const firstView=useRef(initialCamera);
  useLayoutEffect(()=>{
    if(!owner || !sheet)return;
    const tracker=rememberCamera({owner,sheet});
    writer.current=tracker;
    return ()=>{tracker.close();writer.current=undefined;};
  },[owner,sheet]);
  useLayoutEffect(()=>{
    if(!current || !owner || !sheet || inspection || floors.length!==1)return;
    if(!resumed.current){
      resumed.current=true;
      const saved=camera===initialCamera && readCamera({owner,sheet});
      if(saved){
        const [projected]=projectVolumes(floors,{...saved,yaw:saved.yaw+yawOffset,
          elevation:clamp(saved.elevation+tiltOffset,14,ceiling)},width,height,activeId,calibrated);
        if(projected){
          const fit=fitCamera(saved,modelSpan(projected));
          const bounded=cameraLimits([projected],saved,width,height)(fit);
          firstView.current=bounded;
          move(bounded);
          return;
        }
      }
    }
    if(camera!==firstView.current){
      firstView.current=camera;
      writer.current?.record(camera,modelSpan(current));
    }
  },[owner,sheet,camera,current,inspection,floors,width,height,activeId,calibrated,yawOffset,tiltOffset,ceiling,move]);
  const inspect=inspection?.id===activeId&&current?.[inspection.kind][inspection.index]?inspection:undefined;
  const inspectable=(['doors','passages','halls','sideAccess','suiteAccess','slidingAccess','baths','basins','toilets','bidets','sofas','armchairs','serviceSinks','stairs','wardrobes',
    'nightstands','consoles','bayCabinets','benches','beds','sideTables','lowTables','tables','chairs','loungers','coffeeTables'] as const);
  const featureNames=lang==='fr'?
    {doors:'Porte rétablie',passages:'Passage existant',halls:'Accès de vestibule',sideAccess:'Accès probable à la salle de bains',suiteAccess:'Seuil extérieur probable',slidingAccess:'Passage intérieur probable',baths:'Baignoire',basins:'Vasque',toilets:'WC',bidets:'Bidet',sofas:'Canapé',armchairs:'Fauteuil',serviceSinks:'Évier',stairs:'Escalier',wardrobes:'Armoire',
      nightstands:'Chevet',consoles:'Meuble long',bayCabinets:'Rangement près de la baie',benches:'Meuble en pied de lit',beds:'Lit',sideTables:'Guéridon',lowTables:'Table basse',tables:'Table ronde',chairs:'Chaise',loungers:'Banquette de terrasse',coffeeTables:'Table de terrasse'}:lang==='es'?
    {doors:'Puerta recuperada',passages:'Paso existente',halls:'Acceso de vestíbulo',sideAccess:'Acceso probable al baño',suiteAccess:'Umbral exterior probable',slidingAccess:'Paso interior probable',baths:'Bañera',basins:'Lavabo',toilets:'Inodoro',bidets:'Bidé',sofas:'Sofá',armchairs:'Sillón',serviceSinks:'Fregadero',stairs:'Escalera',wardrobes:'Armario',
      nightstands:'Mesita de noche',consoles:'Mueble alargado',bayCabinets:'Mueble junto al ventanal',benches:'Mueble al pie de cama',beds:'Cama',sideTables:'Mesa auxiliar',lowTables:'Mesa de centro',tables:'Mesa redonda',chairs:'Silla',loungers:'Asiento de terraza',coffeeTables:'Mesa de terraza'}:
    {doors:'Restored door',passages:'Existing passage',halls:'Vestibule opening',sideAccess:'Probable bathroom access',suiteAccess:'Probable entry threshold',slidingAccess:'Probable interior passage',baths:'Bathtub',basins:'Basin',toilets:'Toilet',bidets:'Bidet',sofas:'Sofa',armchairs:'Armchair',serviceSinks:'Sink',stairs:'Staircase',wardrobes:'Wardrobe',
      nightstands:'Bedside unit',consoles:'Long cabinet',bayCabinets:'Window-side cabinet',benches:'Footboard unit',beds:'Bed',sideTables:'Side table',lowTables:'Coffee table',tables:'Round table',chairs:'Chair',loungers:'Terrace seat',coffeeTables:'Patio table'};
  const target=inspect&&current?.[inspect.kind][inspect.index];
  const stairIndex=inspect?.kind==='stairs' && current?.stairRuns[inspect.index]?.ascent ? inspect.index:undefined;
  const targetPath=target&&stairIndex===undefined&&(Array.isArray(target)?'M'+target.map(p=>pair(p)).join('L')+'Z':
    'M'+pair(target.a)+'L'+pair(target.b));
  const closeInspection=()=>{setInspection(undefined);move(initialCamera);};
  function examine(kind:Inspection['kind'],index=0){
    setInspection({id:activeId,kind,index});
    setDetails(true);setShowInfo(false);setSiteLevel(undefined);setInk(false);
    setPopup(undefined);setExploded(true);
    if(kind==='stairs'){
      const view=stairCamera(floors,{id:activeId,kind,index},width,height,calibrated,yawOffset,canExplode?-9:tiltOffset);
      if(view){move(view);return;}
    }
    move({yaw:-yawOffset,elevation:inspectionAngle-(canExplode?-9:tiltOffset),zoom:unit?3:kind==='stairs'?4:kind==='consoles'||kind==='beds'?3.6:kind==='wardrobes'||kind==='bayCabinets'?4.4:8,dx:0,dy:0});
  }
  const quality=levels.find(l=>l.id===activeId)?.quality;
  const showing=siteLevel===activeId&&!!quality?.report.sites?.length&&!!current?.texture;
  const locate=()=>{
    setInspection(undefined);
    setSiteLevel(showing?undefined:activeId);
    setShowInfo(false);
    if(!showing){
      if(canExplode)setExploded(true);
      move({...initialCamera,yaw:-yawOffset,elevation:80-(canExplode?-9:tiltOffset)});
    }
  };
  const selected=current?.markers.find(m=>m.pin.id===selectedPinId);
  const focus=picked?.floor===activeId && picked.pin===selectedPinId ? picked.room : selected?.room;
  const optional=scene.some(f=>f.cover || f.wardrobes.length || f.nightstands.length || f.consoles.length || f.bayCabinets.length || f.benches.length || f.suiteAccess.length || f.slidingAccess.length || f.baths.length || f.toilets.length || f.bidets.length || f.basins.length || f.serviceSinks.length || f.passages.length || f.doors.length || f.openings.length || f.sofas.length || f.beds.length || f.loungers.length || f.tables.length || f.stairs.length || f.posts.length || f.rails.length || f.sliders.length || f.thresholds.length);
  const rendered=useMemo(()=>details ? scene : scene.map(f=>({...f,passages:[],baths:[],toilets:[],bidets:[],basins:[],panelTracks:[],swingPairs:[],insetCounters:[],bathSurrounds:[],caseworkLinings:[],headboardBackings:[],bathTaps:[],serviceSinks:[],serviceCabinets:[],wardrobes:[],nightstands:[],consoles:[],bayCabinets:[],benches:[],serviceCounters:[],beds:[],sofas:[],armchairs:[],lowTables:[],sideTables:[],rugs:[],decks:[],chairs:[],coffeeTables:[],loungers:[],tables:[],doors:[],openings:[],stairs:[],cover:undefined,posts:[],rails:[],sliders:[],thresholds:[]})),[details,scene]);
  const canTrace=scene.some(f=>f.texture);
  const drawing=ink && canTrace;
  const previousCamera=useRef(camera);
  useLayoutEffect(()=>{
    const canvas=paint.current;
    if(!canvas||drawing||!current||fallback)return;
    const changing=previousCamera.current!==camera;
    previousCamera.current=camera;
    let cancelPaint:(()=>void)|undefined;
    function draw(target:HTMLCanvasElement,quick:boolean) {
      try {
        if(!paintModel(target,rendered,size.w,size.h,padX,padY,focus,assembled,quick,stairIndex))setFallback(true);
        else if(!quick && onPainted && size.w>0 && size.h>0)cancelPaint=afterVisiblePaint(target,onPainted);
      } catch { setFallback(true); }
    }
    draw(canvas,moving||changing);
    const id=!moving&&changing ? window.setTimeout(()=>draw(canvas,false),145) : undefined;
    return ()=>{window.clearTimeout(id);cancelPaint?.();};
  },[drawing,current,fallback,rendered,size.w,size.h,padX,padY,focus,assembled,moving,camera,onPainted,stairIndex]);
  const groups=pinGroups(showPins ? current?.markers??[] : selected?[selected]:[],selectedPinId);
  const opened=groups.find(g=>g.pins[0].pin.id===popup);
  const partial=floors.length<levels.length || floors.some(f=>f.partial);
  const floorName=current?.rooms.find(r=>r.id===focus)?.label;
  const turn=(yaw:number,elevation=0)=>move(c=>orbit(c,yaw,elevation));
  const zoom=(factor:number)=>move(c=>limitCamera(zoomAt(c,factor)));
  function pick(id:string) {
    setPicked(undefined);
    setPopup(undefined);
    onSelectPin(id);
  }
  function choose(floor:ProjectedFloor,room?:string) {
    nav.choose(()=>{
      setPopup(undefined);
      if (!floor.active) return onLevel?.(floor.id);
      if (!room) return;
      const matches=showPins ? floor.markers.filter(m=>m.room===room) : [];
      if (matches.length===1) return pick(matches[0].pin.id);
      setPicked({floor:activeId,room,pin:selectedPinId});
    });
  }
  return <div ref={box} className={css.stage} data-compact={!!compact} data-volume-viewer=""
    role="region" aria-label={t.title}>
    {!floors.length?<div className={css.empty} role="status">{t.empty}</div>:
      current && <>
        {!drawing && !fallback && <canvas className={css.light} ref={paint} aria-hidden="true"/>}
        <svg ref={nav.surface} {...nav.handlers} data-orbit={nav.rotating} className={css.model} width={size.w} height={size.h} tabIndex={0} aria-label={t.help}
          onKeyDown={event=>{
            if(event.ctrlKey||event.metaKey||event.altKey)return;
            if(event.shiftKey && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)){
              const dx=event.key==='ArrowLeft'?-48:event.key==='ArrowRight'?48:0;
              const dy=event.key==='ArrowUp'?-48:event.key==='ArrowDown'?48:0;
              move(c=>limitCamera({...c,dx:c.dx+dx,dy:c.dy+dy}));
            }else switch (event.key) {
              case 'ArrowLeft': turn(-12); break;
              case 'ArrowRight': turn(12); break;
              case 'ArrowUp': turn(0,6); break;
              case 'ArrowDown': turn(0,-6); break;
              case '+': case '=': zoom(1.2); break;
              case '-': zoom(1/1.2); break;
              case '0': closeInspection(); break;
              case 'Escape': setGuide(false); if(inspect)closeInspection(); setSiteLevel(undefined); setPopup(undefined); setPicked(undefined); setShowInfo(false); break;
              default:return;
            }
            event.preventDefault();
            event.stopPropagation();
          }}>
          <defs>
            {([['normal','#dfdcd7','#faf9f5'],['active','#d5dce7','#f5f8fc'],['focus','#548afa','#bad2ff'],
                ['slab','#faf9f6','#eae8e2'],
                ['normalfront','#fffdf9','#cbc6bf'],['normalside','#ebe9e6','#b1aeaa'],
                ['activefront','#fffefa','#cecac3'],['activeside','#eeece8','#aeb3be'],
                ['focusfront','#c5dcff','#588aff'],['focusside','#96bdff','#4166eb']] as const).map(([id,a,b])=>
              <linearGradient key={id} id={uid+id} x1="0" y1="0" x2="0.35" y2="1">
                <stop stopColor={a} offset="0"/><stop stopColor={b} offset="1"/>
              </linearGradient>)}
          </defs>
          <g transform={'translate('+padX+','+padY+')'}>
            {all && scene.map(f=>{
              const v=(f.edge.bottom+f.edge.top-f.rise)*.5;
              const x=f.edge.left-5;
              return <g key={f.id} stroke={f.active?'#1753d3':'#768192'} pointerEvents="none">
                <path d={'M'+(49-padX)+','+v+'H'+x} strokeDasharray="3 4" />
                <circle cx={x} cy={v} r={2.2} />
              </g>;
            })}
            {scene.map(floor=><g key={floor.id} opacity={assembled && !floor.active && activeId===scene[0].id ? .84 : 1}>
              {drawing || fallback ? <Floor floor={floor} focus={focus} uid={uid} choose={room=>choose(floor,room)} /> :
                <g fill="transparent" onClick={()=>choose(floor)}>
                  <path fillRule="evenodd" d={floor.footprints.map(r=>'M'+r.map(p=>pair(p)).join('L')+'Z').join('')}/>
                  {floor.rooms.map(room=><polygon key={room.id} points={room.points.map(p=>pair(p)).join(' ')}
                    onClick={e=>{ e.stopPropagation(); choose(floor,room.id); }}><title>{room.label}</title></polygon>)}
                </g>}
            </g>)}
            {details&&!drawing&&!fallback&&!showing&&current.stairs.map((_,i)=>{
              if(inspect && stairIndex!==i)return null;
              const focus=stairIndex===i;
              const arrow=stairArrow(current,i,focus);
              if(!arrow||(!focus&&arrow.span<14))return null;
              const {x,y,angle,down,estimated,steps}=arrow;
              const color=down?'#98420d':'#00645e';
              const label=(down?(lang==='fr'?'Descente':lang==='es'?'Baja':'Down'):
                (lang==='fr'?'Montée':lang==='es'?'Sube':'Up'))+(estimated?' ?':'');
              const count=estimated?(lang==='fr'?'Sens estimé':lang==='es'?'Sentido estimado':'Estimated direction'):
                steps+(lang==='fr'?' marches':lang==='es'?' escalones':' steps');
              const title=featureNames.stairs+' '+(i+1)+' · '+label+' · '+count;
              const half=clamp(arrow.span*.23,7,focus?38:29);
              const path='M'+(-half)+' 0H'+half+'M'+(half-6)+' -5L'+half+' 0L'+(half-6)+' 5';
              const badge=focus?label+' · '+count:label;
              const badgeWidth=badge.length*6.45+17;
              const offset=focus?-(Math.min(height*.32,arrow.span*.5)+14):Math.abs(Math.sin(angle*Math.PI/180))*half+16;
              return <g key={'flight'+i} transform={'translate('+x+','+y+')'} style={{cursor:focus?'default':'zoom-in'}}
                onClick={event=>{event.stopPropagation();if(!focus)nav.choose(()=>examine('stairs',i));}}>
                <title>{title}</title>
                <g transform={'rotate('+angle+')'} strokeLinecap="round" strokeLinejoin="round" fill="none">
                  <path d={path} stroke="transparent" strokeWidth={21}/>
                  <path d={path} stroke="white" strokeWidth={6} opacity={.96}/>
                  <path d={path} stroke={color} strokeWidth={2.8} strokeDasharray={estimated?'5 3':undefined}/>
                  <circle cx={-half} cy={0} r={3.1} stroke={color} strokeWidth={2} fill="white"/>
                </g>
                {(focus||arrow.span>=48||(current.stairs.length<=2&&arrow.span>=21&&width>=285))&&<g transform={'translate(0,'+offset+')'}>
                  <rect x={-badgeWidth/2} y={-10} width={badgeWidth} height={20} rx={6} fill={color} stroke="white"/>
                  <text y={3.8} textAnchor="middle" fill="white" fontSize={11} fontWeight={650}>{badge}</text>
                </g>}
              </g>;
            })}
            {targetPath&&<g pointerEvents="none" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={targetPath} stroke="#fff" strokeWidth={4} opacity={.8}/>
              <path d={targetPath} stroke="#0059ce" strokeWidth={2} strokeDasharray="5 4"/>
            </g>}
            {showing&&quality?.report.sites?.map((site,i)=>{
              const [a,b,c,d,e,f]=current.texture!.matrix;
              const x=a*site.x+c*site.y+e,y=b*site.x+d*site.y+f;
              const color=site.status==='review'?'#bc4800':'#00796a';
              return <g key={'check'+i} transform={'translate('+x+','+y+')'} pointerEvents="none">
                <title>{siteLabel(lang,site.kind)}</title>
                <circle r={10} stroke="white" fill="none" strokeWidth={5}/>
                <circle r={10} stroke={color} fill={color} fillOpacity={.12} strokeWidth={2.5}/>
                <circle r={2.5} fill={color}/>
              </g>;
            })}
            {groups.map(({at,pins})=>{
              const chosen=pins[0].pin.id===selectedPinId;
              return <g key={pins[0].pin.id} pointerEvents="none">
                <line x1={at.x} y1={at.y} x2={at.x} y2={at.y-current.rise-16} stroke={chosen?'#0645ff':'#405374'} strokeWidth={1.6}/>
                <circle cx={at.x} cy={at.y} r={4} fill={chosen?'#0645ff':'#405374'} stroke="white" strokeWidth={1.5} />
              </g>;
            })}
          </g>
        </svg>
        {canTrace && !fallback && <button type="button" className={css.trace} aria-pressed={drawing}
          onClick={()=>setInk(v=>!v)}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
            <path d="m2 8 10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5"/>
          </svg>{lang==='fr'?'Tracé PDF':lang==='es'?'Trazado PDF':'PDF overlay'}</button>}
        <button type="button" className={css.note} title={t.estimated} aria-expanded={showInfo}
          onClick={()=>{setGuide(false);setShowInfo(v=>!v);}}>
          <WorkspaceIcon name="warning" size={15}/>
          {lang==='fr'?'Modèle estimatif':lang==='es'?'Modelo estimado':'Estimated model'}
          {!!quality?.report.remaining&&<b aria-hidden="true">· {quality.report.remaining}</b>}
        </button>
        {inspect&&!showInfo&&<div className={css.inspect} onKeyDown={e=>{if(e.key==='Escape')closeInspection();}}>
          <button type="button" aria-label={lang==='fr'?'Élément précédent':lang==='es'?'Elemento anterior':'Previous item'}
            onClick={()=>examine(inspect.kind,(inspect.index+current[inspect.kind].length-1)%current[inspect.kind].length)}>‹</button>
          <select aria-label={featureNames[inspect.kind]} value={inspect.index}
            onChange={e=>examine(inspect.kind,Number(e.currentTarget.value))}>
            {current[inspect.kind].map((_,i,list)=><option key={i} value={i}>
              {featureNames[inspect.kind]} {i+1} / {list.length}
            </option>)}
          </select>
          <button type="button" aria-label={lang==='fr'?'Élément suivant':lang==='es'?'Elemento siguiente':'Next item'}
            onClick={()=>examine(inspect.kind,(inspect.index+1)%current[inspect.kind].length)}>›</button>
          <button type="button" aria-label={t.close} onClick={closeInspection}>×</button>
        </div>}
        {showing&&!showInfo&&<button type="button" className={css.hideSites} onClick={()=>setSiteLevel(undefined)}>
          {lang==='fr'?'Masquer les points':lang==='es'?'Ocultar puntos':'Hide locations'} ×
        </button>}
        {showInfo && <div className={css.info} onKeyDown={e=>{if(e.key==='Escape')setShowInfo(false);}}>
          {selectedSheet&&quality?.dimensions&&<VolumeElevation
            key={'elevation-'+activeId+'-'+quality.dimensions.revision} session={quality.dimensions}
            label={selectedSheet.label} lang={lang} manual={!!heights.get(activeId)?.ceilingMeters}
            scaled={!!(selectedSheet.metersPerWidth||selectedSheet.printScale||heights.get(activeId)?.scale)}/>}
          {timing&&<OpenTimes timing={timing} lang={lang}/>}
          {quality&&<VolumeReview quality={quality} lang={lang} label={current.label} showing={showing}
            toggle={current.texture?locate:undefined} retry={onRecheck}/>}
          {!fallback&&inspectable.some(k=>current[k].length>0)&&
            <section className={css.examine}>
              <strong>{lang==='fr'?'Examiner en gros plan':lang==='es'?'Examinar de cerca':'Inspect up close'}</strong>
              {inspectable.map((kind,i)=>{
                const n=current[kind].length;
                const name=(lang==='fr'?['Portes rétablies','Passages existants','Accès des vestibules','Accès probables aux salles de bains','Seuils extérieurs probables','Passages intérieurs probables','Baignoires','Vasques','WC','Bidets','Canapés','Fauteuils','Éviers','Escaliers','Armoires',
                  'Chevets','Meubles longs','Rangements près des baies','Meubles en pied de lit','Lits','Guéridons','Tables basses','Tables rondes','Chaises','Banquettes de terrasse','Tables de terrasse']:
                  lang==='es'?['Puertas recuperadas','Pasos existentes','Accesos de vestíbulos','Accesos probables a baños','Umbrales exteriores probables','Pasos interiores probables','Bañeras','Lavabos','Inodoros','Bidés','Sofás','Sillones','Fregaderos','Escaleras','Armarios',
                  'Mesitas de noche','Muebles alargados','Muebles junto al ventanal','Muebles al pie de cama','Camas','Mesas auxiliares','Mesas de centro','Mesas redondas','Sillas','Asientos de terraza','Mesas de terraza']:
                  ['Restored doors','Existing passages','Vestibule openings','Probable bathroom entrances','Probable entry thresholds','Probable interior passages','Bathtubs','Basins','Toilets','Bidets','Sofas','Armchairs','Sinks','Staircases','Wardrobes',
                  'Bedside units','Long cabinets','Window-side cabinets','Footboard units','Beds','Side tables','Coffee tables','Round tables','Chairs','Terrace seats','Patio tables'])[i];
                return n?<button key={kind} type="button" onClick={()=>examine(kind)}>{name} ({n})</button>:null;
              })}
            </section>}
          {!!(current.halls.length||current.sideAccess.length||current.suiteAccess.length||current.slidingAccess.length)&&<span>
            {lang==='fr'?'Les accès déduits des seuils sont à vérifier sur le tracé PDF. Ils ne sont pas comptés comme portes battantes.'
              :lang==='es'?'Comprueba estos accesos en el PDF. No se cuentan como puertas abatibles.'
              :'Verify inferred access on the PDF. These openings are excluded from swing door counts.'}
          </span>}
          {selectedSheet&&quality&&<HeightControl key={'temporary-'+activeId+'-'+(quality.dimensions?.revision??'')} level={selectedSheet} lang={lang}
            choice={heights.get(activeId)} change={value=>setHeights(old=>{
              const next=new Map(old);
              if(value)next.set(activeId,value);else next.delete(activeId);
              return next;
            })}/>}
          <span>{t.estimated} {partial && t.partial+'.'}</span>
          {scene.some(f=>f.cover) && <span>{lang==='fr'?'Le contour double suggère une couverture. Il ne prouve ni la hauteur ni l’accès à cette surface.'
            :lang==='es'?'La cubierta es indicativa. No se conocen su altura ni su accesibilidad.'
            :'The roof outline is inferred. Height and access are unconfirmed.'}</span>}
          {optional && <span>{lang==='fr'?'Les baies, les poteaux, les rives, le mobilier et les escaliers sont des interprétations du dessin. Leur forme et leur nombre restent à vérifier.'
            :lang==='es'?'Los vanos, los muebles y las escaleras son interpretaciones del plano. Comprueba su forma y cantidad.'
            :'Openings, furniture and stairs are inferred from the drawing. Verify their shape and count.'}</span>}
          {optional && !fallback && !drawing && details && <span className={css.inventory}>
            <strong>{current.label} · {lang==='fr'?'Éléments détectés':lang==='es'?'Elementos detectados':'Detected features'}</strong>
            {current.footprints.length>0&&<span>
              {lang==='fr'?'Emprises distinctes':lang==='es'?'Huellas separadas':'Separate footprints'}
              <b>{current.footprints.filter(ring=>ring.reduce((sum,p,i)=>{
                const q=ring[(i+1)%ring.length];
                return sum+p.x*q.y-p.y*q.x;
              },0)>0).length}</b>
            </span>}
            {(lang==='fr'?['Baies coulissantes','Lits','Volées d’escalier','Poteaux','Banquettes de terrasse','Tables rondes','Terrasses délimitées','Chaises','Tables de terrasse','Canapés','Fauteuils','Tables basses','Guéridons','Tapis']:
              lang==='es'?['Correderas','Camas','Tramos de escalera','Pilares','Asientos de terraza','Mesas redondas','Terrazas delimitadas','Sillas','Mesas de terraza','Sofás','Sillones','Mesas de centro','Mesitas','Alfombras']:
              ['Sliding doors','Beds','Stair flights','Posts','Terrace seats','Round tables','Outlined terraces','Chairs','Patio tables','Sofas','Armchairs','Coffee tables','Side tables','Rugs']).map((name,i)=>{
                const count=[current.sliders,current.beds,current.stairs,current.posts,current.loungers,current.tables,current.decks,current.chairs,current.coffeeTables,current.sofas,current.armchairs,current.lowTables,current.sideTables,current.rugs][i].length;
                if(!count)return null;
                return <span key={name}>{name}<b>{count}</b></span>;
              })}
          </span>}
          {optional && !fallback && !drawing && <label><input type="checkbox" checked={details} onChange={e=>{if(inspect)closeInspection();setDetails(e.currentTarget.checked);}}/>
            {lang==='fr'?'Afficher les détails estimés':lang==='es'?'Mostrar detalles estimados':'Show inferred details'}</label>}
          <button type="button" onClick={()=>setShowInfo(false)}>{t.close}</button>
        </div>}
        {selected && !selected.room ? <div className={css.caption}>{t.unknown}</div>:
          floorName && <div className={css.caption}>{floorName}</div>}
        {all && scene.map(f=><button type="button" className={css.level} key={f.id}
          aria-pressed={f.active} disabled={!onLevel || f.active} title={f.label}
          style={{top:padY+(f.edge.top+f.edge.bottom-f.rise)/2,maxWidth:padX-6}}
          onClick={()=>onLevel?.(f.id)}>{f.label}</button>)}
        {groups.map(({at,pins})=>{
          const lead=pins[0].pin, chosen=lead.id===selectedPinId;
          const clustered=pins.length>1;
          const title=clustered?labels.count(pins.length):labels.label(lead);
          const x=padX+at.x, y=padY+at.y-current.rise-16;
          if (x<0 || y<0 || x>size.w || y>size.h) return null;
          return <button type="button" key={lead.id} className={css.pin} style={{left:x,top:y}}
            data-cluster={clustered && !chosen} data-active={chosen} title={title} aria-label={title}
            aria-expanded={clustered?opened?.pins===pins:undefined}
            onClick={()=>clustered ? setPopup(popup===lead.id?undefined:lead.id) : pick(lead.id)}>
              {clustered && !chosen?'×'+pins.length:lead.number}{clustered && chosen && <small>+{pins.length-1}</small>}
          </button>;
        })}
        {guide && <section className={css.guide} aria-label={t.controls} onKeyDown={e=>{
          if(e.key==='Escape'){e.stopPropagation();setGuide(false);}
        }}>
          <header><strong>{t.controls}</strong><button type="button" onClick={()=>setGuide(false)} aria-label={t.close}>×</button></header>
          <div className={css.devices}>
            {(['auto','mouse','trackpad'] as const).map(d=><button type="button" key={d}
              onClick={()=>nav.setDevice(d)} aria-pressed={nav.device===d}>{t[d]}</button>)}
          </div>
          <p>{t.help}</p>
          {t.tips.map(tip=><p key={tip}>{tip}</p>)}
        </section>}
        <div className={css.dock}>
          <button type="button" title={t.pan} aria-label={t.pan} aria-pressed={!nav.rotating} onClick={()=>nav.setRotating(false)}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>
            </svg><span>{t.pan}</span>
          </button>
          <button type="button" title={t.orbit} aria-label={t.orbit} aria-pressed={nav.rotating} onClick={()=>nav.setRotating(true)}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 13c-5-4 0-8 8-8s12 4 9 7c-2 2-6 3-10 3m3-3-3 3 3 3"/><path d="M8 8c0-6 5-7 7-2m1 4c1 12-6 15-8 6"/>
            </svg><span>{t.orbit}</span>
          </button>
          <i aria-hidden="true"/>

          {canExplode && <button type="button" aria-label={t.exploded} title={t.exploded} aria-pressed={all} onClick={()=>{setExploded(!exploded); closeInspection();}}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
              <path d="m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5"/>
            </svg>
            <span>{all ? t.exploded : lang==='fr'?'Assemblé':lang==='es'?'En conjunto':'Assembled'}</span>
          </button>}
          {!assembled && <button type="button" onClick={()=>{setInspection(undefined);move(c=>overhead ? initialCamera :
            {...c,yaw:-yawOffset,elevation:80-tiltOffset,dx:0,dy:0,zoom:1});}} aria-pressed={overhead} title={highView} aria-label={highView}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 5h18v14H3zM10 5v8h5m-5 4v2m6-14v4"/>
            </svg>
          </button>}
          {[-1,1].map(s=><button type="button" key={s} onClick={()=>turn(s*18)} title={s<0?t.left:t.right} aria-label={s<0?t.left:t.right}>
            <svg viewBox="0 0 24 24" aria-hidden="true" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" style={{transform:'scaleX('+s+')'}}>
              <path d="M20 5v6h-6M20 11a8 8 0 1 0-2 6" />
            </svg>
          </button>)}
          <button type="button" disabled={camera.zoom<=zoomMin} title={t.minus} aria-label={t.minus} onClick={()=>zoom(1/1.2)}><WorkspaceIcon name="minus"/></button>
          <button type="button" disabled={camera.zoom>=zoomMax} title={t.plus} aria-label={t.plus} onClick={()=>zoom(1.2)}><WorkspaceIcon name="plus"/></button>
          <button type="button" title={t.reset} aria-label={t.reset} onClick={closeInspection}><WorkspaceIcon name="expand" size={17}/></button>
          <button type="button" aria-label={t.controls} title={t.controls} aria-expanded={guide}
            onClick={()=>{setGuide(v=>!v);setShowInfo(false);}}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9"/><path d="M9.6 9a2.5 2.5 0 1 1 3.8 2.2Q12 12 12 13.5m0 3h.01"/>
            </svg>
          </button>
        </div>
        {opened && <div className={css.popup} onKeyDown={e=>{if(e.key==='Escape'){ e.stopPropagation();setPopup(undefined); }}}>
          <button type="button" onClick={()=>setPopup(undefined)}>{t.close}<WorkspaceIcon name="close" size={16} /></button>
          {opened.pins.map(({pin})=><button type="button" key={pin.id} onClick={()=>pick(pin.id)}>
            {labels.label(pin)}
          </button>)}
        </div>}
      </>}
  </div>;
}
