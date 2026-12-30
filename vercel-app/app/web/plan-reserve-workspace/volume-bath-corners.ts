import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import { insideRoom, type VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
const ends=(l:WallTrace)=>[l.a,l.b];
const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
const span=(l:WallTrace,f:(p:Point)=>number)=>ends(l).map(f).sort((a,b)=>a-b);

// A thin bath lining can be traced straight past a printed step into
// the glazing. Only turn the free end onto a measured transverse wall,
// inside a second parallel backing. Preserve the bay and all openings.
export function bathCorners(sheet:SheetPixels,level:VolumeLevel):WallTrace[]{
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const source=level.structuralWalls??[],rings=level.footprints??[],baths=level.baths??[];
  const fixed=[level.doors,level.passages,level.halls,level.slidingAccess,level.suiteAccess,level.sideAccess,
    level.rails,level.openings,level.thresholds,level.jambs,level.posts,level.panelTracks,level.swingPairs]
    .flatMap(a=>a??[]);
  const sliders=level.sliders??[];
  const obstacles=[baths,level.stairs,level.basins,level.toilets,level.beds,level.wardrobes,level.bayCabinets,
    level.bidets,level.serviceSinks,level.serviceCounters,level.serviceCabinets,level.insetCounters,
    level.consoles,level.nightstands,level.sofas,level.tables,level.benches,level.armchairs,level.chairs,
    level.loungers,level.coffeeTables,level.lowTables,level.sideTables]
    .flatMap(a=>a??[]);
  if(!(scale>=.75&&scale<=1.2&&w>0&&h>0&&w*h===pixels.length)||!rings.length||rings.length>16||
     !source.length||source.length>510||!baths.length||baths.length>96||fixed.length+sliders.length>768||
     obstacles.length>512||[...rings,...obstacles].some(q=>q.length<3||q.length>512||!q.every(valid))||
     [...source,...fixed,...sliders].some(l=>!valid(l.a)||!valid(l.b)))return source;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const clear=(p:Point)=>valid(p)&&rings.reduce((inSlab,r)=>inSlab!==insideRoom(p,r),false)&&
    !obstacles.some(r=>insideRoom(p,r));
  let walls=source;
  for(const bath of baths){
    if(bath.length!==4)continue;
    const edits=new Map<WallTrace,WallTrace[]>();
    for(const side of walls)for(const tip of ends(side)){
      const start=tip===side.a?side.b:side.a,a=px(start),b=px(tip);
      const len=Math.hypot(b.x-a.x,b.y-a.y);
      if(len<42)continue;
      const u=(b.x-a.x)/len,v=(b.y-a.y)/len;
      const normal=(p:Point)=>(px(p).x-b.x)*v-(px(p).y-b.y)*u;
      const sign=-Math.sign(normal(bath[0]));
      const X=(p:Point)=>normal(p)*sign;
      const along=(p:Point)=>(px(p).x-b.x)*u+(px(p).y-b.y)*v;
      const q=[...bath].sort((p,r)=>X(r)-X(p));
      const [near,far]=q.slice(0,2).sort((p,r)=>along(r)-along(p));
      const tail=-along(near),Y=(p:Point)=>along(p)+tail;
      if(!(X(near)<-1.6&&X(near)>-5&&Math.abs(X(far)-X(near))<1&&Y(far)<-29&&Y(far)>-50&&
           X(q[2])<-14&&X(q[3])>-27&&Math.abs(X(q[2])-X(q[3]))<1&&
           tail>8&&tail<20&&Y(start)<Y(far)-1))continue;
      const outer=walls.filter(l=>{
        const [x,z]=span(l,X),[lo,hi]=span(l,Y);
        return x>9&&z<16&&z-x<1.5&&lo<Y(far)&&hi>7&&hi<15;
      });
      if(outer.length!==1)continue;
      const base=span(outer[0],Y)[1];
      const supports=walls.filter(l=>{
        const [x,z]=span(l,X),[lo,hi]=span(l,Y);
        return x<3&&z>5&&z<10&&hi-lo<.6&&Math.abs(lo-base)<1.6&&lo<=tail+.5;
      });
      if(supports.length!==1)continue;
      const sill=supports[0],top=span(sill,Y)[0];
      if(top<8||tail-top>9)continue;
      const intersects=(l:WallTrace)=>{
        const [x,z]=span(l,X),[lo,hi]=span(l,Y);
        return hi>=-1&&z>=-1&&((lo<=tail+1&&x<=1)||(lo<=top+1&&x<=8));
      };
      // The overshoot may cross glazing only where its measured end
      // already abuts the sill. Never move a connected wall or a jamb.
      const glass=sliders.filter(intersects);
      if(fixed.some(intersects)||walls.some(l=>l!==side&&l!==sill&&intersects(l))||
         glass.length>1||glass.some(l=>span(l,X)[0]>-20||span(l,X)[1]>3||
           ends(l).some(p=>Math.abs(Y(p)-top)>1)||
           !ends(l).some(p=>ends(sill).some(r=>Math.hypot(X(p)-X(r),Y(p)-Y(r))<.1)))||
         (tail>top+1&&!glass.length))continue;
      const at=(x:number,y:number)=>({x:(b.x+u*(y-tail)+v*x*sign)*scale*100/w,
        y:(b.y+v*(y-tail)-u*x*sign)*scale*100/h});
      const tone=(x:number,y:number)=>{
        const p=at(x,y);
        if(!valid(p)||p.x>=100||p.y>=100)return 255;
        const k=pixels[Math.floor(p.y*h/100)*w+Math.floor(p.x*w/100)];
        return ((k&255)+(k>>>8&255)+(k>>>16&255))/3;
      };
      // Require a clear channel behind the lining and two continuous
      // dark legs, not just the bath rim, hatching or a solid block.
      if([3,4,5,6].some(x=>tone(x,-4)<185)||
         [-6,-5,-4,-3,-2,-1,0].some(y=>tone(0,y)>155))continue;
      const candidates:{x:number;y:number;score:number}[]=[];
      for(let x=4;x<=Math.min(7,span(sill,X)[1]);x+=.5)for(let y=1.5;y<=4;y+=.5){
        if(top-y<5||glass.some(l=>span(l,X)[1]>x-1.5)||tone(x+2.5,y+2)<180)continue;
        const samples:number[]=[];
        for(let i=0;i<=12;i++)samples.push(tone(x*i/12,y),tone(x,y+(top-y)*i/12));
        const score=samples.reduce((n,k)=>n+k,0)/samples.length;
        if(score<60&&Math.max(...samples)<155)candidates.push({x,y,score});
      }
      if(!candidates.length)continue;
      // Several offsets can sample the same two ink pixels. Resolve
      // equal scores near the middle of the stroke, away from either edge.
      const center=(axis:'x'|'y')=>candidates.reduce((n,c)=>n+c[axis],0)/candidates.length;
      const cx=center('x'),cy=center('y');
      const {x,y}=candidates.sort((a,b)=>a.score-b.score||
        Math.hypot(a.x-cx,a.y-cy)-Math.hypot(b.x-cx,b.y-cy))[0];
      if(candidates.some(c=>Math.abs(c.x-x)>1.5||Math.abs(c.y-y)>1.5))continue;
      const end=Y(sill.a)+(x-X(sill.a))*(Y(sill.b)-Y(sill.a))/(X(sill.b)-X(sill.a));
      const first=at(0,y),corner=at(x,y),last=at(x,end);
      if(!Array.from({length:17},(_,i)=>i/16).every(t=>clear(at(t*x,y))&&clear(at(x,y+t*(end-y)))))continue;
      edits.set(side,[tip===side.a?{a:first,b:start}:{a:start,b:first},{a:first,b:corner},{a:corner,b:last}]);
    }
    if(edits.size===1&&walls.length<=510)walls=walls.flatMap(l=>edits.get(l)??[l]);
  }
  // At the other side of a wide recess, a short partition can end
  // before the glazing. Keep the junction at the door wall fixed and
  // verify the full upright and both legs in the measured bay frame.
  for(const bay of sliders){
    const a=px(bay.a),b=px(bay.b),len=Math.hypot(b.x-a.x,b.y-a.y);
    if(len<100||walls.length>510||sliders.indexOf(bay)!==sliders.lastIndexOf(bay))continue;
    const u=(b.x-a.x)/len,v=(b.y-a.y)/len;
    const edits=new Map<WallTrace,WallTrace[]>();
    for(const side of walls)for(const start of ends(side)){
      const tip=start===side.a?side.b:side.a,p=px(start);
      const depth=(a.y-p.y)*u-(a.x-p.x)*v,base=Math.abs(depth),sign=Math.sign(depth);
      if(base<44||base>58)continue;
      const Y=(q:Point)=>((px(q).y-p.y)*u-(px(q).x-p.x)*v)*sign;
      const axis=(q:Point)=>(px(q).x-p.x)*u+(px(q).y-p.y)*v;
      if(base-Y(tip)<6||base-Y(tip)>12||Math.abs(axis(tip))>2.5)continue;
      const joins=(level.doors??[]).filter(l=>ends(l).every(q=>Math.abs(Y(q))<.5)&&
        Math.abs(Math.min(...ends(l).map(q=>Math.abs(axis(q))))-4)<2);
      if(joins.length!==1)continue;
      const door=joins[0],dir=-Math.sign(axis(door.a)+axis(door.b)),X=(q:Point)=>axis(q)*dir;
      const [left,right]=span(bay,X),[near,edge]=span(door,X);
      if(left>-65||right<16||edge>=-2||edge-near<12||edge-near>24)continue;
      const bath=baths.filter(q=>q.every(r=>X(r)<-32&&X(r)>left&&Y(r)>0&&Y(r)<base-5)&&
        Math.min(...q.map(Y))<8&&Math.max(...q.map(Y))>base-15);
      if(bath.length!==1)continue;
      const header=walls.filter(l=>Math.abs(span(l,X)[0]-edge)<.2&&span(l,X)[1]>7&&
        ends(l).every(q=>Math.abs(Y(q))<.3));
      const outer=walls.filter(l=>span(l,X)[0]>8&&span(l,X)[1]<14&&span(l,Y)[0]<1&&span(l,Y)[1]>base);
      if(header.length!==1||outer.length!==1)continue;
      const blocks=(l:WallTrace)=>span(l,X)[0]<7&&span(l,X)[1]>-2.5&&span(l,Y)[1]>.5&&span(l,Y)[0]<=base+1;
      if([...fixed,...sliders].some(l=>l!==bay&&blocks(l))||walls.some(l=>l!==side&&blocks(l)))continue;
      const at=(x:number,y:number)=>({x:(p.x+u*x*dir-v*y*sign)*scale*100/w,
        y:(p.y+v*x*dir+u*y*sign)*scale*100/h});
      const tone=(x:number,y:number)=>{
        const q=at(x,y);
        if(!valid(q)||q.x>=100||q.y>=100)return 255;
        const k=pixels[Math.floor(q.y*h/100)*w+Math.floor(q.x*w/100)];
        return ((k&255)+(k>>>8&255)+(k>>>16&255))/3;
      };
      const run=Array.from({length:45},(_,i)=>i/44);
      if(!run.every(t=>clear(at(0,t*Y(tip))))||
         ![-1.5,-1,-.5,0,.5].some(x=>run.every(t=>tone(x,t*Y(tip))<140)))continue;
      const matches:{x:number;y:number}[]=[];
      for(let x=3.5;x<=6;x+=.5)for(let y=base-9;y<=base-6;y+=.5){
        if(Math.abs(y-Y(tip))>2.5||tone(0,y+3)<190||tone(x+2.5,y+3)<190||
           tone(3,base*.3)<190)continue;
        if(run.every(t=>tone(t*x,y)<115&&tone(x,y+t*(base-y))<115))matches.push({x,y});
      }
      if(!matches.length||['x','y'].some(k=>{
        const values=matches.map(m=>k==='x'?m.x:m.y);
        return Math.max(...values)-Math.min(...values)>2;
      }))continue;
      const cx=matches.reduce((n,m)=>n+m.x,0)/matches.length,cy=matches.reduce((n,m)=>n+m.y,0)/matches.length;
      const {x,y}=matches.sort((a,b)=>Math.hypot(a.x-cx,a.y-cy)-Math.hypot(b.x-cx,b.y-cy))[0];
      if(!run.every(t=>clear(at(0,t*y))&&clear(at(t*x,y))&&clear(at(x,y+t*(base-y)))))continue;
      const first=at(0,y),corner=at(x,y);
      edits.set(side,[start===side.a?{a:start,b:first}:{a:first,b:start},{a:first,b:corner},{a:corner,b:at(x,base)}]);
    }
    if(edits.size===1)walls=walls.flatMap(l=>edits.get(l)??[l]);
  }
  return walls;
}
