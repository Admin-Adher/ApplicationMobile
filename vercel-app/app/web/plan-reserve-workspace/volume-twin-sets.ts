import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import {insideRoom,type VolumeLevel} from './volume-geometry';
import {roomFinish} from './volume-room-finish';
import {footCabinet} from './volume-bed-cabinet';

type SetOfBeds={owner:string;beds:Point[][];consoles?:Point[][]};
type Ink=(u:number,v:number)=>number;
type Pair={rows:number[];back:number;foot:number;score:number};
const {abs,min,max,round}=Math;
const pale=(d:number)=>d>=32&&d<=126;

// A dash must be light ink across two neighbouring lines. Check the
// intervening paper separately so solid joins and floor grids cannot pass.
function stroke(ink:Ink,u:number,v:number,gap=false){
  let hits=0;
  for(let i=-1;i<=1;i++){
    const a=ink(u,round(v)+i),b=ink(u+1,round(v)+i);
    if(gap?max(a,b)<28:pale(a)&&pale(b))hits++;
  }
  return hits>=2;
}

function scan(ink:Ink,start:number,end:number){
  const starts:number[]=[];
  for(let u=start;u<end;u++)for(let v=5;v<=13;v++)if(stroke(ink,u,v)&&[5,7,9].some(k=>stroke(ink,u,v+k,true)&&stroke(ink,u,v+2*k))){
    starts.push(u);
    break;
  }
  if(starts.length<4||starts.length>90)return;
  let best:Pair|undefined;
  const across:Ink=(v,u)=>ink(u,v);
  for(let pitch=10;pitch<=19;pitch+=.25)for(let first=5;first<=13;first++){
    // Seven paired dashes run from each head towards the foot. A room
    // caption may obscure the last few strokes on one side of a bed.
    const rails:{u:number;score:number}[]=[];
    for(const u of starts){
      if(!stroke(ink,u,first)||!stroke(ink,u,first+.5*pitch,true)||!stroke(ink,u,first+pitch))continue;
      let marks=0,gaps=0;
      for(let j=0;j<7;j++){
        if(stroke(ink,u,first+j*pitch))marks++;
        if(j<6&&stroke(ink,u,first+(j+.5)*pitch,true))gaps++;
      }
      if(marks>=5&&gaps>=2)rails.push({u,score:marks+gaps});
    }
    if(rails.length<4||rails.length>16)continue;
    for(const r of rails){
      const rows=[r.u];
      let score=r.score;
      for(const offset of [4.35,6.32,10.67]){
        const next=rails.filter(s=>abs((s.u-r.u)/pitch-offset)<.19).sort((a,b)=>b.score-a.score)[0];
        if(!next)break;
        rows.push(next.u);score+=next.score;
      }
      if(rows.length!==4||score<40||abs(rows[1]-rows[0]-rows[3]+rows[2])>2)continue;
      const back=first-round(.24*pitch);
      if(back<2||back>9)continue;
      // The short ends have their own five-dash pattern on the same
      // alignment. Require direct evidence for both, never infer a twin.
      for(let foot=round(first+6.04*pitch);foot<=first+6.4*pitch;foot++){
        let total=score,valid=true;
        for(const i of [0,2]){
          let marks=0,gaps=0,clear=0,wall=0;
          for(let j=0;j<5;j++){
            const t=rows[i]+(.2+j)*pitch;
            if(stroke(across,foot,t))marks++;
            if(j<4&&stroke(across,foot,t+.5*pitch,true))gaps++;
          }
          for(let j=0;j<17;j++){
            const u=round(rows[i]+(rows[i+1]-rows[i])*(j+.5)/17);
            if(ink(u,0)>146)wall++;
            for(let k=1;k<=15;k++)if(ink(u,round(back+(foot-back)*k/16))<28)clear++;
          }
          if(marks<3||gaps<2||wall<12||clear<161){valid=false;break;}
          total+=marks+gaps;
        }
        if(!valid)continue;
        if(best&&(abs(rows[0]-best.rows[0])>3||abs(foot-best.foot)>3))return;
        if(!best||total>best.score||total===best.score&&back<best.back)best={rows,back,foot,score:total};
      }
    }
  }
  return best;
}

const sign=(a:Point,b:Point,p:Point)=>(b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x);
const cuts=(q:Point[],a:Point,b:Point)=>q.length>2&&(insideRoom(a,q)||insideRoom(b,q))||q.some((c,i)=>{
  const d=q[(i+1)%q.length];
  return min(a.x,b.x)<=max(c.x,d.x)&&max(a.x,b.x)>=min(c.x,d.x)&&
    min(a.y,b.y)<=max(c.y,d.y)&&max(a.y,b.y)>=min(c.y,d.y)&&
    sign(a,b,c)*sign(a,b,d)<=0&&sign(c,d,a)*sign(c,d,b)<=0;
});
const touches=(q:Point[],p:Point[])=>p.length>0&&(insideRoom(q[0],p)||p.some((a,i)=>cuts(q,a,p[(i+1)%p.length])));

