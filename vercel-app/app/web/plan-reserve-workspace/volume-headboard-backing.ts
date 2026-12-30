import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import { insideRoom, type VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
const ends=(l:WallTrace)=>[l.a,l.b];
const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
const range=(q:Point[],f:(p:Point)=>number)=>[Math.min(...q.map(f)),Math.max(...q.map(f))];

// Keep the dimensions and position of every bed and bedside table. Where
// the print confirms a continuous backing, fit a low panel between their
// rear edges and the wall axis. Never use a free-standing sofa as a cue.
export function headboardBacking(sheet:SheetPixels,level:VolumeLevel):Point[][]{
  const {pixels,width:w,height:h}=sheet,s=Math.max(w,h)/2000;
  const {beds=[],nightstands=[],structuralWalls:walls=[],footprints:rings=[],posts=[]}=level;
  if(!(s>=.75&&s<=1.2&&w>0&&h>0&&pixels.length===w*h)||!walls.length||walls.length>512||
     !beds.length||beds.length>64||nightstands.length>100||posts.length>200||
     !rings.length||rings.reduce((n,r)=>n+r.length,0)>4096||rings.some(r=>r.length<3||!r.every(valid)))return [];
  const barriers=[level.sliders,level.doors,level.passages,level.halls,level.slidingAccess,
    level.sideAccess,level.suiteAccess,level.openings,level.jambs,level.rails,level.thresholds,
    level.panelTracks,level.swingPairs].flatMap(a=>a??[]);
  const obstacles=[level.stairs,level.decks,level.baths,level.basins,level.toilets,level.bidets,
    level.wardrobes,level.consoles,level.bayCabinets,level.benches,level.sofas,level.armchairs,
    level.tables,level.sideTables,level.lowTables,level.coffeeTables,level.chairs,level.loungers,
    level.insetCounters,level.serviceCabinets,
    level.serviceCounters,level.serviceSinks].flatMap(a=>a??[]);
  if(barriers.length>768||obstacles.length>640||
    [...walls,...posts,...barriers].some(l=>!valid(l.a)||!valid(l.b))||
    [...beds,...nightstands,...obstacles].some(q=>q.length!==4||!q.every(valid)))return [];
  const px=(p:Point)=>({x:p.x*w/100/s,y:p.y*h/100/s});
  const result:Point[][]=[];
  for(const bed of beds){
    const [a,b,,d]=bed.map(px),width=Math.hypot(b.x-a.x,b.y-a.y);
    if(width<25||width>56)continue;
    const u=(b.x-a.x)/width,v=(b.y-a.y)/width,hand=Math.sign((a.y-d.y)*u-(a.x-d.x)*v);
    if(!hand)continue;
    const x=(p:Point)=>(px(p).x-a.x)*u+(px(p).y-a.y)*v;
    const y=(p:Point)=>((px(p).y-a.y)*u-(px(p).x-a.x)*v)*hand;
    const at=(t:number,z:number)=>({x:(a.x+t*u-z*v*hand)*s,y:(a.y+t*v+z*u*hand)*s});
    const point=(t:number,z:number)=>{const p=at(t,z);return {x:p.x*100/w,y:p.y*100/h};};
    const bounds=(q:Point[])=>range(q,x);
    const gap=(q:Point[],r:Point[])=>{
      const [l,h]=bounds(q),[m,n]=bounds(r);
      return Math.max(l-n,m-h);
    };
    const aligned=([p,q,r,t]:Point[],min:number,max:number,skew=.8)=>
      Math.max(Math.abs(y(p)),Math.abs(y(q)))<1.6&&Math.abs(y(p)-y(q))<skew&&
      Math.abs(x(p)-x(t))<1.5&&Math.abs(x(q)-x(r))<1.5&&
      [y(p)-y(t),y(q)-y(r)].every(d=>d>=min&&d<=max);
    if(!aligned(bed,34,56))continue;
    // Twins can share a single table. Choose one group from the two
    // parallel heads, even when the input order is reversed.
    const mates=beds.filter(q=>q!==bed&&aligned(q,34,56)&&gap(bed,q)>2&&gap(bed,q)<31&&
      Math.abs(Math.abs(x(q[1])-x(q[0]))-width)<4);
    if(mates.length>1||mates.some(q=>beds.indexOf(q)<beds.indexOf(bed)))continue;
    const group=[bed,...mates];
    const tables=nightstands.filter(q=>aligned(q,5,13)&&
      Math.abs(x(q[1])-x(q[0]))>=7&&Math.abs(x(q[1])-x(q[0]))<=35&&
      group.some(b=>gap(b,q)>-.5&&gap(b,q)<7));
    if(!tables.length||tables.length>group.length+1)continue;
    const rear=[...group,...tables].flatMap(q=>q.slice(0,2));
    const [lo,hi]=bounds(rear),[front,farthest]=range(rear,y);
    if(hi-lo>140||farthest-front>1.6)continue;
    const [left,right]=bounds(group.flat());
    const matches=walls.flatMap(wall=>{
      const [l,r]=bounds(ends(wall)),slope=(y(wall.b)-y(wall.a))/(x(wall.b)-x(wall.a));
      if(!(l<left+1&&r>right-1&&Math.abs(slope)<.04))return [];
      const back=(t:number)=>y(wall.a)+(t-x(wall.a))*slope;
      if([lo,hi].some(t=>back(t)-farthest<2.1||back(t)-front>16))return [];
      return [{wall,l,r,back}];
    }).sort((a,b)=>a.back(0)-b.back(0));
    if(!matches.length)continue;
    const {wall,l,r,back}=matches[0];
    // A verified post may finish a wall directly behind the end table.
    const supported=(t:number)=>{
      if(t>=l-1&&t<=r+1)return true;
      const end=t<l?l:r;
      return Math.abs(t-end)<13&&posts.some(p=>ends(p).every(q=>
        Math.abs(x(q)-t)<7&&Math.abs(x(q)-end)<7&&y(q)>=back(x(q))-.9)&&
        Math.min(...ends(p).map(q=>Math.abs(y(q)-back(x(q)))))<1&&Math.abs(y(p.a)-y(p.b))>5);
    };
    if(!supported(lo)||!supported(hi))continue;
    const fit=(lo:number,hi:number,seat?:Point[])=>{
      const inBand=(q:Point[],margin:number)=>{
        const [start,end]=bounds(q);
        if(end<=lo-margin||start>=hi+margin)return false;
        if(q.length!==2)return q.some(p=>y(p)>front-margin)&&q.some(p=>y(p)<back(x(p))+margin);
        // Clip long diagonal lines to the panel span. The bounding box of
        // another wing of the building may cover the bed from a distance.
        const [a,b]=x(q[0])<x(q[1])?q:[q[1],q[0]];
        const left=Math.max(start,lo-margin),right=Math.min(end,hi+margin);
        const slope=end>start?(y(b)-y(a))/(end-start):0;
        const l=y(a)+(left-start)*slope,r=y(b)-(end-right)*slope;
        return Math.max(l,r)>front-margin&&Math.min(l-back(left),r-back(right))<margin;
      };
      if(barriers.some(o=>inBand(ends(o),.5))||posts.some(o=>inBand(ends(o),-.9))||
         walls.some(o=>o!==wall&&inBand(ends(o),-.3))||
         [...beds,...nightstands,...obstacles,...result].some(q=>q!==seat&&!group.includes(q)&&!tables.includes(q)&&inBand(q,-.2)))return;
      const quad=[point(lo,front),point(hi,front),point(hi,back(hi)),point(lo,back(lo))];
      if(!quad.every(valid)||rings.some(r=>r.some((p,i)=>inBand([p,r[(i+1)%r.length]],-.2))))return;
      const ink=(t:number,z:number)=>{
        const p=at(t,z),i=Math.floor(p.x),j=Math.floor(p.y);
        if(i<0||i>=w||j<0||j>=h)return false;
        const c=pixels[j*w+i];
        return (c&255)+(c>>>8&255)+(c>>>16&255)<540;
      };
      // Deep returns only at the exterior edge, with independent strokes
      // on both faces. A dashed axis or an isolated headboard is insufficient.
      const deep=Math.max(back(lo),back(hi))-front>10;
      if(deep&&!rings.some(r=>r.some((p,i)=>{
        const pair=[p,r[(i+1)%r.length]],[a,b]=bounds(pair);
        return a<=lo+1&&b>=hi-1&&pair.every(q=>Math.abs(y(q)-back(x(q)))<.5);
      })))return;
      let confirmed=0,miss=0,clear=0;
      const count=Math.ceil(hi-lo);
      for(let i=0;i<count;i++){
        const t=lo+(hi-lo)*(i+.5)/count;
        const z=back(t),mid=point(t,(front+z)*.5);
        if(i%5===0&&!rings.reduce((ok,r)=>ok!==insideRoom(mid,r),false)){confirmed=0;break;}
        const outer=[-1,0,1].some(k=>ink(t,z+k));
        const body=deep?[1,2,3].every(k=>ink(t,front+k)):
          [.32,.55,.78].every(k=>ink(t,front+(z-front)*k));
        if(!ink(t,front-3))clear++;
        if(outer&&body){confirmed++;miss=0;}
        else if(++miss>3){confirmed=0;break;}
      }
      if(confirmed>=count*.88&&clear>=count*.2)return quad;
    };
    const panel=fit(lo,hi);
    if(!panel)continue;
    // Extend only past a bedside table to an immediately adjoining sofa.
    // Preserve the measured sofa and any setback from the panel. Require
    // the same wall and continuous backing along the entire extension.
    const seats=(level.sofas??[]).filter(q=>{
      const [a,b]=bounds(q.slice(0,2));
      if(!aligned(q,20,36,1)||b-a<34||b-a>60||a<l||b>r||Math.max(lo-b,a-hi)<0||
         Math.max(lo-b,a-hi)>7||!tables.some(t=>gap(t,q)>=0&&gap(t,q)<=7))return false;
      return [a,b].every(t=>back(t)-front>=2.1&&back(t)-front<10);
    });
    let extended:Point[]|undefined;
    if(seats.length===1){
      const [a,b]=bounds(seats[0].slice(0,2));
      extended=fit(Math.min(lo,a),Math.max(hi,b),seats[0]);
    }
    result.push(extended??panel);
  }
  return result;
}
