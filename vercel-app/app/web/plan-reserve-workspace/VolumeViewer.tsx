'use client';

import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { pinLabels } from '../../../../lib/copilot/planPinView';
import type { Lang } from '../../../../lib/copilot/contracts';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { initialCamera, prepareVolumes, projectVolumes, type Camera, type ProjectedFloor, type VolumeLevel } from './volume-geometry';
import { WorkspaceIcon } from './WorkspaceChrome';
import css from './VolumeViewer.module.css';

export type { VolumeLevel } from './volume-geometry';

type Props = {
  levels: VolumeLevel[];
  activeId: string;
  selectedPinId?: string;
  onSelectPin: (id:string)=>void;
  onLevel?: (id:string)=>void;
  lang: Lang;
  compact?: boolean;
};

const copy = {
  fr: {
    title:'Vue 3D de repérage', empty:'Aucun contour de pièce exploitable sur cette feuille.',
    note:'Hauteurs estimées', partial:'Contours partiels', single:'Un niveau', exploded:'Vue éclatée',
    reset:'Recentrer', left:'Tourner à gauche', right:'Tourner à droite', plus:'Agrandir', minus:'Réduire',
    help:'Glisser pour tourner. Maj + glisser pour déplacer. Flèches pour orienter.',
    room:'Pièce', unknown:'Repère hors des contours', close:'Fermer', estimated:'Modèle indicatif. Pour les métrés, utilisez le plan étalonné.',
  },
  en: {
    title:'3D location view', empty:'No usable room outlines on this sheet.',
    note:'Estimated heights', partial:'Partial outlines', single:'One floor', exploded:'Exploded view',
    reset:'Recenter', left:'Rotate left', right:'Rotate right', plus:'Zoom in', minus:'Zoom out',
    help:'Drag to rotate. Shift + drag to pan. Arrow keys to turn.',
    room:'Room', unknown:'Marker outside the outlines', close:'Close', estimated:'Approximate model. Use the calibrated drawing for measurements.',
  },
  es: {
    title:'Vista de ubicación 3D', empty:'No hay contornos de habitaciones utilizables en esta hoja.',
    note:'Alturas estimadas', partial:'Contornos parciales', single:'Un nivel', exploded:'Vista desglosada',
    reset:'Centrar', left:'Girar a la izquierda', right:'Girar a la derecha', plus:'Ampliar', minus:'Reducir',
    help:'Arrastra para girar. Mayús + arrastrar para mover. Flechas para orientar.',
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

function Floor({floor,focus,uid,choose}:{
  floor:ProjectedFloor; focus?:string; uid:string; choose:(room?:string)=>void;
}) {
  const {rooms,walls,rise,active}=floor;
  const wallWidth=clamp(rise*.074,1.4,6);
  const paint=(ids:string[]):Paint=>!active?'normal':focus && ids.includes(focus)?'focus':'active';
  const floorPoints=rooms.map(room=>room.points.map(p=>pair(p)).join(' '));
  return <g onClick={()=>choose()}>
    <g className={css.shadow}>
      {rooms.map((room,i)=><polygon key={room.id} points={floorPoints[i]} fill={active?'#dae7ff':'#edebea'} />)}
    </g>
    {rooms.map((room,i)=><polygon key={room.id} points={floorPoints[i]} stroke={active?'#86acff':'#c6c3bf'}
      strokeWidth={wallWidth} strokeLinejoin="round" fill={'url(#'+uid+paint([room.id])+')'}
      onClick={e=>{ e.stopPropagation(); choose(room.id); }}>
      <title>{room.label}</title>
    </polygon>)}
    {walls.map(({a,b,rooms:ids},i)=>{
      const tone=paint(ids);
      const side=Math.abs(b.x-a.x)>Math.abs(b.y-a.y);
      const fill=tone==='focus'?(side?'#91b6ff':'#6395ff'):tone==='active'?
        (side?'#ccdefe':'#acbfdf'):(side?'#e7e5df':'#cac9c7');
      return <g key={i} onClick={e=>{
        if (ids.length===1) { e.stopPropagation(); choose(ids[0]); }
      }}>
        <polygon points={[pair(a),pair(b),pair(b,-rise),pair(a,-rise)].join(' ')}
          stroke={fill} strokeWidth={wallWidth*.8} strokeLinejoin="round"
          fill={'url(#'+uid+tone+(side?'front':'side')+')'} />
        <path d={'M'+pair(a,-rise)+'L'+pair(b,-rise)}
          stroke={tone==='focus'?'#225aff':active && ids.length===1?'#91b4ff':'#fff'} strokeLinecap="round" strokeWidth={wallWidth} />
      </g>;
    })}
  </g>;
}

export function VolumeViewer({levels,activeId,selectedPinId,onSelectPin,onLevel,lang,compact}:Props) {
  const t=copy[lang], labels=pinLabels(lang);
  const uid=useId().replace(/:/g,'');
  const box=useRef<HTMLDivElement>(null);
  const [size,setSize]=useState({w:0,h:0});
  const [exploded,setExploded]=useState(true);
  const [camera,move]=useState(initialCamera);
  const [picked,setPicked]=useState<{floor:string;room?:string;pin?:string}>();
  const [popup,setPopup]=useState<string>();
  const gesture=useRef<{pointer:number; x:number; y:number; pan:boolean; from:Camera; moved:boolean} | null>(null);
  useLayoutEffect(()=>{
    const el=box.current;
    if (!el) return;
    const measure=()=>setSize({w:el.clientWidth,h:el.clientHeight});
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(el);
    return ()=>observer.disconnect();
  },[]);
  const floors=useMemo(()=>prepareVolumes(levels,activeId),[levels,activeId]);
  const canExplode=floors.length>1 && (!compact || !!onLevel);
  const all=exploded && canExplode;
  const padX=all ? Math.min(93,size.w*.15):Math.min(42,size.w*.07);
  const padY=Math.min(size.h*.23,compact?62:68);
  const width=Math.max(0,size.w-2*padX),height=Math.max(0,size.h-2*padY);
  const calibrated=levels.every(l=>Number.isFinite(l.metersPerWidth) && l.metersPerWidth!>0);
  const scene=useMemo(()=>projectVolumes(all?floors:floors.filter(f=>f.id===activeId),
    {...camera,elevation:clamp(camera.elevation+(all?-11:13),14,80)},width,height,activeId,calibrated),
    [floors,camera,width,height,activeId,all,calibrated]);
  const current=scene.find(f=>f.active);
  const selected=current?.markers.find(m=>m.pin.id===selectedPinId);
  const focus=picked?.floor===activeId && picked.pin===selectedPinId ? picked.room : selected?.room;
  const groups=pinGroups(current?.markers??[],selectedPinId);
  const opened=groups.find(g=>g.pins[0].pin.id===popup);
  const partial=floors.length<levels.length || floors.some(f=>f.partial);
  const floorName=current?.rooms.find(r=>r.id===focus)?.label;
  const turn=(yaw:number,elevation=0)=>move(c=>({...c,yaw:c.yaw+yaw,elevation:clamp(c.elevation+elevation,16,80)}));
  const zoom=(factor:number)=>move(c=>({...c,zoom:clamp(c.zoom*factor,.48,6)}));
  function pick(id:string) {
    setPicked(undefined);
    setPopup(undefined);
    onSelectPin(id);
  }
  function choose(floor:ProjectedFloor,room?:string) {
    if (gesture.current?.moved) return;
    setPopup(undefined);
    if (!floor.active) return onLevel?.(floor.id);
    if (!room) return;
    const matches=floor.markers.filter(m=>m.room===room);
    if (matches.length===1) return pick(matches[0].pin.id);
    setPicked({floor:activeId,room,pin:selectedPinId});
  }
  return <div ref={box} className={css.stage} data-compact={!!compact} data-volume-viewer=""
    role="region" aria-label={t.title}>
    {!floors.length?<div className={css.empty} role="status">{t.empty}</div>:
      current && <>
        <svg className={css.model} width={size.w} height={size.h} tabIndex={0} aria-label={t.help}
          onKeyDown={event=>{
            switch (event.key) {
              case 'ArrowLeft': turn(-12); break;
              case 'ArrowRight': turn(12); break;
              case 'ArrowUp': turn(0,6); break;
              case 'ArrowDown': turn(0,-6); break;
              case '+': case '=': zoom(1.2); break;
              case '-': zoom(1/1.2); break;
              case '0': move(initialCamera); break;
              case 'Escape': setPopup(undefined); setPicked(undefined); break;
              default:return;
            }
            event.preventDefault();
            event.stopPropagation();
          }}
          onPointerDown={e=>{
            if (e.button!==0 || !e.isPrimary) return;
            gesture.current={pointer:e.pointerId,x:e.clientX,y:e.clientY,pan:e.shiftKey,from:camera,moved:false};
            setPopup(undefined);
          }}
          onPointerMove={e=>{
            const g=gesture.current;
            if (!g || g.pointer!==e.pointerId || !e.buttons) return;
            const x=e.clientX-g.x, y=e.clientY-g.y;
            if (!g.moved && Math.abs(x)+Math.abs(y)<4) return;
            if (!g.moved) e.currentTarget.setPointerCapture(e.pointerId);
            g.moved=true;
            const c=g.from;
            move(g.pan ? {...c,dx:c.dx+x,dy:c.dy+y} :
              {...c,yaw:c.yaw+x*.33,elevation:clamp(c.elevation-y*.25,16,80)});
          }}
          onPointerCancel={()=>{gesture.current=null;}}
          onPointerUp={()=>{if(gesture.current)gesture.current.pointer=-1;}}>
          <defs>
            {([['normal','#dad9d7','#fcfaf9'],['active','#baccf2','#eef5ff'],['focus','#6398ff','#b3ccff'],
                ['normalfront','#faf8f4','#c2bfb9'],['normalside','#e1dfde','#aaa8a4'],
                ['activefront','#f2f7ff','#b1c9f3'],['activeside','#d6e5ff','#93abd4'],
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
            {scene.map(floor=><Floor key={floor.id} floor={floor} focus={focus} uid={uid} choose={room=>choose(floor,room)} />)}
            {groups.map(({at,pins})=>{
              const chosen=pins[0].pin.id===selectedPinId;
              return <g key={pins[0].pin.id} pointerEvents="none">
                <line x1={at.x} y1={at.y} x2={at.x} y2={at.y-current.rise-16} stroke={chosen?'#0645ff':'#405374'} strokeWidth={1.6}/>
                <circle cx={at.x} cy={at.y} r={4} fill={chosen?'#0645ff':'#405374'} stroke="white" strokeWidth={1.5} />
              </g>;
            })}
          </g>
        </svg>
        <div className={css.note} title={t.estimated}>
          <WorkspaceIcon name="warning" size={15}/>{t.note}{partial && ' · '+t.partial}
        </div>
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
        <div className={css.dock}>
          {canExplode && <button type="button" aria-label={t.exploded} title={t.exploded} aria-pressed={all} onClick={()=>{setExploded(!exploded); move(initialCamera);}}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
              <path d="m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5"/>
            </svg>
            <span>{t.exploded}</span>
          </button>}
          {[-1,1].map(s=><button type="button" key={s} onClick={()=>turn(s*18)} title={s<0?t.left:t.right} aria-label={s<0?t.left:t.right}>
            <svg viewBox="0 0 24 24" aria-hidden="true" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" style={{transform:'scaleX('+s+')'}}>
              <path d="M20 5v6h-6M20 11a8 8 0 1 0-2 6" />
            </svg>
          </button>)}
          <button type="button" title={t.minus} aria-label={t.minus} onClick={()=>zoom(1/1.2)}><WorkspaceIcon name="minus"/></button>
          <button type="button" title={t.plus} aria-label={t.plus} onClick={()=>zoom(1.2)}><WorkspaceIcon name="plus"/></button>
          <button type="button" title={t.reset} aria-label={t.reset} onClick={()=>move(initialCamera)}><WorkspaceIcon name="expand" size={17}/></button>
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
