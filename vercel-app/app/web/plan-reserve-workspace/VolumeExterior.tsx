'use client';
import {useLayoutEffect,useRef,useState} from 'react';
import type {Lang} from '../../../../lib/copilot/contracts';
import type {Envelope} from './volume-envelope';
import {envelopeModel} from './volume-envelope-model';
import {paintEnvelope,exteriorView,type ExteriorView} from './volume-envelope-paint';
import css from './VolumeViewer.module.css';

type Props={model:Envelope;lang:Lang};
const clamp=(n:number,a:number,b:number)=>Math.max(a,Math.min(n,b));

// The exterior has its own camera. Orbiting never rewrites the PDF
// position, active level, measurements or reservation selection.
export function VolumeExterior({model,lang}:Props){
  const [open,setOpen]=useState(false);
  return <>
    <button className={css.exterior} type="button" aria-haspopup="dialog" onClick={()=>setOpen(true)}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 8l11-5 7 3v12l-11 4-7-3zM3 8l7 3 11-5M10 11v11M6 12v4m7-3 5-2v4l-5 2z"/>
      </svg>{lang==='fr'?'Extérieur':lang==='es'?'Exterior':'Exterior'}
    </button>
    {open&&<Study model={model} lang={lang} close={()=>setOpen(false)}/>}
  </>;
}

