import type { Camera, ProjectedFloor } from './volume-geometry';
import { zoomMax, zoomMin, type Device } from './volume-navigation';

export type CameraOwner = {owner:string; sheet:string};
type Saved = Camera & {span:number; trace:boolean; split?:number};
const validSplit=(n:unknown):n is number=>typeof n==='number' && n>=33 && n<=67;

export function modelSpan(f:ProjectedFloor){
  return Math.max(f.edge.right-f.edge.left,f.edge.bottom-f.edge.top+f.rise);
}

// Only the already authorized PDF supplies the revision tag and page.
// Never retain a drawing, thumbnail, URL, room, inspection or marker here.
export function readCamera({owner,sheet}:CameraOwner):Saved|null {
  try {
    const raw=window.localStorage.getItem(owner+':camera');
    if(!raw || raw.length>384 || !window.localStorage.getItem(owner))return null;
    const value=JSON.parse(raw);
    if(value?.sheet!==sheet)return null;
    const {yaw,elevation,zoom,dx,dy,span}=value;
    if(![yaw,elevation,zoom,dx,dy,span].every(Number.isFinite) ||
       Math.abs(yaw)>360 || Math.abs(elevation)>90 || zoom<zoomMin || zoom>zoomMax ||
       span<1 || span>1e6 || Math.max(Math.abs(dx),Math.abs(dy))>span*20)return null;
    return {yaw,elevation,zoom,dx,dy,span,trace:value.trace===true,
      ...(validSplit(value.split)?{split:value.split}:{})};
  } catch {return null;}
}

export function fitCamera(saved:Saved,span:number):Camera {
  const {yaw,elevation,zoom,dx,dy}=saved;
  const ratio=span/saved.span;
  return {yaw,elevation,zoom,dx:dx*ratio,dy:dy*ratio};
}

export function rememberCamera({owner,sheet}:CameraOwner) {
  let timer:number|undefined;
  let pending='';
  function flush() {
    window.clearTimeout(timer);
    timer=undefined;
    if(!pending)return;
    try {
      if(window.localStorage.getItem(owner))window.localStorage.setItem(owner+':camera',pending);
    } catch { /* Storage is optional. */ }
    pending='';
  }
  window.addEventListener('pagehide',flush);
  return {
    record({yaw,elevation,zoom,dx,dy}:Camera,span:number,trace=false,split?:number){
      pending=JSON.stringify({sheet,yaw:yaw%360,elevation,zoom,dx,dy,span,trace:trace===true,
        ...(validSplit(split)?{split}:{})});
      if(timer===undefined)timer=window.setTimeout(flush,200);
    },
    close(){window.removeEventListener('pagehide',flush);flush();},
  };
}

export function readDevice(owner?:string):Device {
  if(!owner)return 'auto';
  try {
    const device=window.localStorage.getItem(owner+':input');
    if(device==='mouse'||device==='trackpad')return device;
  } catch { /* Storage is optional. */ }
  return 'auto';
}

export function saveDevice(owner:string|undefined,device:Device) {
  if(!owner)return;
  try {
    if(window.localStorage.getItem(owner))window.localStorage.setItem(owner+':input',device);
  } catch { /* Storage is optional. */ }
}

// A restored camera is a settled view, even on a newly mounted canvas.
// Paint its floor finishes immediately instead of waiting for an idle timer.
// Navigation always produces a new camera object when the user moves.
export function cameraPaintMode(camera:Camera,restored:Camera|undefined,moving:boolean,changing:boolean){
  if(moving)return 'interactive';
  return changing&&camera!==restored?'settling':'detail';
}
