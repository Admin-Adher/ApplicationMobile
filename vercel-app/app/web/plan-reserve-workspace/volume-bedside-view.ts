import {projectVolumes,type Inspection} from './volume-geometry';
import {bedsideUnits,bedsideRise} from './volume-bedside-mesh';
import {zoomMax} from './volume-navigation';

// The long axis of a bed runs from the headboard towards the foot.
// Show the complete bed, including the raised headboard and the skirt.
export function bedCamera(floors:Parameters<typeof projectVolumes>[0],target:Inspection,width:number,height:number,
  calibrated:boolean,yawOffset:number,tiltOffset:number){
  const ring=floors.find(f=>f.id===target.id)?.beds[target.index];
  if(target.kind!=='beds'||ring?.length!==4||!(width>0&&height>0))return;
  const [a,,,d]=ring;
  const yaw=Math.atan2(d.x-a.x,d.y-a.y)*180/Math.PI-19;
  const camera={yaw,elevation:39,zoom:1,dx:0,dy:0};
  const floor=projectVolumes(floors,camera,width,height,target.id,calibrated,false,target).find(f=>f.active);
  if(!floor)return;
  const q=floor.beds[target.index];
  if(!q)return;
  const xs=q.map(p=>p.x-width/2),ys=q.map(p=>p.y-height/2);
  const head=floor.elevation?floor.elevation.headboard*floor.rise/floor.elevation.ceiling:.48*(floor.furnitureRise??floor.rise);
  const left=Math.min(...xs),right=Math.max(...xs),top=Math.min(...ys)-head,bottom=Math.max(...ys);
  const clear=Math.min(height*.21,84);
  const zoom=Math.max(1,Math.min(zoomMax,width*.78/Math.max(1,right-left),
    (height-clear)*.78/Math.max(1,bottom-top)));
  return {yaw:yaw-yawOffset,elevation:camera.elevation-tiltOffset,zoom,
    dx:-(left+right)*zoom/2,dy:clear/2-(top+bottom)*zoom/2};
}

// View a cabinet from its opening side, angled slightly away from the
// mattress so that the bed does not hide the two drawer pulls.
export function bedsideCamera(floors:Parameters<typeof projectVolumes>[0],target:Inspection,width:number,height:number,
  calibrated:boolean,yawOffset:number,tiltOffset:number){
  if(target.kind!=='nightstands'||!(width>0&&height>0))return;
  const source=floors.find(f=>f.id===target.id);
  if(!source?.nightstands[target.index])return;
  const unit=bedsideUnits(source.nightstands,source.bedsideShelves)[target.index];
  if(!unit)return;
  const {ring:[a,b,,d],drawer,span}=unit;
  const x=a.x-d.x,y=a.y-d.y;
  if(!(Math.hypot(x,y)>0))return;
  const side=Math.sign(((b.x-a.x)*y-(b.y-a.y)*x)*(drawer-.5));
  const yaw=Math.atan2(x,y)*180/Math.PI-(span===1?10:side*12);
  const camera={yaw,elevation:span===1?44:32,zoom:1,dx:0,dy:0};
  const floor=projectVolumes(floors,camera,width,height,target.id,calibrated,false,target).find(f=>f.active);
  if(!floor)return;
  const q=bedsideUnits(floor.nightstands,floor.bedsideShelves)[target.index]?.ring;
  if(!q)return;
  const xs=q.map(p=>p.x-width/2),ys=q.map(p=>p.y-height/2);
  const left=Math.min(...xs),right=Math.max(...xs),top=Math.min(...ys)-bedsideRise(floor),bottom=Math.max(...ys);
  const clear=Math.min(height*.21,84);
  const zoom=Math.max(1,Math.min(zoomMax,width*.72/Math.max(1,right-left),
    (height-clear)*.51/Math.max(1,bottom-top)));
  return {yaw:yaw-yawOffset,elevation:camera.elevation-tiltOffset,zoom,
    dx:-(left+right)*zoom/2,dy:clear/2-(top+bottom)*zoom/2};
}
