import {projectVolumes, type Inspection} from './volume-geometry';
import {defaultCeiling} from './volume-heights';
import {zoomMax} from './volume-navigation';

export function stairCamera(floors:Parameters<typeof projectVolumes>[0],target:Inspection,width:number,height:number,
  calibrated:boolean,yawOffset:number,tiltOffset:number){
  const floor=floors.find(f=>f.id===target.id);
  const q=floor?.stairs[target.index],run=floor?.stairRuns[target.index];
  if(!q||!run?.ascent||!(width>0&&height>0))return;
  const angle=Math.atan2(q[3].y-q[0].y,q[3].x-q[0].x)*180/Math.PI;
  // View the nosings across the flight, slightly from below its upper
  // landing. The opposite flight keeps its opposite horizontal bearing.
  const yaw=(run.ascent>0?-26:26)-angle;
  const camera={yaw,elevation:34,dx:0,dy:0,zoom:1};
  const f=projectVolumes(floors,camera,width,height,target.id,calibrated,false,target).find(item=>item.active);
  if(!f)return;
  const outside=f.stairRuns[target.index]?.exterior;
  const points=[...f.stairs[target.index],...outside?.tail??[]];
  const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
  let w=Math.max(...xs)-Math.min(...xs),h=Math.max(...ys)-Math.min(...ys)+f.rise*1.52;
  if(outside?.visibleFraction){
    // A cut plane leaves just part of the climb. Frame that section
    // around its mid-rise pivot, leaving room for the rails and a turn.
    // The approach is hidden during inspection.
    const rise=f.rise*outside.visibleFraction;
    // Same rail height as lightBuffer.stair, based on the full floor.
    const rail=Math.min(.32*(f.nominalRise??f.rise)/defaultCeiling,.36*f.rise);
    const radius=Math.max(...points.map(p=>Math.hypot(
      p.x-width/2,(p.y-height/2-rise/2)/Math.sin(f.tilt))));
    w=2*radius;
    h=2*Math.hypot(radius,(rise/2+rail)/Math.cos(f.tilt));
  }
  const fill=outside?.visibleFraction ? .8 : .82;
  const zoom=Math.max(1,Math.min(zoomMax,width*fill/Math.max(1,w),height*fill/Math.max(1,h)));
  return {...camera,zoom,yaw:yaw-yawOffset,elevation:camera.elevation-tiltOffset};
}
