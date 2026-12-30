import {projectVolumes, type Inspection} from './volume-geometry';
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
  const points=[...f.stairs[target.index],...f.stairRuns[target.index]?.exterior?.tail??[]],xs=points.map(p=>p.x),ys=points.map(p=>p.y);
  const w=Math.max(...xs)-Math.min(...xs),h=Math.max(...ys)-Math.min(...ys)+f.rise*1.52;
  const zoom=Math.max(1,Math.min(zoomMax,width*.82/Math.max(1,w),height*.82/Math.max(1,h)));
  return {...camera,zoom,yaw:yaw-yawOffset,elevation:camera.elevation-tiltOffset};
}
