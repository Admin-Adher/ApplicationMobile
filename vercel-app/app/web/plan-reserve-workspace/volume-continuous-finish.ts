import type {PlanAnalysis, Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import {roomFinish} from './volume-room-finish';

// Only called after two opposed slider tracks and both jambs have been
// confirmed. Printed floor references supersede the generic room swatches,
// without merging rooms or changing their labels, pins or wall geometry.
export function continuousFinish(level:VolumeLevel,lines:PlanAnalysis['lines']|undefined):VolumeLevel {
  if(!lines?.length||lines.length>12000||level.measuredFloors||level.sliders?.length!==2||
    level.terracePools?.length!==1||level.kitchens?.length!==1||!level.footprints?.length)return level;
  const [a,b]=level.sliders;
  const x=a.a.x,r=a.b.x,top=a.a.y,end=b.a.y;
  if(!(x>0&&r<100&&x<r&&top>0&&top<end&&end<100&&a.b.y===top&&b.b.y===end&&
    b.a.x===x&&b.b.x===r))return level;
  const front=level.rails?.filter(t=>t.a.x===x&&t.b.x===r&&t.a.y===t.b.y&&t.a.y>end&&t.a.y<100);
  if(front?.length!==1||!level.terracePools[0].every(p=>p.x>x&&p.x<r&&p.y>end&&p.y<front[0].a.y))return level;
  const rim=front[0].a.y;
  const rooms=level.rooms.filter(p=>p.kind==='room'&&p.x>x&&p.x<r&&p.y>top&&p.y<rim);
  if((rooms.length!==3&&rooms.length!==4)||rooms.some(p=>p.confirmed||p.candidate||p.inferred||p.learned||p.reference))return level;
  const [kitchen,lounge,deck,basin]=rooms.sort((p,q)=>p.y-q.y);
  // A registered outline can turn an unbounded pool label into a fourth
  // room. It must describe the same measured basin, never an extra room
  // on the deck. Keep the outline for picking and for the water renderer.
  if(basin){
    const pool=level.terracePools[0];
    if(pool.length!==4||!basin.polygon||basin.polygon.length!==4||
      !/^PISCINA(?:\s+[A-Z]{0,2}\d{1,5}[A-Z]?)?$/i.test(basin.label.trim()))return level;
    const xs=pool.map(p=>p.x),ys=pool.map(p=>p.y);
    const left=Math.min(...xs),right=Math.max(...xs),near=Math.min(...ys),far=Math.max(...ys);
    if(!(deck.y<near&&left<basin.x&&basin.x<right&&near<basin.y&&basin.y<far)||
      !pool.every(p=>basin.polygon!.some(q=>Math.abs(p.x-q.x)<(right-left)*.05&&
        Math.abs(p.y-q.y)<(far-near)*.1)))return level;
  }
  if(roomFinish(kitchen.label)!=='kitchen'||roomFinish(lounge.label)!=='living'||
    !/^TERRAZA[ /]/i.test(deck.label)||!(lounge.y<end&&deck.y>end)||
    !level.kitchens[0].top.every(p=>p.y>kitchen.y&&p.y<lounge.y&&p.x>x&&p.x<r))return level;
  const labels=lines.filter(([u,v,label])=>u>x&&u<r&&v>top&&v<rim&&/^FL[0-9]{1,4}$/.test(label));
  function tag(room:typeof kitchen){
    const hits=labels.filter(([u,v])=>Math.abs(u-room.x)<(r-x)/3&&v>room.y&&v-room.y<(end-top)/9);
    return hits.length===1?hits[0][2]:undefined;
  }
  if(!tag(kitchen)||tag(kitchen)!==tag(lounge)||!tag(deck)||tag(deck)===tag(lounge))return level;
  // Do not paint across a partition or an internal room divider.
  if(level.structuralWalls?.some(({a,b})=>Math.abs(a.x-b.x)>(r-x)*.35&&
    Math.min(a.x,b.x)<r&&Math.max(a.x,b.x)>x&&a.y>top&&a.y<end))return level;
  const box=(y:number,h:number):Point[]=>[{x,y},{x:r,y},{x:r,y:h},{x,y:h}];
  return {...level,measuredFloors:{outline:box(top,rim),patches:[
    {finish:'living',points:box(top,end),printed:true},
    {finish:'terrace',points:box(end,rim),printed:true},
  ]}};
}
