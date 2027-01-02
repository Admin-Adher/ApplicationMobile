'use client';

import { useLayoutEffect, useRef, useState, type PointerEvent as PointerInput } from 'react';
import { readDevice, saveDevice } from './volume-position';
import { initialCamera, type Camera } from './volume-geometry';
import { pinch, wheelGesture, zoomAt, type Device, type ScrollBurst } from './volume-navigation';

type XY={x:number;y:number};
type Change=Camera|((prev:Camera)=>Camera);
type Drag={point:XY;rotate:boolean;touch:boolean};
type Surface=SVGSVGElement;
type Controls={
  orbit:(c:Camera,yaw:number,tilt:number)=>Camera;
  limit:(c:Camera)=>Camera;
  dismiss:()=>void;
};
function point(el:Surface,e:{clientX:number;clientY:number}):XY {
  const box=el.getBoundingClientRect();
  return {x:e.clientX-box.left-box.width/2,y:e.clientY-box.top-box.height/2};
}

export function useVolumeNavigation(activeId:string,enabled:boolean,controls:Controls,owner?:string){
  const surface=useRef<Surface>(null);
  const [camera,setCamera]=useState(initialCamera);
  const [rotating,setRotating]=useState(false);
  const [moving,setMoving]=useState(false);
  const [device,selectDevice]=useState<Device>('auto');
  useLayoutEffect(()=>{selectDevice(readDevice(owner));},[owner]);
  function setDevice(value:Device){
    selectDevice(value);
    saveDevice(owner,value);
  }
  const current=useRef(initialCamera);
  const frame=useRef<number|undefined>(undefined);
  const selection=useRef<number|undefined>(undefined);
  const pointers=useRef(new Map<number,Drag>());
  const dragged=useRef(false);
  const burst=useRef<ScrollBurst|undefined>(undefined);
  const latest=useRef(controls);
  useLayoutEffect(()=>{latest.current=controls;});

  // Accumulate all deltas, but never project and paint more than once per frame.
  function move(change:Change) {
    const next=typeof change==='function'?change(current.current):change;
    if(next===current.current)return;
    current.current=next;
    if(frame.current===undefined)frame.current=requestAnimationFrame(()=>{
      frame.current=undefined;
      setCamera(current.current);
    });
  }
  // Commit a bookmark during layout, before the first visible frame. A queued
  // navigation gesture takes precedence over a delayed access check.
  function resume(view:Camera){
    if(frame.current!==undefined || current.current!==camera)return false;
    current.current=view;
    setCamera(view);
    return true;
  }
  function cancelChoice(){window.clearTimeout(selection.current);}
  function choose(action:()=>void) {
    if(dragged.current)return;
    cancelChoice();
    // Do not open a reserve or switch floors on the first half of a double click.
    selection.current=window.setTimeout(action,260);
  }
  useLayoutEffect(()=>{
    const el=surface.current;
    const contacts=pointers.current;
    if(!enabled || !el)return;
    const wheel=(e:WheelEvent)=>{
      e.preventDefault();
      e.stopPropagation();
      if(contacts.size || (!e.deltaX&&!e.deltaY))return;
      cancelChoice();
      const p=point(el,e);
      const step=wheelGesture(e,device,burst.current);
      burst.current=step.burst;
      const c=current.current;
      move(latest.current.limit(step.factor===1?
        {...c,dx:c.dx+step.dx,dy:c.dy+step.dy}:zoomAt(c,step.factor,p)));
    };
    const stop=()=>{
      contacts.clear();
      dragged.current=false;
      burst.current=undefined;
      setMoving(false);
      cancelChoice();
    };
    el.addEventListener('wheel',wheel,{passive:false});
    window.addEventListener('blur',stop);
    return ()=>{
      el.removeEventListener('wheel',wheel);
      window.removeEventListener('blur',stop);
      stop();
    };
  },[activeId,enabled,device]);
  useLayoutEffect(()=>()=>{
    if(frame.current!==undefined)cancelAnimationFrame(frame.current);
    frame.current=undefined;
    cancelChoice();
  },[]);

  function down(e:PointerInput<Surface>){
    const touch=e.pointerType==='touch';
    const contacts=pointers.current;
    if(e.button>2 || (contacts.size && (!touch || contacts.size>1 || ![...contacts.values()][0].touch)))return;
    if(!contacts.size)dragged.current=false;
    const rotate=e.button===2 || (e.button===0&&!e.shiftKey&&(rotating||e.altKey||e.ctrlKey));
    if(e.button!==0)e.preventDefault();
    contacts.set(e.pointerId,{point:point(e.currentTarget,e),rotate,touch});
    controls.dismiss();
    if(contacts.size===2){
      dragged.current=true;
      cancelChoice();
      for(const id of contacts.keys())e.currentTarget.setPointerCapture(id);
      setMoving(true);
    }
  }
  function drag(e:PointerInput<Surface>){
    const contacts=pointers.current;
    const hit=contacts.get(e.pointerId);
    if(!hit)return;
    if(!e.buttons && !hit.touch){up(e);return;}
    const p=point(e.currentTarget,e);
    const x=p.x-hit.point.x,y=p.y-hit.point.y;
    if(!dragged.current){
      if(Math.hypot(x,y)<4)return;
      e.currentTarget.setPointerCapture(e.pointerId);
      dragged.current=true;
      cancelChoice();
      setMoving(true);
    }
    const c=current.current;
    if(contacts.size===2){
      const other=[...contacts.values()].find(d=>d!==hit)!;
      const from=pinch(hit.point,other.point),to=pinch(p,other.point);
      move(controls.limit(zoomAt(c,to.distance/from.distance,from,to)));
    }else if(hit.rotate){
      move(controls.orbit(c,x*.25,-y*.21));
    }else{
      move(controls.limit({...c,dx:c.dx+x,dy:c.dy+y}));
    }
    hit.point=p;
  }
  function up(e:PointerInput<Surface>){
    const contacts=pointers.current;
    if(!contacts.delete(e.pointerId))return;
    if(!contacts.size)setMoving(false);
  }
  const handlers={
    onPointerDown:down,onPointerMove:drag,onPointerUp:up,onPointerCancel:up,
    onLostPointerCapture:(e:PointerInput<Surface>)=>{
      // Implicit touch capture can transfer from a room polygon to the root.
      if(e.target===e.currentTarget)up(e);
    },
    onPointerLeave:(e:PointerInput<Surface>)=>{if(!e.currentTarget.hasPointerCapture(e.pointerId))up(e);},
    onContextMenu:(e:React.MouseEvent<Surface>)=>e.preventDefault(),
    onDoubleClick:(e:React.MouseEvent<Surface>)=>{
      cancelChoice();
      if(dragged.current)return;
      const p=point(e.currentTarget,e);
      move(c=>controls.limit(zoomAt(c,e.shiftKey ? .5 : 2,p)));
    },
  };
  return {surface,handlers,camera,move,resume,moving,rotating,setRotating,device,setDevice,choose};
}