function Study({model,lang,close}:Props&{close:()=>void}){
  const label=(fr:string,en:string,es:string)=>lang==='fr'?fr:lang==='es'?es:en;
  const dialog=useRef<HTMLDialogElement>(null),canvas=useRef<HTMLCanvasElement>(null);
  const garden=model.kind==='garden';
  const reset=()=>exteriorView(garden);
  const camera=useRef(reset()),request=useRef<()=>void>(()=>{});
  const [pan,setPan]=useState(false),[error,setError]=useState(false);
  const pointers=useRef(new Map<number,{x:number;y:number}>());
  const title=garden?label('Villa avec piscine','Pool villa','Villa con piscina'):
    label('Pavillons sur socle','Pavilions on a shared base','Pabellones sobre basamento');
  function change(patch:Partial<ExteriorView>){
    const c={...camera.current,...patch};
    c.angle=clamp(c.angle,6,90);c.zoom=clamp(c.zoom,.55,4);
    c.dx=clamp(c.dx,-.38*c.zoom,.38*c.zoom);c.dy=clamp(c.dy,-.38*c.zoom,.38*c.zoom);
    camera.current=c;request.current();
  }
  useLayoutEffect(()=>{
    const box=dialog.current!,el=canvas.current!;
    if(!box.open)box.showModal();
    const faces=envelopeModel(model);
    let frame=0,timer=0;
    function draw(quick:boolean){
      const x=el.clientWidth,y=el.clientHeight;
      if(x<2||y<2)return;
      const scale=Math.min(quick?.85:Math.max(1.6,window.devicePixelRatio),Math.sqrt((quick?230000:2880000)/(x*y)));
      const w=Math.round(x*scale),h=Math.round(y*scale);
      if(el.width!==w||el.height!==h){el.width=w;el.height=h;}
      try{setError(!paintEnvelope(el,faces,camera.current,quick));}catch{setError(true);}
    }
    const queue=()=>{
      if(!frame)frame=requestAnimationFrame(()=>{frame=0;draw(true);});
      clearTimeout(timer);
      timer=window.setTimeout(()=>draw(false),155);
    };
    request.current=queue;
    const wheel=(e:WheelEvent)=>{
      e.preventDefault();const c=camera.current;
      const factor=Math.exp(-clamp(e.deltaY*(e.deltaMode===1?16:1),-160,160)*.0023);
      const zoom=clamp(c.zoom*factor,.55,4),rect=el.getBoundingClientRect();
      const x=(e.clientX-rect.left)/rect.width-.5,y=(e.clientY-rect.top)/rect.height-.5;
      change({zoom,dx:x+(c.dx-x)*zoom/c.zoom,dy:y+(c.dy-y)*zoom/c.zoom});
    };
    const observer=new ResizeObserver(queue);
    observer.observe(el);el.addEventListener('wheel',wheel,{passive:false});
    queue();
    return ()=>{observer.disconnect();el.removeEventListener('wheel',wheel);cancelAnimationFrame(frame);clearTimeout(timer);};
  },[model]);
  const turn=(dyaw:number,tilt=0)=>change({yaw:camera.current.yaw+dyaw,angle:camera.current.angle+tilt});
  const zoom=(factor:number)=>change({zoom:camera.current.zoom*factor});
  const help=label('Glisser pour tourner · Molette ou pincement pour zoomer','Drag to orbit · Scroll or pinch to zoom','Arrastra para girar · Rueda o pellizco para ampliar');
  return <dialog ref={dialog} className={css.study} aria-label={title} onClose={close}
    onClick={e=>{if(e.target===dialog.current)dialog.current.close();}}>
    <header>
      <div><strong>{title}</strong><small>{label('Restitution estimative · Hauteurs et finitions indicatives','Estimated model · Heights and finishes are indicative','Modelo estimado · Alturas y acabados orientativos')}</small></div>
      <button type="button" onClick={()=>dialog.current?.close()} aria-label={label('Fermer','Close','Cerrar')}>×</button>
    </header>
    <div className={css.studySurface}>
      <canvas ref={canvas} tabIndex={0} aria-label={title+' · '+help} data-pan={pan}
        onKeyDown={e=>{
          switch(e.key){
            case 'ArrowLeft':turn(-10);break; case 'ArrowRight':turn(10);break;
            case 'ArrowUp':turn(0,6);break; case 'ArrowDown':turn(0,-6);break;
            case '+':case '=':zoom(1.2);break;case '-':zoom(1/1.2);break;case 'Home':change(reset());break;
            default:return;
          }
          e.preventDefault();e.stopPropagation();
        }}
        onPointerDown={e=>{
          e.currentTarget.setPointerCapture(e.pointerId);
          pointers.current.set(e.pointerId,{x:e.clientX,y:e.clientY});
        }}
        onPointerMove={e=>{
          const map=pointers.current,prev=map.get(e.pointerId);
          if(!prev)return;
          const x=e.clientX,y=e.clientY,dx=x-prev.x,dy=y-prev.y,c=camera.current;
          map.set(e.pointerId,{x,y});
          if(map.size>1){
            const other=[...map].find(([id])=>id!==e.pointerId)![1];
            const before=Math.hypot(prev.x-other.x,prev.y-other.y);
            if(before>4)zoom(Math.hypot(x-other.x,y-other.y)/before);
          }else if(pan||e.shiftKey)change({dx:c.dx+dx/e.currentTarget.clientWidth,dy:c.dy+dy/e.currentTarget.clientHeight});
          else turn(-dx*.32,dy*.25);
        }}
        onLostPointerCapture={e=>pointers.current.delete(e.pointerId)}
        onPointerCancel={e=>pointers.current.delete(e.pointerId)}
        onPointerUp={e=>pointers.current.delete(e.pointerId)}/>
      <small role="status">{error?label('Rendu indisponible','Rendering unavailable','Vista no disponible'):help}</small>
    </div>
    <footer>
      <button type="button" onClick={()=>{setPan(false);change(reset());}}>{label('Vue générale','Overview','Vista general')}</button>
      <button type="button" onClick={()=>change({...reset(),angle:9,yaw:0})}>{label('Façade','Front','Fachada')}</button>
      <button type="button" onClick={()=>change({...reset(),angle:90,yaw:0})}>{label('Toiture','Roof','Cubierta')}</button>
      <button type="button" aria-pressed={pan} onClick={()=>setPan(!pan)}>{label('Déplacer','Pan','Desplazar')}</button>
      <button type="button" onClick={()=>turn(-15)} aria-label={label('Tourner à gauche','Rotate left','Girar a la izquierda')}>↶</button>
      <button type="button" onClick={()=>turn(15)} aria-label={label('Tourner à droite','Rotate right','Girar a la derecha')}>↷</button>
      <button type="button" onClick={()=>zoom(1/1.25)} aria-label={label('Réduire','Zoom out','Reducir')}>−</button>
      <button type="button" onClick={()=>zoom(1.25)} aria-label={label('Agrandir','Zoom in','Ampliar')}>+</button>
    </footer>
  </dialog>;
}