export function twinSets(sheet:SheetPixels,level:VolumeLevel):SetOfBeds[]{
  const {pixels,width:w,height:h}=sheet,walls=level.structuralWalls??[],floor=level.footprints??[];
  if(level.purpose==='ceiling'||!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<1||h<1||
    w*h!==pixels.length||!(abs(w*level.height/(h*level.width)-1)<.006)||max(w,h)>2400||
    !walls.length||walls.length>900||!floor.length||floor.length>128||level.rooms.length>400)return [];
  const rooms=level.rooms.filter(r=>r.kind==='room'&&r.polygon&&r.polygon.length>=3&&!r.axis&&!r.candidate&&
    !r.reference&&!r.inferred&&!r.learned);
  const fixed=[walls,level.openings,level.doors,level.passages,level.sliders,level.posts,level.jambs,
    level.rails,level.thresholds,level.halls,level.sideAccess,level.suiteAccess,level.slidingAccess,
    level.panelTracks,level.swingPairs].flatMap(a=>a??[]);
  const occupied=[level.beds,level.nightstands,level.benches,level.consoles,level.wardrobes,level.sofas,
    level.chairs,level.tables,level.loungers,level.sideTables,level.lowTables,level.armchairs,level.coffeeTables,
    level.stairs,level.baths,level.basins,level.toilets,level.bidets,level.decks,level.bayCabinets,
    level.serviceSinks,level.serviceCounters,level.serviceCabinets,level.insetCounters,level.bathSurrounds,
    level.caseworkLinings,level.headboardBackings,level.bedsideShelves,level.recycling,level.equipment,level.racks,
    level.squareTables,level.kitchens?.map(q=>q.top),level.fittings?.map(f=>f.ring)].flatMap(a=>a??[]);
  const sets:SetOfBeds[]=[];
  let budget=18000;
  for(const room of rooms){
    if(roomFinish(room.label)!=='bedroom'||!insideRoom(room,room.polygon!)||
       level.beds?.some(q=>q.some(p=>insideRoom(p,room.polygon!))))continue;
    const matches:SetOfBeds[]=[];
    for(const {a,b} of walls){
      const dx=abs(b.x-a.x)<1e-7?0:Math.sign(b.x-a.x),dy=abs(b.y-a.y)<1e-7?0:Math.sign(b.y-a.y);
      if(abs(dx)+abs(dy)!==1)continue;
      const length=abs(b.x-a.x)*w/100+abs(b.y-a.y)*h/100;
      if(!(length>105&&length<800))continue;
      const depth=((room.y-a.y)*dx*h-(room.x-a.x)*dy*w)/100;
      if(abs(depth)<18||abs(depth)>195)continue;
      const dir=Math.sign(depth),u=dir*dx,v=dir*dy,origin=dir>0?a:b;
      const x=Math.floor(origin.x*w/100)+.5,y=Math.floor(origin.y*h/100)+.5;
      const anchor=(room.x*w/100-x)*u+(room.y*h/100-y)*v;
      if(anchor<0||anchor>length)continue;
      const low=max(0,round(anchor)-185),high=min(Math.floor(length),round(anchor)+185);
      budget-=high-low;
      if(budget<0)return [];
      const ink:Ink=(i,j)=>{
        const col=Math.floor(x+i*u-j*v),row=Math.floor(y+i*v+j*u);
        if(col<0||row<0||col>=w||row>=h)return 0;
        const c=pixels[row*w+col];
        return 255-((c&255)+(c>>>8&255)+(c>>>16&255))/3;
      };
      const pair=scan(ink,low,high);
      if(!pair)continue;
      const at=(i:number,j:number)=>({x:(x+i*u-j*v)*100/w,y:(y+i*v+j*u)*100/h});
      const {rows,back,foot}=pair;
      const beds=[0,2].map(i=>[at(rows[i]+.5,back),at(rows[i+1]+.5,back),
        at(rows[i+1]+.5,foot+.5),at(rows[i]+.5,foot+.5)]);
      const allowed=(q:Point[])=>q.every(p=>floor.reduce((inside,r)=>inside!==insideRoom(p,r),false))&&
        !floor.some(r=>r.some((a,i)=>cuts(q,a,r[(i+1)%r.length])))&&
        !fixed.some(l=>cuts(q,l.a,l.b))&&!occupied.some(p=>touches(q,p))&&
        !rooms.some(r=>r!==room&&touches(q,r.polygon!));
      // Annotation contours sometimes stop at an overlaid dimension.
      // Both centres must still be in the same room, with clear sight
      // to the label. Never change the contour or synthesize nightstands.
      if(!beds.every((q,i)=>{
        const mid=at((rows[2*i]+rows[2*i+1]+1)/2,(back+foot+.5)/2);
        return insideRoom(mid,room.polygon!)&&allowed(q)&&!fixed.some(l=>cuts([room,mid],l.a,l.b));
      }))continue;
      const [first,second]=beds;
      const cabinet=footCabinet(sheet,[first[0],second[1],second[2],first[3]]);
      const consoles=cabinet&&allowed(cabinet)&&!beds.some(q=>touches(q,cabinet))&&
        !fixed.some(l=>cuts([room,{x:(cabinet[2].x+cabinet[3].x)/2,y:(cabinet[2].y+cabinet[3].y)/2}],l.a,l.b))
        ?[cabinet]:[];
      matches.push({owner:room.id,beds,consoles});
    }
    if(matches.length!==1)continue;
    sets.push(matches[0]);
    occupied.push(...matches[0].beds,...matches[0].consoles??[]);
  }
  return sets;
}

