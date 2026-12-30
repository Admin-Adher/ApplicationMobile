import type { Camera, ProjectedFloor } from './volume-geometry';

type XY = { x:number; y:number };
export type Device = 'auto'|'mouse'|'trackpad';
type Wheel = Pick<WheelEvent,'ctrlKey'|'metaKey'|'shiftKey'|'deltaX'|'deltaY'|'deltaMode'|'timeStamp'>;
export type ScrollBurst = { action:'pan'|'zoom'; time:number };

const clamp=(v:number,lo:number,hi:number)=>Math.max(lo,Math.min(v,hi));
export const zoomMin = .48;
export const zoomMax = 16;

// Coordinates are CSS pixels from the middle of the viewport, including
// when the PDF divider is moved. Clamp the scale before deriving translation.
export function zoomAt(c:Camera, factor:number, at:XY={x:0,y:0}, dest:XY=at):Camera {
  if(!Number.isFinite(factor) || factor<=0)return c;
  const zoom=clamp(c.zoom*factor,zoomMin,zoomMax);
  if(zoom===c.zoom && at.x===dest.x && at.y===dest.y)return c;
  const ratio=zoom/c.zoom;
  return {...c,zoom,dx:dest.x+(c.dx-at.x)*ratio,dy:dest.y+(c.dy-at.y)*ratio};
}

export function pinch(a:XY,b:XY) {
  return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,distance:Math.max(4,Math.hypot(a.x-b.x,a.y-b.y))};
}

export function wheelGesture(e:Wheel,device:Device,previous?:ScrollBurst) {
  const {deltaMode:mode,deltaX:x,deltaY:y,timeStamp:time}=e;
  // A mouse notch may arrive as many tiny pixel deltas. Use direction,
  // never amplitude, to separate vertical zoom from a two-axis swipe.
  // Keep the pan through the vertical tail of an inertial diagonal gesture.
  const pinch=e.ctrlKey||e.metaKey;
  const continuing=previous && time>=previous.time && time-previous.time<180;
  const swipe=device==='trackpad' || (device==='auto' && (x!==0 || (continuing && previous.action==='pan')));
  const action=pinch?'zoom':e.shiftKey||swipe?'pan':'zoom';
  const unit=mode===1?32:mode===2?160:1;
  const burst:ScrollBurst|undefined=pinch||e.shiftKey?undefined:{time,action};
  if(action==='pan'){
    return {burst,dx:-(x || (e.shiftKey?y:0))*unit,dy:e.shiftKey&&!x?0:-y*unit,factor:1};
  }
  const rate=pinch && mode===0 ? .01 : .0022;
  return {burst,dx:0,dy:0,factor:Math.exp(clamp(-y*unit*rate,-.45,.45))};
}

// Leave a strip of the building within reach even after an inertial flick.
// Derive bounds from the actual projected floors, including long thin plans.
export function cameraLimits(scene:ProjectedFloor[],c:Camera,w:number,h:number) {
  const left=Math.min(...scene.map(f=>f.edge.left));
  const right=Math.max(...scene.map(f=>f.edge.right));
  const top=Math.min(...scene.map(f=>f.edge.top-f.rise));
  const bottom=Math.max(...scene.map(f=>f.edge.bottom));
  return (next:Camera)=>{
    if(!scene.length || w<=0 || h<=0)return next;
    const k=next.zoom/c.zoom;
    function axis(p:number,span:number,old:number,lo:number,hi:number) {
      const strip=Math.min(72,span*.24,(hi-lo)*k*.5);
      const center=span*.5+old;
      return clamp(p,strip-span/2-(hi-center)*k,span/2-strip-(lo-center)*k);
    }
    const dx=axis(next.dx,w,c.dx,left,right), dy=axis(next.dy,h,c.dy,top,bottom);
    return dx===next.dx&&dy===next.dy?next:{...next,dx,dy};
  };
}

// Projected bounding boxes can overlap the viewport even when a rotated
// slab is completely outside it. Check only a settled frame. A single
// centre row is enough in the common case. Otherwise check in
// strips to avoid duplicating a high-resolution canvas in memory.
export function hasModelInk(canvas:HTMLCanvasElement) {
  const {width,height}=canvas;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  if(!ctx || !width || !height || ctx.isContextLost?.())return false;
  const row=ctx.getImageData(0,height>>1,width,1).data;
  for(let i=3;i<row.length;i+=4)if(row[i])return true;
  for(let y=0;y<height;y+=128){
    const data=ctx.getImageData(0,y,width,Math.min(128,height-y)).data;
    for(let i=3;i<data.length;i+=4)if(data[i])return true;
  }
  return false;
}

// Keep zoom and orbit. Bring the nearest real perimeter into reach
// rather than aiming at the empty centre between separate buildings.
export function recoverPan(scene:ProjectedFloor[],camera:Camera,w:number,h:number):Camera|undefined {
  let best=Infinity, nearest:XY|undefined;
  for(const floor of scene){
    const paths=floor.footprints.length?floor.footprints:floor.rooms.map(r=>r.points);
    for(const ring of paths)for(let i=0;i<ring.length;i++){
      const a=ring[i], b=ring[(i+1)%ring.length], x=b.x-a.x, y=b.y-a.y;
      const t=clamp(((w/2-a.x)*x+(h/2-a.y)*y)/(x*x+y*y||1),0,1);
      const px=a.x+x*t, py=a.y+y*t, distance=(px-w/2)**2+(py-h/2)**2;
      if(distance<best){best=distance;nearest={x:px,y:py};}
    }
  }
  if(!nearest || w<=0 || h<=0)return;
  const shift=(v:number,span:number)=>{
    const inset=Math.min(72,span*.24);
    return clamp(v,inset,span-inset)-v;
  };
  const dx=shift(nearest.x,w),dy=shift(nearest.y,h);
  if(Math.abs(dx)+Math.abs(dy)>.5)return {...camera,dx:camera.dx+dx,dy:camera.dy+dy};
}
