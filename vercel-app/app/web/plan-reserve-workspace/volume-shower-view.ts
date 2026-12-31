import {projectVolumes,type Inspection} from './volume-geometry';
import {defaultCeiling} from './volume-heights';
import {zoomMax} from './volume-navigation';

// Inspect from inside, looking towards the controls. Centre both the
// floor and the top of the riser below the inspection toolbar.
export function showerCamera(floors:Parameters<typeof projectVolumes>[0],target:Inspection,width:number,height:number,
  calibrated:boolean,yawOffset:number,tiltOffset:number){
  const symbol=floors.find(f=>f.id===target.id)?.fittings[target.index];
  if(target.kind!=='fittings'||symbol?.kind!=='shower'||!(width>0&&height>0))return;
  const [a,b]=symbol.ring;
  const yaw=26-Math.atan2(b.y-a.y,b.x-a.x)*180/Math.PI;
  const camera={yaw,elevation:38,zoom:1,dx:0,dy:0};
  const floor=projectVolumes(floors,camera,width,height,target.id,calibrated,false,target).find(f=>f.active);
  const fitting=floor?.fittings[target.index];
  if(!floor||!fitting)return;
  const q=fitting.showerFloor??fitting.ring;
  const x=q.map(p=>p.x-width/2),y=q.map(p=>p.y-height/2);
  const rise=Math.min(.975*floor.rise,2.16*(floor.nominalRise??floor.rise)/defaultCeiling);
  const left=Math.min(...x),right=Math.max(...x),top=Math.min(...y)-rise,bottom=Math.max(...y);
  const clear=Math.min(height*.21,84);
  const zoom=Math.max(1,Math.min(zoomMax,width*.84/Math.max(1,right-left),
    (height-clear)*.84/Math.max(1,bottom-top)));
  return {yaw:yaw-yawOffset,elevation:camera.elevation-tiltOffset,zoom,
    dx:-(left+right)*zoom/2,dy:clear/2-(top+bottom)*zoom/2};
}
