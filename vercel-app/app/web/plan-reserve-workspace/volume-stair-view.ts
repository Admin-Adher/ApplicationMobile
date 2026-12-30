import {projectVolumes, type Inspection, type ProjectedFloor} from './volume-geometry';
import {zoomMax} from './volume-navigation';

type Frame=Pick<ProjectedFloor,'stairs'|'stairRuns'|'rise'|'stairFactor'>;

// Use the direction of travel from the displayed floor. The two sheets
// describe the same physical ascent but have opposite entry points.
export function stairArrow(floor:Frame,index:number,cutaway=false){
  const run=floor.stairRuns[index],quad=floor.stairs[index];
  if(!run?.ascent||quad?.length!==4)return;
  const [a,b,c,d]=quad;
  const sign=run.arrival?-run.ascent:run.ascent;
  const dx=(c.x+d.x-a.x-b.x)*sign/2,dy=(c.y+d.y-a.y-b.y)*sign/2;
  const h=floor.rise*floor.stairFactor*(run.arrival?-1:1);
  const len=Math.hypot(dx,dy);
  if(!(len>1) || !Number.isFinite(len+h))return;
  // The cutaway shows the complete slope. From above the exit can be
  // hidden behind the slab. Follow the actual opening in that case.
  const lifted=(!run.arrival||cutaway)&&dx*dx+dy*(dy-h)>.28*len*len;
  const vy=lifted?dy-h:dy;
  const span=Math.hypot(dx,vy);
  const x=(a.x+b.x+c.x+d.x)/4,y=(a.y+b.y+c.y+d.y)/4-(lifted?h/2:0);
  return {x,y,span,angle:Math.atan2(vy,dx)*180/Math.PI,down:!!run.arrival,
    estimated:!!run.inferred && !run.paired,steps:run.steps};
}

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
  const points=f.stairs[target.index],xs=points.map(p=>p.x),ys=points.map(p=>p.y);
  const w=Math.max(...xs)-Math.min(...xs),h=Math.max(...ys)-Math.min(...ys)+f.rise*1.52;
  const zoom=Math.max(1,Math.min(zoomMax,width*.82/Math.max(1,w),height*.82/Math.max(1,h)));
  return {...camera,zoom,yaw:yaw-yawOffset,elevation:camera.elevation-tiltOffset};
}
