import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanAnalysis,Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';

const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
const dot=(p:Point,q:Point)=>p.x*q.x+p.y*q.y;
const sub=(p:Point,q:Point)=>({x:p.x-q.x,y:p.y-q.y});

// A grid line and section bubble can enclose a false strip beside an
// exterior landing. Require the printed reference pair, the projection
// around it, an uninterrupted crossbar and the actual stair tread pattern.
// All measurements are in the local frame of the adjacent facade.
export function landingEdge(sheet:SheetPixels,level:VolumeLevel,lines:PlanAnalysis['lines']):VolumeLevel {
  const {width:w,height:h,pixels}=sheet,{structuralWalls:walls,footprints:rings}=level;
  if(level.purpose||level.cover||!rings?.length||!walls?.length||!lines?.length||
    walls.length>512||rings.length>96||lines.length>4000||!Number.isInteger(w)||!Number.isInteger(h)||
    Math.min(w,h)<200||Math.max(w,h)>2400||w*h>4e6||pixels.length!==w*h||
    rings.some(r=>r.length<3||r.length>512||!r.every(valid))||rings.reduce((n,r)=>n+r.length,0)>4096)return level;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const locations=(re:RegExp)=>lines.filter(([x,y,t])=>valid({x,y})&&t?.length<32&&re.test(t))
    .map(([x,y])=>px({x,y}));
  const refs=locations(/^\d{1,3}[.-][A-Z]\d{1,3}[.-]\d{1,3}$/i),nums=locations(/^\d{1,3}$/);
  if(!refs.length||!nums.length||refs.length>80||nums.length>600)return level;
  const markers=refs.flatMap(r=>nums.flatMap(p=>{
    const d=Math.hypot(r.x-p.x,r.y-p.y);
    return d>=7&&d<=17?[{x:(r.x+p.x)/2,y:(r.y+p.y)/2}]:[];
  }));
  const barriers=[...level.rails??[],...level.doors??[],...level.openings??[],...level.passages??[],
    ...level.thresholds??[],...level.sideAccess??[],...level.suiteAccess??[],...level.slidingAccess??[],
    ...level.halls??[],...level.jambs??[],...level.posts??[],...level.panelTracks??[],...level.swingPairs??[],
    ...level.sliders??[]];
  const objects=[...level.stairs??[],...level.beds??[],...level.baths??[],...level.basins??[],
    ...level.toilets??[],...level.bidets??[],...level.sofas??[],...level.wardrobes??[],...level.decks??[],
    ...level.nightstands??[],...level.chairs??[],...level.tables??[],...level.armchairs??[],
    ...level.consoles??[],...level.fittings?.map(f=>f.ring)??[]];
  if(!markers.length||markers.length>80||barriers.length>512||objects.length>600||
    [...walls,...barriers].some(l=>!valid(l.a)||!valid(l.b))||
    objects.some(r=>r.length<3||r.length>8||!r.every(valid)))return level;
  let budget=60;
  for(const wall of walls){
    const a=px(wall.a),v=sub(px(wall.b),a),len=Math.hypot(v.x,v.y);
    if(len<100)continue;
    const axis={x:v.x/len,y:v.y/len},normal={x:-axis.y,y:axis.x};
    for(const mark of markers){
      const offset=dot(sub(mark,a),normal),m=Math.abs(offset),t=dot(sub(mark,a),axis);
      if(m<27||m>68||t<32||t>len-32)continue;
      for(const sign of [1,-1]){
        if(--budget<0)return level;
        const out=Math.sign(offset),local=(p:Point)=>{
          const d=sub(px(p),a);
          return {x:dot(d,normal)*out,y:(dot(d,axis)-t)*sign};
        };
        const frame=(x:number,y:number)=>({
          x:a.x+axis.x*(t+sign*y)+normal.x*x*out,y:a.y+axis.y*(t+sign*y)+normal.y*x*out});
        const point=(x:number,y:number)=>{const p=frame(x,y);return {x:p.x*100/w,y:p.y*100/h};};
        const ink=(x:number,y:number)=>{
          const p=frame(x,y),u=Math.floor(p.x),v=Math.floor(p.y);
          if(u<0||u>=w||v<0||v>=h)return 255;
          const k=pixels[v*w+u];
          return ((k&255)+(k>>>8&255)+(k>>>16&255))/3;
        };
        const pairs=walls.flatMap(edge=>{
          const p=local(edge.a),q=local(edge.b),x=(p.x+q.x)/2,y=Math.min(p.y,q.y),end=Math.max(p.y,q.y);
          return Math.abs(p.x-q.x)<1.5&&x-m>18&&x-m<42&&y< -115&&y> -300&&end< -95&&
            end-y>=42&&end-y<=110?[{edge,x,y,end}]:[];
        });
        if(pairs.length!==1)continue;
        const {edge,x:outer,y:top,end}=pairs[0];
        const conflict=(points:Point[])=>{
          const q=points.map(local),x=q.map(p=>p.x),y=q.map(p=>p.y);
          return Math.min(...x)<outer+2&&Math.max(...x)>8&&Math.min(...y)<24&&Math.max(...y)>top-6;
        };
        if([...barriers,...walls].some(l=>l!==edge&&conflict([l.a,l.b]))||objects.some(conflict))continue;
        // Count only the supported flight. The second flight can have a
        // different angle and its slope and approach must remain unknown.
        const first=m+2,last=outer-2;
        const rows:number[]=[];
        for(let y=Math.ceil(top);y<end;y++){
          let dark=0;
          for(let x=first;x<last;x++)if(ink(x,y)<170)dark++;
          if(dark<(last-first)*.8)continue;
          if(!rows.length||y-rows[rows.length-1]>3)rows.push(y);
        }
        const steps=rows.length-1,start=rows[0],stop=rows[steps],pitch=(stop-start)/steps;
        if(steps<6||steps>18||pitch<4||pitch>10||rows.some((y,i)=>Math.abs(y-start-i*pitch)>1.35))continue;
        // Match the two ends of the false return on a single exterior ring.
        // Leave the preceding landing, adjacent recesses and holes intact.
        for(const [index,ring] of rings.entries()){
          const q=ring.map(local);
          const hit=(p:Point)=>q.reduce((yes,b,i)=>{
            const a=q[(i+q.length-1)%q.length];
            return yes!==((a.y>p.y)!==(b.y>p.y)&&a.x+(b.x-a.x)*(p.y-a.y)/(b.y-a.y)>p.x);
          },false);
          if(!hit({x:m*.53,y:-27})||!hit({x:m*.53,y:end+8})||hit({x:m*.53,y:32})||
            rings.some((r,i)=>i!==index&&conflict(r)))continue;
          for(const dir of [1,-1]){
            const at=(i:number)=>q[(i+q.length)%q.length];
            const head=q.findIndex((p,i)=>p.x>=0&&p.x<=7&&Math.abs(p.y)<10&&
              at(i+dir).x>p.x+2&&at(i-dir).y>p.y+2);
            if(head<0)continue;
            let size=1,far=0;
            while(size<Math.min(96,q.length-3)){
              const p=at(head+dir*size),n=at(head+dir*(size+1));
              if(p.x<q[head].x||p.x>outer+1||p.y<end+8||p.y>25)break;
              far=Math.max(far,p.x);
              if(Math.abs(p.x-m)<5&&p.y< -40&&n.x>p.x+9&&Math.abs(n.y-p.y)<2)break;
              size++;
            }
            const base=q[head],corner=at(head+dir*size),next=at(head+dir*(size+1));
            if(size<7||size>=Math.min(96,q.length-3)||far<m+9||Math.abs(corner.x-m)>5||
              corner.y>=-40||corner.y<end+8||next.x<=corner.x+9||Math.abs(next.y-corner.y)>2)continue;
            let solid=true,empty=0,count=0;
            for(let x=base.x+2;x<outer-2;x++)
              if(Math.min(ink(x,corner.y-1),ink(x,corner.y),ink(x,corner.y+1))>165)solid=false;
            for(let y=corner.y+2;y<base.y-2;y++){
              let dark=255;
              for(let d=-5;d<=1;d++)dark=Math.min(dark,ink(base.x+d,y));
              if(dark>140)solid=false;
              for(let x=base.x+10;x<m-5;x++){count++;if(ink(x,y)>214)empty++;}
            }
            if(!solid||empty<count*.82)continue;
            const pivot=point(base.x,corner.y);
            if(!valid(pivot))continue;
            const from=dir>0?head:(head-size+q.length)%q.length;
            const kept=Array.from({length:q.length-size+1},(_,i)=>ring[(from+size+i)%q.length]);
            const newRing=[...kept,pivot];
            const stairs=[...level.stairs??[]],runs=[...level.stairRuns??[]];
            const flight=[point(first,start),point(last,start),point(last,stop),point(first,stop)];
            if(stairs.length!==runs.length||stairs.length>=100||!flight.every(p=>valid(p)&&hit(local(p))))continue;
            return {...level,footprints:rings.map((r,i)=>index===i?newRing:r),
              structuralWalls:walls.filter(w=>w!==edge),rails:[...level.rails??[],edge],
              stairs:[...stairs,flight],stairRuns:[...runs,{steps}]};
          }
        }
      }
    }
  }
  return level;
}
