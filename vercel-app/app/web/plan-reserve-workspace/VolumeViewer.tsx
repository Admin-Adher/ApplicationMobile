'use client';

import {VolumeExterior} from './VolumeExterior';
import {VolumeFittings,fittingLabel} from './VolumeFittings';
import {VolumeCeilingMarks,CeilingMarkIcon} from './VolumeCeilingMarks';
import {sheetPurposeNote,ceilingMarkLabel} from './volume-sheet-purpose';
import { sofaGroups } from './volume-sofa-groups';
import { useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {defaultCeiling,heightChoice,type HeightChoice,type HeightError} from './volume-heights';
import { volumeGuide, volumePins } from './volume-text';
import type { Lang } from '../../../../lib/copilot/contracts';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { cameraPaintMode, fitCamera, modelSpan, readCamera, rememberCamera, type CameraOwner } from './volume-position';
import { cameraLimits, hasModelInk, recoverPan, zoomAt, zoomMax, zoomMin } from './volume-navigation';
import { useVolumeNavigation } from './use-volume-navigation';
import { bedsideOutline, initialCamera, orbitCamera, prepareVolumes, projectVolumes, type Camera, type Inspection, type ProjectedFloor, type VolumeLevel } from './volume-geometry';
import { WorkspaceIcon } from './WorkspaceChrome';
import {finishes} from './volume-floor-materials';
import {entryFaces} from './volume-entry-steps';
import { paintModel } from './volume-light';
import {bedCamera,bedsideCamera} from './volume-bedside-view';
import {bedsideRise} from './volume-bedside-mesh';
import {showerCamera} from './volume-shower-view';
import {stairCamera} from './volume-stair-view';
import { afterVisiblePaint } from './plan-timing';
import {VolumeElevation} from './VolumeElevation';
import { VolumeReview, siteLabel } from './VolumeReview';
import css from './VolumeViewer.module.css';

export type { VolumeLevel } from './volume-geometry';

type Props = {
  cameraOwner?: CameraOwner;
  splitRatio?:number;
  entryView?: {yaw:number;elevation:number;portraitYaw:number;portraitElevation:number;cutaway:boolean};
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
    room:'Pièce', unknown:'Repère hors des contours', close:'Fermer', estimated:'Maquette indicative. Pour les métrés, utilisez le plan étalonné.',
  },
  en: {
    title:'3D plan view', empty:'No usable room outlines on this sheet.',
    note:'Estimated heights', partial:'Partial outlines', single:'One floor', exploded:'Exploded view',
    reset:'Recenter', left:'Rotate left', right:'Rotate right', plus:'Zoom in', minus:'Zoom out',
    pan:'Pan', orbit:'Orbit', controls:'3D navigation', auto:'Automatic', mouse:'Mouse', trackpad:'Trackpad',
    room:'Room', unknown:'Marker outside the outlines', close:'Close', estimated:'Approximate model. Use the calibrated drawing for measurements.',
  },
  es: {
    title:'Vista 3D del plano', empty:'No hay contornos de habitaciones utilizables en esta hoja.',
    note:'Alturas estimadas', partial:'Contornos parciales', single:'Un nivel', exploded:'Vista explosionada',
    reset:'Centrar', left:'Girar a la izquierda', right:'Girar a la derecha', plus:'Ampliar', minus:'Reducir',
    pan:'Mover', orbit:'Girar', controls:'Navegación 3D', auto:'Automático', mouse:'Ratón', trackpad:'Panel táctil',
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

// Draw the authorised sheet with the very same basis as the projected walls.
// Sheet ink does not contribute to fit, slab geometry or hit testing.
function SheetInk({floor}:{floor:ProjectedFloor}) {
  const {texture}=floor;
  if(!texture)return null;
  return <image data-volume-sheet="full" aria-hidden="true" pointerEvents="none"
    href={texture.source} width={100} height={100} preserveAspectRatio="none"
    transform={'matrix('+texture.matrix.join(' ')+')'} opacity={.56} style={{mixBlendMode:'multiply'}} />;
}

export function VolumeTrace({scene,focus,uid,choose,assembled}:{
  scene:ProjectedFloor[]; focus?:string; uid:string; choose:(floor:ProjectedFloor,room?:string)=>void; assembled:boolean;
}) {
  const active=scene.find(f=>f.active);
  // In a stack the active sheet belongs behind the entire scene. Drawing
  // its margins over a neighbouring level would obscure that level's walls.
  const single=scene.length===1;
  return <>
    {!single && active && <SheetInk floor={active}/>}
    {scene.map(floor=><g key={floor.id} opacity={assembled && !floor.active && active===scene[0] ? .84 : 1}>
      <Floor floor={floor} single={single} focus={focus} uid={uid} choose={room=>choose(floor,room)} />
    </g>)}
  </>;
}

function Floor({floor,focus,uid,choose,single}:{
  floor:ProjectedFloor; focus?:string; uid:string; choose:(room?:string)=>void; single:boolean;
}) {
  const {rooms,walls,rise,active,structural,texture}=floor;
  const clip=useId().replace(/:/g,'')+'-sheet';
  const d=floor.footprints.map(ring=>'M'+ring.map(p=>pair(p)).join('L')+'Z').join('');
  const wallWidth=clamp(rise*.069,1.25,5.5);
  const paint=(ids:string[]):Paint=>!active?'normal':focus && ids.includes(focus)?'focus':'active';
  const floorPoints=rooms.map(room=>room.points.map(p=>pair(p)).join(' '));
  return <g onClick={()=>choose()}>
    {texture && !active && floor.reference && <g aria-hidden="true" pointerEvents="none">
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
    {floor.entrySteps?.map((q,i)=><g key={'approach'+i} aria-hidden="true" pointerEvents="none"
      stroke="#645744" strokeWidth={.85} strokeLinejoin="round">
      {entryFaces(q,floor.finishUnit,floor.tilt).map(({kind,points},j)=>
        <polygon key={j} data-entry-face={kind} points={points.map(p=>pair(p)).join(' ')}
          fill={kind==='tread'?'#f4e4cc':kind==='riser'?'#bca88c':'#a48f75'} fillOpacity={.72}/>)}
    </g>)}
    {single ? <SheetInk floor={floor}/> : texture && d && <g pointerEvents="none" aria-hidden="true">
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
  const fmtScale=(value?:number)=>value?.toLocaleString(lang,{maximumFractionDigits:3,useGrouping:false})??'';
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
    const name=kind==='ceiling'?t('Hauteur sous plafond','Ceiling height','Altura libre'):
      kind==='pitch'?t('Sol à sol','Floor-to-floor height','Altura entre pisos'):t('Sol fini','Finished floor','Piso terminado');
    if(code==='partial')return t('Lecture PDF incomplète. Vérifiez les cotes.','Partial PDF reading. Check dimensions.','Lectura parcial del PDF. Comprueba las cotas.');
    if(code==='incompatible')return t('Cotes écartées. Le sol à sol indiqué est inférieur à la hauteur libre.','Dimensions ignored. Floor spacing is less than ceiling height.','Medidas descartadas. La distancia entre pisos es menor que la altura libre.');
    if(code==='local')return name+' · '+t('cote locale uniquement','local dimension only','solo cota local');
    if(code==='conflict')return name+' · '+t('cotes contradictoires écartées','conflicting dimensions ignored','cotas contradictorias descartadas');
    if(code==='ambiguous')return name+' · '+t('indication ambiguë écartée','ambiguous note ignored','indicación ambigua descartada');
  };
  const [scale,setScale]=useState(fmtScale(choice?.scale??level.printScale));
  const [invalid,setInvalid]=useState<HeightError>();
  return <details className={css.measure}>
    <summary>{t('Hauteur des murs','Wall height','Altura de muros')} · {!measured?t('Relative','Relative','Relativa'):
      shown?fmt(shown)+' m · '+(choice?.ceilingMeters?t('saisie','manual','manual'):level.elevation?t('niveau','level','planta'):t('plan','drawing','plano')):
      fmt(defaultCeiling)+' m · '+t('estimation','estimate','estimación')}</summary>
    {(['ceiling','pitch','datum'] as const).map(kind=>warnings[kind]&&<p key={kind} role="status">{warning(kind)}</p>)}
    <p>{calibrated?t('Plan étalonné','Calibrated plan','Plano calibrado'):
      choice?.scale&&choice.scale!==level.printScale?t('Échelle saisie','Manual scale','Escala manual')+' 1/'+fmtScale(choice.scale):
      level.printScale?t('Échelle imprimée','Printed scale','Escala impresa')+' 1/'+fmtScale(level.printScale):
      t('Échelle à préciser','Enter the scale','Introduce la escala')}</p>
    {level.finishedFloorMeters!==undefined&&<p>{t('Repère du sol fini','Finished floor datum','Nivel de piso terminado')} · {fmt(level.finishedFloorMeters)} m</p>}
    {!shown&&<p>{t('Aucune hauteur libre globale vérifiée. Consultez la coupe du niveau.','No verified clear height for this floor. Check its section.','Sin altura libre general verificada. Consulta el corte de esta planta.')}</p>}
    {shown&&!measured&&<p>{t('Hauteur sous plafond','Ceiling height','Altura libre')} · {fmt(shown)} m</p>}
    {usedPitch&&<p>{t('Sol à sol','Floor-to-floor height','Altura entre pisos')} · {fmt(usedPitch)} m · {usedPitch===level.floorToFloorMeters?t('plan','drawing','plano'):t('saisie','manual','manual')}</p>}
    {usedPitch&&usedPitch<(shown??defaultCeiling)&&<p role="status">{t('Hauteur sol à sol ignorée. Précisez la hauteur sous plafond.','Floor-to-floor height ignored. Enter the ceiling height.','Distancia entre pisos no aplicada. Indica la altura libre.')}</p>}
    <small>{t('Unités acceptées · m, cm, mm','Accepted units · m, cm, mm','Unidades admitidas · m, cm, mm')}</small>
    {!calibrated&&<label>{t('Échelle 1 /','Scale 1 /','Escala 1 /')}<input maxLength={14} inputMode="decimal" value={scale} onChange={e=>setScale(e.target.value)}/></label>}
    <label>{t('Sous plafond (m)','Ceiling height (m)','Altura libre (m)')}<input maxLength={15} inputMode="decimal" placeholder={fmt(defaultCeiling)} value={height} onChange={e=>setHeight(e.target.value)}/></label>
    <label>{t('Sol à sol (m)','Floor-to-floor height (m)','Altura entre pisos (m)')}<input maxLength={15} inputMode="decimal" placeholder={t('Facultatif','Optional','Opcional')} value={pitch} onChange={e=>setPitch(e.target.value)}/></label>
    <button type="button" onClick={()=>{
      const edit=heightChoice(level,height,pitch,scale);
      if(typeof edit==='string'){setInvalid(edit);return;}
      change(edit);setInvalid(undefined);
    }}>{t('Appliquer à ce niveau','Apply to this level','Aplicar a esta planta')}</button>
    {choice&&<button type="button" onClick={()=>{setInvalid(undefined);setHeight(initial);setPitch(spacing);setScale(fmtScale(level.printScale));change();}}>
      {t('Réinitialiser','Reset','Restablecer')}</button>}
    {invalid&&<p role="alert">{invalid==='scale'?t('Indiquez une échelle comprise entre 1/1 et 1/10 000.','Enter a scale between 1/1 and 1/10,000.','Indica una escala entre 1/1 y 1/10 000.'):
      invalid==='ceiling'?t('Vérifiez la hauteur libre et son unité.','Check ceiling height and units.','Comprueba la altura libre y la unidad.'):
      invalid==='pitch'?t('Vérifiez la hauteur sol à sol et son unité.','Check floor spacing and units.','Comprueba la distancia entre pisos y la unidad.'):
      t('La hauteur sol à sol doit être supérieure ou égale à la hauteur sous plafond.','Floor-to-floor height must be at least the ceiling height.','La altura entre pisos debe ser igual o superior a la altura libre.')}</p>}
    <small>{t('Réglage temporaire. La hauteur sol à sol définit l’écart entre niveaux. L’épaisseur de dalle reste inconnue.','Temporary setting. Floor-to-floor height determines the spacing between levels. Slab thickness is unknown.','Ajuste temporal. La altura entre pisos determina la separación entre plantas. Se desconoce el espesor de la losa.')}</small>
  </details>;
}

export function VolumeViewer({entryView,cameraOwner,splitRatio,levels,activeId,selectedPinId,onSelectPin,onLevel,lang,compact,showPins=true,onRecheck,onPainted,timing}:Props) {
  const t=copy[lang], labels=volumePins(lang);
  const uid=useId().replace(/:/g,'');
  const paint=useRef<HTMLCanvasElement>(null);
  const [inspection,setInspection]=useState<Inspection>();
  const [ink,setInk]=useState(false);
  const [showInfo,setShowInfo]=useState(false);
  const [siteLevel,setSiteLevel]=useState<string>();
  const [showCeiling,setShowCeiling]=useState(true);
  const [showFinishes,setShowFinishes]=useState(true);
  const [inspectLow,setInspectLow]=useState(true);
  const [cut,setCut]=useState<{id:string;low:boolean}>();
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
  const portrait=size.h>size.w;
  const yawOffset=entryView?(portrait?entryView.portraitYaw:entryView.yaw)-initialCamera.yaw:
    unit?15:canExplode?0:5;
  const tiltOffset=entryView?(portrait?entryView.portraitElevation:entryView.elevation)-initialCamera.elevation:
    all?-9:assembled?-4:unit?26:31;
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
  const instructions=volumeGuide(lang,nav.device,nav.rotating);
  const yaw=camera.yaw+yawOffset, elevation=clamp(camera.elevation+tiltOffset,14,ceiling);
  const overhead=yaw===0 && elevation>=80;
  const scene=useMemo(()=>projectVolumes(floors,{...camera,yaw,elevation},
    width,height,activeId,calibrated,assembled,inspection),
    [floors,camera,yaw,elevation,width,height,activeId,calibrated,assembled,inspection]);
  const limitCamera=cameraLimits(scene,camera,width,height);
  const current=useMemo(()=>{
    const view=scene.find(f=>f.active);
    if(!view?.sofas.length)return view;
    return {...view,sofas:sofaGroups(view.sofas).map(g=>g.outline)};
  },[scene]);
  const materials=Array.from(new Set(current?.rooms.flatMap(r=>r.finish?[r.finish]:[])));
  if(current?.wetZones?.length&&!materials.includes('bath'))materials.push('bath');
  const service=!!(current?.fittings.length||current?.equipment.length||current?.racks.length);
  const bedroomFocus=inspection?.id===activeId&&(inspection.kind==='beds'||inspection.kind==='nightstands');
  const cutaway=!assembled&&(bedroomFocus?inspectLow:cut?.id===activeId?cut.low:(entryView?.cutaway??service));
  const wallLabel=lang==='fr'?'Abaisser les murs':lang==='es'?'Bajar los muros':'Lower walls';
  const purposeNote=sheetPurposeNote(selectedSheet?.purpose,lang);
  const owner=cameraOwner?.owner, sheet=cameraOwner?.sheet;
  const writer=useRef<ReturnType<typeof rememberCamera>|undefined>(undefined);
  const resumed=useRef<{owner:string;sheet:string;width:number;height:number;
    saved:ReturnType<typeof readCamera>}|undefined>(undefined);
  const traceChanged=useRef(false);
  const restoredCamera=useRef<Camera|undefined>(undefined);
  const lastView=useRef({camera:initialCamera,ink:false,split:50 as number|undefined});
  useLayoutEffect(()=>{
    if(!owner || !sheet)return;
    const tracker=rememberCamera({owner,sheet});
    writer.current=tracker;
    return ()=>{tracker.close();writer.current=undefined;};
  },[owner,sheet]);
  useLayoutEffect(()=>{
    if(!current || !owner || !sheet || inspection || floors.length!==1 || width<=0 || height<=0)return;
    const previous=resumed.current;
    const fresh=!previous || previous.owner!==owner || previous.sheet!==sheet;
    // Access can settle after a preview, and a restored divider can resize
    // the viewport. Fit from the original bookmark, never from a previous fit.
    const refit=!fresh && camera===restoredCamera.current && splitRatio===lastView.current.split &&
      (previous.width!==width || previous.height!==height);
    if(fresh || refit){
      const saved=fresh ? readCamera({owner,sheet}) : previous.saved;
      resumed.current={owner,sheet,width,height,saved};
      if(fresh && previous)traceChanged.current=false;
      const untouched=!!previous || (!traceChanged.current && camera===initialCamera);
      if(saved && (refit || untouched)){
        const [projected]=projectVolumes(floors,{...saved,yaw:saved.yaw+yawOffset,
          elevation:clamp(saved.elevation+tiltOffset,14,ceiling)},width,height,activeId,calibrated);
        if(projected){
          const fit=fitCamera(saved,modelSpan(projected));
          const bounded=cameraLimits([projected],saved,width,height)(fit);
          if(nav.resume(bounded)){
            const trace=fresh?saved.trace:ink;
            restoredCamera.current=bounded;
            lastView.current={camera:bounded,ink:trace,split:splitRatio};
            if(fresh)setInk(trace);
            return;
          }
        }
      }
      if(fresh && previous && !saved){
        restoredCamera.current=undefined;
        traceChanged.current=false;
        lastView.current={camera:initialCamera,ink:false,split:splitRatio};
        nav.resume(initialCamera);
        setInk(false);
        return;
      }
    }
    const last=lastView.current;
    if(camera!==last.camera || ink!==last.ink || splitRatio!==last.split){
      lastView.current={camera,ink,split:splitRatio};
      writer.current?.record(camera,modelSpan(current),ink,splitRatio);
      if(camera!==restoredCamera.current || splitRatio!==last.split)restoredCamera.current=undefined;
    }
  },[owner,sheet,camera,ink,splitRatio,current,inspection,floors,width,height,activeId,calibrated,yawOffset,tiltOffset,ceiling,nav.resume]);
  const inspect=inspection?.id===activeId&&current?.[inspection.kind][inspection.index]?inspection:undefined;
  const inspectable=(['doors','passages','halls','sideAccess','suiteAccess','slidingAccess','baths','basins','toilets','bidets','sofas','armchairs','serviceSinks','stairs','wardrobes',
    'nightstands','consoles','bayCabinets','benches','beds','sideTables','lowTables','tables','chairs','loungers','coffeeTables','islands','equipment','racks','recycling'] as const);
  const featureNames=lang==='fr'?
    {serviceCabinets:'Meuble de service',serviceCounters:'Comptoir',rugs:'Tapis',fittings:'Équipement',doors:'Porte rétablie',passages:'Passage existant',halls:'Accès de vestibule',sideAccess:'Accès probable à la salle de bains',suiteAccess:'Seuil extérieur probable',slidingAccess:'Passage intérieur probable',baths:'Baignoire',basins:'Vasque',toilets:'WC',bidets:'Bidet',sofas:'Canapé',armchairs:'Fauteuil',serviceSinks:'Évier',stairs:'Escalier',wardrobes:'Armoire',
      nightstands:'Chevet',consoles:'Meuble long',bayCabinets:'Rangement près de la baie',benches:'Meuble en pied de lit',beds:'Lit',sideTables:'Guéridon',lowTables:'Table basse',tables:'Table',chairs:'Chaise',loungers:'Banquette de terrasse',coffeeTables:'Table de terrasse',islands:'Îlot de cuisine',equipment:'Module de service',racks:'Rayonnage',recycling:'Module de tri'}:lang==='es'?
    {serviceCabinets:'Mueble de servicio',serviceCounters:'Mostrador',rugs:'Alfombra',fittings:'Equipo',doors:'Puerta recuperada',passages:'Paso existente',halls:'Acceso de vestíbulo',sideAccess:'Acceso probable al baño',suiteAccess:'Umbral exterior probable',slidingAccess:'Paso interior probable',baths:'Bañera',basins:'Lavabo',toilets:'Inodoro',bidets:'Bidé',sofas:'Sofá',armchairs:'Sillón',serviceSinks:'Fregadero',stairs:'Escalera',wardrobes:'Armario',
      nightstands:'Mesita de noche',consoles:'Mueble alargado',bayCabinets:'Mueble junto al ventanal',benches:'Mueble al pie de cama',beds:'Cama',sideTables:'Mesa auxiliar',lowTables:'Mesa de centro',tables:'Mesa',chairs:'Silla',loungers:'Asiento de terraza',coffeeTables:'Mesa de terraza',islands:'Isla de cocina',equipment:'Módulo de servicio',racks:'Estantería',recycling:'Módulo de reciclaje'}:
    {serviceCabinets:'Service cabinet',serviceCounters:'Counter',rugs:'Rug',fittings:'Equipment',doors:'Restored door',passages:'Existing passage',halls:'Vestibule opening',sideAccess:'Probable bathroom access',suiteAccess:'Probable entry threshold',slidingAccess:'Probable interior passage',baths:'Bathtub',basins:'Basin',toilets:'Toilet',bidets:'Bidet',sofas:'Sofa',armchairs:'Armchair',serviceSinks:'Sink',stairs:'Staircase',wardrobes:'Wardrobe',
      nightstands:'Bedside unit',consoles:'Long cabinet',bayCabinets:'Window-side cabinet',benches:'Footboard unit',beds:'Bed',sideTables:'Side table',lowTables:'Coffee table',tables:'Table',chairs:'Chair',loungers:'Terrace seat',coffeeTables:'Patio table',islands:'Kitchen island',equipment:'Service unit',racks:'Shelving unit',recycling:'Recycling unit'};
  const hit=inspect&&current?.[inspect.kind][inspect.index];
  const lift=inspect?.kind==='nightstands'&&current?bedsideRise(current):0;
  const target=hit&&'ring' in hit?(hit.showerFloor??hit.ring):
    Array.isArray(hit)&&inspect?.kind==='nightstands'?bedsideOutline(hit,current?.bedsideShelves).map(p=>({x:p.x,y:p.y-lift})):hit;
  const stairIndex=inspect?.kind==='stairs' && current?.stairRuns[inspect.index]?.ascent ? inspect.index:undefined;
  const targetPath=target&&stairIndex===undefined&&(inspect?.kind!=='beds'||elevation>75)&&(Array.isArray(target)?'M'+target.map(p=>pair(p)).join('L')+'Z':
    'M'+pair(target.a)+'L'+pair(target.b));
  const closeInspection=()=>{setInspection(undefined);setFallback(false);move({...initialCamera});};
  function examine(kind:Inspection['kind'],index=0){
    setInspection({id:activeId,kind,index});
    setDetails(true);setShowInfo(false);setSiteLevel(undefined);setInk(false);
    setPopup(undefined);setExploded(true);
    if(kind==='nightstands'||kind==='beds'){
      setInspectLow(true);
      const cameraFor=kind==='beds'?bedCamera:bedsideCamera;
      const view=cameraFor(floors,{id:activeId,kind,index},width,height,calibrated,yawOffset,canExplode?-9:tiltOffset);
      if(view){move(view);return;}
    }
    if(kind==='fittings'&&current?.fittings[index]?.kind==='shower'){
      const view=showerCamera(floors,{id:activeId,kind,index},width,height,calibrated,yawOffset,canExplode?-9:tiltOffset);
      if(view){move(view);return;}
    }
    if(kind==='stairs'){
      const view=stairCamera(floors,{id:activeId,kind,index},width,height,calibrated,yawOffset,canExplode?-9:tiltOffset);
      if(view){move(view);return;}
    }
    move({yaw:-yawOffset,elevation:inspectionAngle-(canExplode?-9:tiltOffset),zoom:kind==='fittings'?(current?.fittings[index]?.kind==='conveyor'?4:9):unit?3:kind==='stairs'?4:kind==='consoles'||kind==='islands'||kind==='beds'||kind==='nightstands'&&current?.bedsideShelves?.length?3.6:kind==='wardrobes'||kind==='bayCabinets'?4.4:8,dx:0,dy:0});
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
  const optional=scene.some(f=>f.fittings.length || f.recycling.length || f.equipment.length || f.racks.length || f.cover || f.roofPatches?.length || f.wardrobes.length || f.nightstands.length || f.consoles.length || f.bayCabinets.length || f.benches.length || f.suiteAccess.length || f.slidingAccess.length || f.baths.length || f.toilets.length || f.bidets.length || f.basins.length || f.islands.length || f.serviceSinks.length || f.passages.length || f.doors.length || f.openings.length || f.sofas.length || f.beds.length || f.loungers.length || f.tables.length || f.stairs.length || f.posts.length || f.rails.length || f.sliders.length || f.thresholds.length);
  const rendered=useMemo(()=>details ? scene : scene.map(f=>({...f,passages:[],baths:[],toilets:[],bidets:[],basins:[],panelTracks:[],swingPairs:[],insetCounters:[],bathSurrounds:[],caseworkLinings:[],headboardBackings:[],bedsideShelves:[],bathTaps:[],kitchens:[],islands:[],fittings:[],equipment:[],racks:[],recycling:[],serviceSinks:[],serviceCabinets:[],wardrobes:[],nightstands:[],consoles:[],bayCabinets:[],benches:[],serviceCounters:[],beds:[],sofas:[],armchairs:[],lowTables:[],sideTables:[],rugs:[],decks:[],chairs:[],coffeeTables:[],loungers:[],tables:[],doors:[],openings:[],stairs:[],cover:undefined,roofPatches:undefined,posts:[],rails:[],sliders:[],thresholds:[]})),[details,scene]);
  const canTrace=scene.some(f=>f.texture);
  const drawing=ink && canTrace;
  // A restored trace has no canvas. Count it only after its SVG is visible.
  useLayoutEffect(()=>{
    const svg=nav.surface.current;
    if(drawing && svg && onPainted)return afterVisiblePaint(svg,onPainted);
  },[drawing,nav.surface,onPainted,owner,sheet]);
  const previousCamera=useRef(camera);
  const previousSurface=useRef<HTMLCanvasElement|null>(null);
  const recovery=useRef<Camera|undefined>(undefined);
  useLayoutEffect(()=>{
    const canvas=paint.current;
    if(!canvas||drawing||!current||fallback)return;
    const changing=previousCamera.current!==camera||previousSurface.current!==canvas;
    previousSurface.current=canvas;
    previousCamera.current=camera;
    let cancelPaint:(()=>void)|undefined;
    function draw(target:HTMLCanvasElement,quick:boolean,retry=false) {
      try {
        if(!paintModel(target,rendered,size.w,size.h,padX,padY,focus,assembled,quick,stairIndex,cutaway,showFinishes)){
          setFallback(true);
          return;
        }
        if(quick)return;
        if(!hasModelInk(target)){
          if(!retry){target.width=0;draw(target,false,true);return;}
          // One retry per empty view. Never count the empty frame as ready
          // or pull an isolated stair inspection toward another building.
          const next=!inspection && recovery.current!==camera && recoverPan(rendered,camera,width,height);
          if(next){recovery.current=next;move(next);}
          else setFallback(true);
          return;
        }
        recovery.current=undefined;
        // The layout can replace or clear the drawing surface during the
        // first composite. Verify it after presentation, even at unit zoom.
        cancelPaint=afterVisiblePaint(target,()=>{
          if(paint.current!==target)return;
          try{
            if(!hasModelInk(target)){
              if(retry){setFallback(true);return;}
              target.width=0;draw(target,false,true);return;
            }
            onPainted?.();
          }catch{setFallback(true);}
        });
      } catch { setFallback(true); }
    }
    const lost=()=>{cancelPaint?.();setFallback(true);};
    canvas.addEventListener('contextlost',lost);
    const mode=cameraPaintMode(camera,restoredCamera.current,moving,changing);
    draw(canvas,mode!=='detail');
    const id=mode==='settling' ? window.setTimeout(()=>draw(canvas,false),145) : undefined;
    return ()=>{canvas.removeEventListener('contextlost',lost);window.clearTimeout(id);cancelPaint?.();};
  },[cutaway,showFinishes,drawing,current,fallback,rendered,size.w,size.h,padX,padY,focus,assembled,moving,camera,onPainted,stairIndex,width,height,inspection]);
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
        {!drawing && !fallback && <canvas key={assembled?'stack':all?'split':'single'} className={css.light} ref={paint} aria-hidden="true"/>}
        <svg ref={nav.surface} {...nav.handlers} data-orbit={nav.rotating} className={css.model} width={size.w} height={size.h} tabIndex={0} aria-label={instructions.help+' '+instructions.gesture}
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
            {drawing || fallback ? <VolumeTrace scene={scene} focus={focus} uid={uid} choose={choose} assembled={assembled}/> :
              scene.map(floor=><g key={floor.id} fill="transparent" onClick={()=>choose(floor)}>
                  <path fillRule="evenodd" d={floor.footprints.map(r=>'M'+r.map(p=>pair(p)).join('L')+'Z').join('')}/>
                  {floor.rooms.map(room=><polygon key={room.id} points={room.points.map(p=>pair(p)).join(' ')}
                    onClick={e=>{ e.stopPropagation(); choose(floor,room.id); }}><title>{room.label}</title></polygon>)}
              </g>)}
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
            {showCeiling&&<VolumeCeilingMarks floor={current} lang={lang} drawing={drawing||fallback}/>}
            {groups.map(({at,pins})=>{
              const chosen=pins[0].pin.id===selectedPinId;
              return <g key={pins[0].pin.id} pointerEvents="none">
                <line x1={at.x} y1={at.y} x2={at.x} y2={at.y-current.rise-16} stroke={chosen?'#0645ff':'#405374'} strokeWidth={1.6}/>
                <circle cx={at.x} cy={at.y} r={4} fill={chosen?'#0645ff':'#405374'} stroke="white" strokeWidth={1.5} />
              </g>;
            })}
          </g>
        </svg>
        {selectedSheet?.envelope&&!showInfo&&!inspection&&!drawing&&<VolumeExterior key={activeId} model={selectedSheet.envelope} lang={lang}/>}
        {canTrace && !fallback && <button type="button" className={css.trace} aria-pressed={drawing}
          onClick={()=>{traceChanged.current=true;setInk(v=>!v);}}>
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
              {inspect.kind==='fittings'?fittingLabel(current.fittings[i].kind,lang)+' · '+current.fittings[i].room:featureNames[inspect.kind]} {i+1} / {list.length}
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
          {purposeNote&&<strong>{purposeNote}</strong>}
          {(service||current.recycling.length>0)&&<span>{lang==='fr'?'Modules estimés d’après les contours du PDF. Fonction et hauteur à confirmer.':
            lang==='es'?'Módulos estimados según el PDF. Función y altura por confirmar.':
            'Units estimated from PDF outlines. Function and height need confirmation.'}</span>}
          {!fallback&&!drawing&&materials.length>0&&<div className={css.symbols}>
            <label><input type="checkbox" checked={showFinishes} onChange={e=>setShowFinishes(e.currentTarget.checked)}/>
              {lang==='fr'?'Sols par pièce':lang==='es'?'Suelos por estancia':'Room finishes'}</label>
            {showFinishes&&materials.map(kind=><span key={kind}>
              <i aria-hidden="true" style={{width:13,height:13,borderRadius:3,background:finishes[kind].color,
                border:'1px solid rgba(22,39,65,.14)'}}/>{finishes[kind][lang]}</span>)}
            {showFinishes&&<small>{lang==='fr'?'Revêtements indicatifs selon les pièces et les équipements.':
              lang==='es'?'Acabados orientativos según las estancias y los equipos.':
              'Illustrative finishes based on rooms and fixtures.'}</small>}
          </div>}
          {!!current.ceilingMarks?.length&&<div className={css.symbols}>
            <label><input type="checkbox" checked={showCeiling} onChange={e=>setShowCeiling(e.currentTarget.checked)}/>
              {lang==='fr'?'Repères de plafond':lang==='es'?'Símbolos de techo':'Ceiling symbols'} ({current.ceilingMarks.length})</label>
            {showCeiling&&Array.from(new Set(current.ceilingMarks.map(m=>m.kind))).map(kind=>
              <span key={kind}><CeilingMarkIcon kind={kind}/>{ceilingMarkLabel(kind,lang)} ({current.ceilingMarks?.filter(m=>m.kind===kind).length})</span>)}
          </div>}
          {quality&&<VolumeReview quality={quality} lang={lang} label={current.label} showing={showing}
            toggle={current.texture?locate:undefined} retry={onRecheck}/>}
          {!fallback&&<VolumeFittings lang={lang} floor={current} sheet={selectedSheet}
            names={featureNames} show={examine}/>}
          {!fallback&&inspectable.some(k=>current[k].length>0)&&
            <section className={css.examine}>
              <strong>{lang==='fr'?'Examiner en gros plan':lang==='es'?'Examinar de cerca':'Inspect up close'}</strong>
              {inspectable.map((kind,i)=>{
                const n=current[kind].length;
                const name=(lang==='fr'?['Portes rétablies','Passages existants','Accès des vestibules','Accès probables aux salles de bains','Seuils extérieurs probables','Passages intérieurs probables','Baignoires','Vasques','WC','Bidets','Canapés','Fauteuils','Éviers','Escaliers','Armoires',
                  'Chevets','Meubles longs','Rangements près des baies','Meubles en pied de lit','Lits','Guéridons','Tables basses','Tables','Chaises','Banquettes de terrasse','Tables de terrasse','Îlots de cuisine','Modules de service','Rayonnages','Modules de tri']:
                  lang==='es'?['Puertas recuperadas','Pasos existentes','Accesos de vestíbulos','Accesos probables a baños','Umbrales exteriores probables','Pasos interiores probables','Bañeras','Lavabos','Inodoros','Bidés','Sofás','Sillones','Fregaderos','Escaleras','Armarios',
                  'Mesitas de noche','Muebles alargados','Muebles junto al ventanal','Muebles al pie de cama','Camas','Mesas auxiliares','Mesas de centro','Mesas','Sillas','Asientos de terraza','Mesas de terraza','Islas de cocina','Módulos de servicio','Estanterías','Módulos de reciclaje']:
                  ['Restored doors','Existing passages','Vestibule openings','Probable bathroom entrances','Probable entry thresholds','Probable interior passages','Bathtubs','Basins','Toilets','Bidets','Sofas','Armchairs','Sinks','Staircases','Wardrobes',
                  'Bedside units','Long cabinets','Window-side cabinets','Footboard units','Beds','Side tables','Coffee tables','Tables','Chairs','Terrace seats','Patio tables','Kitchen islands','Service units','Shelving units','Recycling units'])[i];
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
          {details && !drawing && !fallback && scene.some(f=>f.sliders.some(s=>s.stagger)) &&
            <span>{lang==='fr'?'Le bord devant les baies est tracé au sol. Sa hauteur reste à vérifier en coupe.'
              :lang==='es'?'El borde frente a los ventanales se muestra en el suelo. Comprueba su altura en sección.'
              :'The edge outside the sliding doors is shown in plan. Verify its height in section.'}</span>}
          {details && !drawing && !fallback && scene.some(f=>f.posts.some(q=>q.flight!==undefined)) &&
            <span>{lang==='fr'?'Les supports suivent l’escalier. Les hauteurs des ouvertures et de la rive du bassin, les lampes, la banquette et le tapis sont estimés.'
              :lang==='es'?'Los soportes siguen la escalera. Las alturas de los vanos y del borde de la piscina, las lámparas, el banco y la alfombra son estimaciones.'
              :'Supports follow the stairs. Opening and pool edge heights, lamps, bench and rug are estimates.'}</span>}
          {details && !drawing && !fallback && scene.some(f=>f.wallHatches?.length && f.posts.some(q=>q.flight!==undefined)) &&
            <span>{lang==='fr'?'La petite trappe près du placard et le détail encastré côté salon sont des interprétations du plan.'
              :lang==='es'?'La pequeña trampilla junto al armario y el detalle empotrado del salón son interpretaciones del plano.'
              :'The small access panel by the wardrobe and the recessed living room detail are interpretations of the plan.'}</span>}
          {details && !drawing && !fallback && scene.some(f=>f.roofOutlets?.length) &&
            <span>{lang==='fr'?'Le cercle sur la surface grisée indique une évacuation pluviale probable.'
              :lang==='es'?'El círculo en la superficie gris indica un posible desagüe pluvial.'
              :'The circle on the grey surface indicates a possible rainwater outlet.'}</span>}
          {details && !drawing && !fallback && scene.some(f=>f.roofPatches?.length) && <span>{lang==='fr'?'Les zones grisées en pente suggèrent des toitures en retrait. Hauteur de rive et accès à vérifier en coupe.'
            :lang==='es'?'Las zonas grises con pendiente sugieren cubiertas retranqueadas. Verifica la altura del borde y el acceso en sección.'
            :'Sloped grey areas suggest setback roofs. Check edge heights and access in section.'}</span>}
          {scene.some(f=>f.cover) && <span>{lang==='fr'?'Le contour double suggère une couverture. Il ne prouve ni la hauteur ni l’accès à cette surface.'
            :lang==='es'?'El doble contorno sugiere una cubierta. Su altura y su accesibilidad están por confirmar.'
            :'The double outline suggests a roof. Height and access are unconfirmed.'}</span>}
          {optional && <span>{lang==='fr'?'Les baies, les poteaux, les rives, le mobilier et les escaliers sont des interprétations du dessin. Leur forme et leur nombre restent à vérifier.'
            :lang==='es'?'Los vanos, los pilares, los bordes, los muebles y las escaleras se deducen del plano. Comprueba su forma y cantidad.'
            :'Openings, posts, edges, furniture and stairs are inferred from the plan. Verify their shape and count.'}</span>}
          {optional && !fallback && !drawing && details && <span className={css.inventory}>
            <strong>{current.label} · {lang==='fr'?'Éléments détectés':lang==='es'?'Elementos detectados':'Detected features'}</strong>
            {current.footprints.length>0&&<span>
              {lang==='fr'?'Emprises distinctes':lang==='es'?'Huellas separadas':'Separate footprints'}
              <b>{current.footprints.filter(ring=>ring.reduce((sum,p,i)=>{
                const q=ring[(i+1)%ring.length];
                return sum+p.x*q.y-p.y*q.x;
              },0)>0).length}</b>
            </span>}
            {(lang==='fr'?['Baies coulissantes','Lits','Volées d’escalier','Poteaux','Banquettes de terrasse','Tables','Terrasses délimitées','Chaises','Tables de terrasse','Canapés','Fauteuils','Tables basses','Guéridons','Tapis','Armoires','Meubles longs','Rangements près des baies']:
              lang==='es'?['Correderas','Camas','Tramos de escalera','Pilares','Asientos de terraza','Mesas','Terrazas delimitadas','Sillas','Mesas de terraza','Sofás','Sillones','Mesas de centro','Mesas auxiliares','Alfombras','Armarios','Muebles alargados','Muebles junto al ventanal']:
              ['Sliding doors','Beds','Stair flights','Posts','Terrace seats','Tables','Outlined terraces','Chairs','Patio tables','Sofas','Armchairs','Coffee tables','Side tables','Rugs','Wardrobes','Long cabinets','Window-side cabinets']).map((name,i)=>{
                const count=[current.sliders,current.beds,current.stairs,current.posts,current.loungers,current.tables,current.decks,current.chairs,current.coffeeTables,current.sofas,current.armchairs,current.lowTables,current.sideTables,current.rugs,current.wardrobes,current.consoles,current.bayCabinets][i].length;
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
          <p>{instructions.help}</p>
          <p>{instructions.gesture}</p>
          <p>{instructions.detail}</p>
          <p>{instructions.keys}</p>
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

          {!assembled&&!drawing&&!fallback&&<button type="button" aria-label={wallLabel} title={wallLabel} aria-pressed={cutaway}
            onClick={()=>bedroomFocus?setInspectLow(!cutaway):setCut({id:activeId,low:!cutaway})}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 19v-5l10-3 8 3v5l-8-3zM13 11v5M12 2v6m-3-3 3 3 3-3"/>
            </svg><span>{lang==='fr'?'Murs bas':lang==='es'?'Muros bajos':'Low walls'}</span>
          </button>}
          {canExplode && <button type="button" aria-label={t.exploded} title={t.exploded} aria-pressed={all} onClick={()=>{setExploded(!exploded); closeInspection();}}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
              <path d="m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5"/>
            </svg>
            <span>{all ? t.exploded : lang==='fr'?'Vue assemblée':lang==='es'?'Vista conjunta':'Assembled view'}</span>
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
