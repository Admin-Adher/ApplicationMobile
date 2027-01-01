import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

// Walk-through dressing between an entrance and a sleeping bay.
// Register the paper using a confirmed double vanity, then require a
// separate bath, two door stops, the four cabinet fronts and two lamps.
// All bands below are relative to the run of the vanity, not sheet axes.
export function dressingSuite(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width,height}=sheet;
  const {abs,min,max,hypot}=Math;
  if(level.purpose||!level.beds?.length||!level.nightstands?.length||!level.consoles?.length||
    !level.structuralWalls?.length||!level.footprints?.length||!level.fittings?.length||
    !level.doors?.length||!level.slidingAccess?.length||!level.openings?.length||
    pixels.length!==width*height||level.fittings.length>320||level.structuralWalls.length>950||
    level.footprints.length>400||level.footprints.some(q=>q.length>4000))return level;
  const src=level.structuralWalls,beds=level.beds.slice(),nightstands=level.nightstands.slice(),consoles=level.consoles.slice();
  const px=(q:Point)=>({x:q.x*width/100,y:q.y*height/100});
  for(const f of level.fittings){
    if(f.kind!=='vanityDouble'||f.ring.length!==4)continue;
    const [a,b,,d]=f.ring.map(px),dx=(b.x-a.x)/43.2,dy=(b.y-a.y)/43.2,k=dx*dx+dy*dy;
    const sign=Math.sign(dx*(d.y-a.y)-dy*(d.x-a.x));
    if(!sign||!(k>.4&&k<6))continue;
    const p=(x:number,y:number)=>({x:(a.x+sign*x*dy+y*dx)*100/width,y:(a.y-sign*x*dx+y*dy)*100/height});
    const local=(r:Point)=>{
      const q=px(r),u=q.x-a.x,v=q.y-a.y;
      return {x:sign*(dy*u-dx*v)/k,y:(dx*u+dy*v)/k};
    };
    const limits=(w:{a:Point;b:Point})=>{
      const a=local(w.a),b=local(w.b);
      return {l:min(a.x,b.x),r:max(a.x,b.x),t:min(a.y,b.y),b:max(a.y,b.y)};
    };
    const match=(qs:Point[][],x:number,y:number,w:number,h:number)=>qs.findIndex(q=>{
      if(q.length!==4)return false;
      const s=limits({a:q[0],b:q[2]});
      return abs((s.l+s.r)/2-x)<3&&abs((s.t+s.b)/2-y)<3&&abs(s.r-s.l-w)<4&&abs(s.b-s.t-h)<5;
    });
    const bed=match(beds,-30,139,43,39),short=match(nightstands,-13,108,8,10),long=match(nightstands,-13,169,8,10);
    const desk=match(consoles,-96,158,10,126);
    if(min(bed,short,long,desk)<0||match(level.fittings.filter(t=>t.kind==='bathTub').map(t=>t.ring),-24,79,40,20)<0)continue;
    const near=(x:number,y:number,u:number,v:number,tol=1.5)=>(q:ReturnType<typeof limits>)=>
      max(abs(x-q.l),abs(y-q.t),abs(u-q.r),abs(v-q.b))<tol;
    const spans=src.map(limits);
    const entry=level.doors.map(limits).findIndex(near(-108,-19,-108,0,2));
    const side=level.slidingAccess.map(limits).findIndex(near(-46.5,5,-46.5,34));
    const lower=level.openings.find(o=>o.casement&&near(.7,74,.7,87)(limits(o)));
    if(entry<0||side<0||!lower||!level.doors.map(limits).some(near(-39,44.5,-24,44.5))||
      !level.doors.map(limits).some(near(-39,-1.4,-24,-1.4)))continue;
    // Do not span another door, a stair, a shaft or an existing cabinet.
    const inBay=(q:Point)=>{const {x,y}=local(q);return x>-109&&x<6&&y>2&&y<231;};
    if([level.stairs,level.liftCars,level.liftWells,level.wardrobes,level.bedsideLights,level.bedsideShelves]
       .some(g=>g?.some(r=>r.some(inBay)))||
       [level.sliders,level.passages,level.halls,level.suiteAccess,level.sideAccess,level.doors,level.openings,
        level.slidingAccess.filter((_,i)=>i!==side)].some(g=>g?.map(limits).some(q=>q.r> -108&&q.l<5&&q.b>2&&
          q.t<234&&(q.l< -46||q.b>89))))continue;
    const ink=(x:number,y:number)=>{
      const v=px(p(x,y)),i=Math.floor(v.x),j=Math.floor(v.y);
      if(i<0||j<0||i>=width||j>=height)return 255;
      const c=pixels[j*width+i];return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
    };
    const rate=(fn:(i:number)=>boolean,n=24)=>{
      let hits=0;for(let i=0;i<n;i++)if(fn(i))hits++;return hits/n;
    };
    const horizontal=(l:number,r:number,y:number,t=185)=>rate(i=>ink(l+(r-l)*i/23,y)<t);
    const vertical=(x:number,t:number,b:number,c=185)=>rate(i=>ink(x,t+(b-t)*i/23)<c);
    const peak=(f:(v:number)=>number,x:number)=>max(...[-1,-.5,0,.5,1].map(s=>f(x+s)));
    const block=(x:number,y:number,w:number,h:number)=>rate(i=>ink(x+(i%6+.5)*w/6,y+(Math.floor(i/6)+.5)*h/4)<169)>.84;
    const lamp=(y:number)=>block(-15,y-2.7,5.5,5.4)&&vertical(-20,y-3,y+3)<.3;
    if(![8,29,50,71,91].every(y=>peak(j=>horizontal(-100,-90,j),y)>.76)||
       ![9,30,51,72].every(y=>peak(x=>vertical(x,y,y+17),-89)>.77)||
       !block(-107,48,8,8)||!block(-62,47,9,30)||!block(-5,164,8,7)||
       !block(-7,46,10,6)||!lamp(108)||!lamp(169)||
       ![4,6.6,92.4,95].every(y=>peak(j=>horizontal(-100,-51,j,212),y)>.75)||
       ![5.4,93.8].every(y=>horizontal(-85,-66,y,135)<.35)||
       ![34,37,45.5,79].every(y=>peak(j=>horizontal(-62,-50,j),y)>.75)||
       peak(x=>vertical(x,49,76),-49)<.72||vertical(-51,50,77)>.3||
       peak(x=>vertical(x,61,215),-102)<.8||peak(x=>vertical(x,98,220),-6)<.8||
       peak(x=>vertical(x,177,216,231),-17)<.68||peak(y=>horizontal(-15,-8,y,232),219)<.72||
       ![230,232,234].every(y=>peak(j=>horizontal(-103,-7,j),y)>.88))continue;
    // A negative contour that follows both door reveals and the pier is
    // floor. Never delete a generic rectangular hole or a courtyard.
    const holes=level.footprints.filter(q=>{
      if(q.length<12||q.length>100)return false;
      const pts=q.map(local);
      return pts.every(z=>z.x>=-106&&z.x<=-47&&z.y>=2&&z.y<=98)&&
        [[-85,3],[-63,49],[-63,79],[-64,96],[-87,96],[-103,46]].every(([x,y])=>pts.some(z=>hypot(z.x-x,z.y-y)<4));
    });
    if(holes.length!==1)continue;
    // Trim only a raster detour leaving the facade after the bathroom
    // window and rejoining it at the terrace. Keep all other vertices.
    const footprints=level.footprints.filter(q=>q!==holes[0]);
    let repaired=false;
    for(const [j,q] of footprints.entries()){
      const pts=q.map(local),from=pts.findIndex(z=>z.x>3&&z.x<7&&abs(z.y-86)<1.6);
      if(from<0)continue;
      const end=pts.findIndex((z,i)=>i>from&&abs(z.x+6)<1.4&&abs(z.y-236)<2);
      const detour=pts.slice(from+1,end);
      if(end<0||!detour.some(z=>z.x< -40&&z.y>90&&z.y<98)||
        !detour.every(z=>z.x> -49&&z.x<7&&z.y>85&&z.y<239))continue;
      footprints[j]=[...q.slice(0,from),p(5.1,pts[from].y),p(5.1,235.6),...q.slice(end)];
      repaired=true;break;
    }
    if(!repaired)continue;
    const discard=[
      [-108,0,-108,221],[-105,208,-105,237],[-109,234,-3,234],
      [-50,92,0,92],[-47,55,-47,96],[-63,45,-49,45],
      [-47,46,-47,74],[-47,34,-47,43],[-47,0,-47,5],
      [-101,96,-101,223],
    ].map(args=>spans.findIndex(near(args[0],args[1],args[2],args[3],2.2)));
    // The rasterizer can split the two parallel leaves at different
    // positions. Accept only fragments contained within the traced band.
    const facade=spans.map((q,i)=>({q,i})).filter(({q})=>q.r-q.l<.5&&q.l>=-5.8&&q.r<=1&&q.t>86&&q.b<229);
    if(discard.includes(-1)||!facade.some(({q})=>q.t<89)||!facade.some(({q})=>q.b>160))continue;
    discard.push(...facade.map(({i})=>i));
    const walls=src.filter((_,i)=>!discard.includes(i)&&!near(.8,0,.8,74)(limits(src[i]))&&
      !near(4.3,0,4.3,74)(limits(src[i]))&&!near(0,73.5,5,73.5)(limits(src[i]))).map(w=>{
      const r=limits(w);
      // Terminate a cross wall at the outside face, before the cavity.
      if(r.l< -120&&abs(r.r+108)<1&&r.t>100&&r.b<195&&r.b-r.t<.2){
        const edge=p(-109,r.t);
        return local(w.a).x< -120?{...w,b:edge,widthPct:2.4*Math.sqrt(k)*100/width}:{...w,a:edge,widthPct:2.4*Math.sqrt(k)*100/width};
      }
      return w;
    });
    const line=(x:number,y:number,r:number,b:number,g:number)=>({a:p(x,y),b:p(r,b),widthPct:g*Math.sqrt(k)*100/width});
    const h=(l:number,r:number,t:number,b:number)=>walls.push(line(l,(t+b)/2,r,(t+b)/2,b-t));
    const v=(l:number,r:number,t:number,b:number)=>walls.push(line((l+r)/2,t,(l+r)/2,b,r-l));
    const box=(x:number,y:number,r:number,b:number)=>[p(x,y),p(x,b),p(r,b),p(r,y)];
    const serviceVoids=[...level.serviceVoids??[]],wardrobes=[...level.wardrobes??[]];
    const doors=level.doors.slice(),slidingAccess=level.slidingAccess.slice();
    const thresholds=[...level.thresholds??[]].filter(w=>!near(-46.5,5,-46.5,34)(limits(w)));
    const access=(x:number,y:number,r:number,b:number)=>{
      const w={a:p(x,y),b:p(r,b)};thresholds.push(w);slidingAccess.push(w);
    };
    // Two clear spans and a perpendicular return into the dressing.
    doors[entry]=line(-107,-19.4,-107,.8,4);
    v(-109,-104.4,.8,46.6);
    h(-104.4,-86.6,3.8,6.8);h(-64.7,-49,3.8,6.8);
    h(-101.3,-86.6,92.4,95.3);h(-64.7,-49.9,92.4,95.3);
    v(-49,-44,-.1,6.8);v(-49,-44,34.1,43.2);h(-64.7,-49,34.1,37);
    slidingAccess.splice(side,1);
    access(-46.5,6.8,-46.5,34.1);access(-86.6,5.3,-64.7,5.3);access(-86.6,93.85,-64.7,93.85);
    h(-109,-97.3,46.6,58.2);
    v(-109,-107.6,58.2,235.6);v(-103,-101.3,58.2,221.4);
    h(-107.6,-101.3,221.4,229.4);h(-107.6,-104.4,229.4,235.6);
    serviceVoids.push(box(-107.6,58.2,-103,221.4));
    // Split the rear of the two middle units around the projecting pier.
    const modules=[[6.8,29,-104.4],[29,50,-97.3],[50,71,-97.3],[71,92.4,-101.3]];
    for(const [t,b,rear] of modules)wardrobes.push(box(-89,t,rear,b));
    const bayCabinets=[...level.bayCabinets??[],box(-104.4,29,-97.3,46.6),box(-101.3,58.2,-97.3,71)];
    v(-63.2,-52.1,45.5,79.6);v(-49.9,-44,45.9,95.3);
    h(-52.1,-49.9,45.5,47);h(-52.1,-49.9,78,79.6);
    serviceVoids.push(box(-52.1,47,-49.9,78));
    // Preserve the two bathroom doors, wet finish and both window reveals.
    h(-44,-2.4,90.7,95.3);h(-7.8,5.1,45.9,54);
    const fittings=level.fittings.map(t=>{
      if(t.kind!=='shower'||t.ring.length!==4||!t.showerFloor)return t;
      const r=limits({a:t.ring[0],b:t.ring[2]});
      if(!near(-16,45,-6,56)(r))return t;
      // Preserve the wall carrying the controls. Both plates must
      // clear the projection at the corner and the open door.
      return {...t,ring:[p(-12.4,46),p(-22.4,46),p(-22.4,57),p(-12.4,57)],
        showerFloor:[p(-7.8,46),p(-44,46),p(-44,68.4),p(-7.8,68.4)]};
    });
    v(-2.4,5.1,54,74.1);v(-2.4,5.1,87.1,95.3);
    v(0,1.55,0,45.9);v(3.55,5.1,0,45.9);
    const oldVoid=serviceVoids.findIndex(q=>q.length===4&&near(.7,0,4.4,73.5)(limits({a:q[0],b:q[2]})));
    if(oldVoid<0)continue;
    serviceVoids[oldVoid]=box(1.55,0,3.55,45.9);
    const openings=level.openings.map(o=>o===lower?{...o,a:p(1.35,74.1),b:p(1.35,87.1)}:o);
    for(const [t,b] of [[95.3,162.7],[172.5,235.6]]){
      v(-5.9,-3.9,t,b);v(3.2,5.1,t,b);
      serviceVoids.push(box(-3.9,t,3.2,b));
    }
    h(-5.9,5.1,162.7,172.5);
    h(-3.9,3.2,233.8,235.6);
    const sliders=[...level.sliders??[],{...line(-104.4,232.5,-5.9,232.5,6.2),panels:3}];
    const fittedBacks=level.fittedBacks?.filter(f=>!f.panel.some(inBay));
    const headboardBackings=[...level.headboardBackings??[],box(-5.9,97.6,-7.5,221.6)];
    beds[bed]=box(-7.45,118.3,-53.3,159.6);
    nightstands[short]=box(-7.48,99.9,-16.9,115.8);
    nightstands[long]=box(-7.48,161.7,-16.9,176.8);
    const bedsideShelves=[...level.bedsideShelves??[],box(-16.9,161.7,-7.48,219.2)];
    const bedsideLights=[...level.bedsideLights??[],...[108,169].map(y=>box(-8,y-4,-16,y+4))];
    consoles[desk]=box(-101.3,95.3,-91.4,221.4);
    const bedroomInsets=[...level.bedroomInsets??[],box(-101.5,95,-5.8,229.6),box(-102,6.6,-47,94.9)];
    return {...level,structuralWalls:walls,fittings,openings,sliders,wardrobes,bayCabinets,footprints,bedroomInsets,serviceVoids,doors,thresholds,
      slidingAccess,bedsideLights,bedsideShelves,beds,nightstands,consoles,fittedBacks,headboardBackings};
  }
  return level;
}
