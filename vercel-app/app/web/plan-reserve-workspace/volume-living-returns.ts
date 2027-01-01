import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import type {WallTrace} from './volume-walls';
import {insideRoom} from './volume-geometry';

// Resolve a recessed side entrance between an island and a dining group.
// All lengths are ratios of the opening. The outside trace continues behind
// the living room lining and must not replace the room's inner return.
export function livingReturns(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width:w,height:h}=sheet;
  const {structuralWalls:walls,doors,kitchens,tables,sliders,footprints}=level;
  if(!walls?.length||walls.length>900||!doors?.length||doors.length>140||!kitchens?.length||
    !tables?.length||!sliders?.length||!footprints?.length||level.cover||level.purpose||
    w*h!==pixels.length||w*h>4e6)return level;
  const {hypot,min,max,floor}=Math;
  for(const entry of doors){
    let u=(entry.b.y-entry.a.y)*h/2418,v=(entry.a.x-entry.b.x)*w/2418,d=u*u+v*v;
    if(!(d>.48&&d<2.8))continue;
    const point=(x:number,y:number)=>({x:entry.a.x+(x*u-y*v)*100/w,y:entry.a.y+(x*v+y*u)*100/h});
    const rel=(p:Point)=>{
      const x=(p.x-entry.a.x)*w/100,y=(p.y-entry.a.y)*h/100;
      return [(x*u+y*v)/d,(y*u-x*v)/d];
    };
    const close=(p:Point,x:number,y:number,r=1.5)=>{
      const [a,b]=rel(p);return hypot(a-x,b-y)<r;
    };
    const bank=(q:Point[],x:number,y:number,r:number,b:number)=>q.length===4&&
      close(q[0],x,y,3)&&close(q[2],r,b,3);
    const island=kitchens.find(k=>k.seats.length===4&&k.hob?.length===4&&k.sink?.length===4&&
      bank(k.top,-116,-48,-22,-22));
    if(!island||!tables.some(q=>bank(q,-109,41,-31,68)))continue;
    // A subpixel error on the short door shifts the far wall by several
    // pixels. Cross-check two parallel tracks before refining the scale.
    const span=(y:number)=>sliders.filter(q=>close(q.a,-139,y,4)&&close(q.b,9,y,4));
    const topTrack=span(-86),bottomTrack=span(227);
    if(topTrack.length===1&&bottomTrack.length===1){
      const ratio=([q]:WallTrace[])=>hypot((q.b.x-q.a.x)*w,(q.b.y-q.a.y)*h)/(14800*Math.sqrt(d));
      const a=ratio(topTrack),b=ratio(bottomTrack);
      if(Math.abs(a-b)<.005&&Math.abs(a-1)>.006&&Math.abs(a-1)<.021){
        u*=a;v*=a;d=u*u+v*v;
      }
    }
    const find=(group:WallTrace[],x:number,y:number,r:number,b:number)=>group.find(q=>
      close(q.a,x,y)&&close(q.b,r,b)||close(q.b,x,y)&&close(q.a,r,b));
    const lower=find(sliders,-139,227,9,227),upper=find(sliders,-139,-86,9,-86);
    const tip=find(walls,9,227,11,224),outer=find(walls,17,78,17,271);
    const top=find(walls,17,-83,17,-7),left=find(walls,0,-7,0,0),right=find(walls,0,24,0,32);
    const ledge=find(walls,0,32,17,32),edge=find(walls,17,32,17,78);
    const cap=find(walls,0,-7,17,-7);
    if(!upper||!lower||!tip||!outer||!top||!left||!right||!edge||!ledge||!cap)continue;
    const known=[lower,upper,entry,tip,outer,top,left,right,edge,ledge,cap];
    const overlaps=(q:Point[])=>{
      const pts=q.map(rel),xs=pts.map(p=>p[0]),ys=pts.map(p=>p[1]);
      const l=min(...xs),r=max(...xs),t=min(...ys),b=max(...ys);
      return r> -5&&l<20&&b> -80&&t<229||r> -87&&l< -26&&b> -62&&t< -48.6;
    };
    if([walls,doors,level.passages,level.panelTracks,level.rails,level.openings,level.posts,sliders,
      level.slidingAccess,level.thresholds,level.jambs,level.sideAccess,level.suiteAccess,level.halls,
      level.swingPairs].some(g=>g?.some(q=>!known.includes(q)&&overlaps([q.a,q.b])))||
      [level.wallHatches,level.wallPanels,level.liningInserts,level.bayCabinets,level.wardrobes,level.consoles,level.benches,level.stairs,level.chairs,
        level.sofas,level.beds,level.armchairs,level.serviceVoids,level.fittings?.map(t=>t.ring),
        level.sittingPieces?.map(t=>t.ring),island.seats].some(g=>g?.some(overlaps)))continue;
    const band=(x:number,y:number,r:number,b:number)=>{
      let sum=0;
      for(let i=0;i<36;i++){
        const f=(i+.5)/36,p=point(x+(r-x)*f,y+(b-y)*f),a=floor(p.x*w/100),j=floor(p.y*h/100);
        if(a<0||a>=w||j<0||j>=h)return 0;
        const z=pixels[j*w+a];
        if(z>>>24>220)sum+=255-max(z&255,z>>>8&255,z>>>16&255);
      }
      return sum/36;
    };
    // Verify both hatched fronts, the solid return and the two edges
    // of the box behind the lining. Ignore the section crossing the sofa.
    if(band(0,-77,0,-10)<93||band(0,-10,14,-10)<105||band(11,-63,11,-52)<105||
       band(-3,41,-3,79)<47||band(8,42,8,79)<41||band(-1,40,10,40)<46||
       band(-1,80.2,10,80.2)<53||band(-.6,82,-.6,215)<134||band(1.7,175,1.7,215)<125||
       band(0,216.8,9,216.8)<75||band(10,218,10,223)<65||band(-5,113,-5,143)>65||
       band(2,147.8,13,147.8)<99||band(2,174.3,13,174.3)<98||
       band(9.8,151,9.8,171)<48||band(14,109,14,215)<119||band(9,96,19,96)<99)continue;

    const box=(x:number,y:number,r:number,b:number)=>[point(x,y),point(r,y),point(r,b),point(x,b)];
    const along=(x:number,y:number,r:number,b:number)=>[point(x,y),point(x,b),point(r,b),point(r,y)];
    // Resolve the two returns of the dining recess independently of the
    // heavy dashed site perimeter. The cabinet runs up to the lining.
    const inset=band(10.3,42,10.3,79)>71&&band(12.8,42,12.8,79)>135&&
      band(1.8,42,1.8,79)>48&&band(8.4,42,8.4,79)>46;
    const back=inset?10.2:8.3,lip=inset?12.8:10.6;
    const cabinets=[along(0,-77.4,13.9,-63.3),along(0,-63.3,8.5,-50.4),along(0,-50.4,13.9,-10),
      along(-3.3,40.2,back,80.2)];
    // No usable front between the uninterrupted lining, two returns
    // and outer wall. Preserve the hatch footprint without inventing
    // storage, hardware, a furniture shadow or a door through the wall.
    const insert=box(1.7,149.5,9.8,172.5);
    // Storage geometry is back-first. The accessible fronts face the room.
    for(const cabinet of cabinets)cabinet.reverse();
    if(![...cabinets,insert].every(q=>q.every(p=>footprints.some(t=>insideRoom(p,t)))))continue;
    const out=walls.filter(q=>![tip,outer,top,cap,left,right,ledge,edge].includes(q));
    const line=(x:number,y:number,r:number,b:number,g:number)=>({a:point(x,y),b:point(r,b),widthPct:g*Math.sqrt(d)*100/w});
    const horiz=(x:number,r:number,y:number,b:number)=>out.push(line(x,(y+b)/2,r,(y+b)/2,b-y));
    const vert=(x:number,r:number,y:number,b:number)=>out.push(line((x+r)/2,y,(x+r)/2,b,r-x));
    vert(14,19.5,-82.6,-10);vert(8.5,14,-63.3,-50.4);
    horiz(-.7,19.5,-10,-6.5);vert(-.7,.7,-6.5,0);
    vert(-.7,.7,24.18,30.4);horiz(-.7,19.5,30.4,32.2);
    vert(-.7,1.5,32.2,38.4);horiz(-.7,lip,38.4,40.2);
    vert(back,lip,40.2,80.2);vert(17.5,19.5,32.2,96);
    horiz(-.9,lip,80.2,82);vert(-.9,1.7,82,215.2);
    vert(9.6,19.5,96,106);vert(14,19.5,106,270.8);
    horiz(1.7,14,147.4,149.5);horiz(1.7,14,172.5,174.7);
    horiz(-.9,11.4,215.2,217.6);vert(9,11.4,217.6,230.5);
    const detail:Partial<VolumeLevel>={liningInserts:[...level.liningInserts??[],insert]};
    // Keep the room wall intact. A small swing and a shallow box on its
    // reverse indicate a recessed access face, not a walk-through doorway.
    const hatch=band(-7,101.5,-1,101.5)>42&&band(4.5,95,4.5,101)>46&&
      band(2,94.5,4,94.5)>46&&band(2,101.4,4,101.4)>46&&band(-1,95,-1,101)>65;
    if(hatch)detail.wallHatches=[...level.wallHatches??[],along(-1.35,94.1,4.5,101.8)];
    // The thin rectangle facing the sofa is distinct from the hatched
    // recess behind it. Its purpose and mounting height are not labelled.
    if(band(-2,143,-2,179)>39&&band(-3,143,-3,179)<24&&band(7.6,150,7.6,171)>49)
      detail.wallPanels=[...level.wallPanels??[],along(-2.1,142.6,-.9,179.5)];
    const pockets:Point[][]=[];
    if(inset&&band(14.4,69,14.4,76)>115&&band(16.1,69,16.1,76)>98&&
       band(13,78,17,78)>115){
      horiz(lip,17.5,76.4,78.1);
      vert(14.4,16.2,68.2,76.4);
      pockets.push(box(lip,32.2,17.5,68.2),box(lip,68.2,14.4,76.4),box(16.2,68.2,17.5,76.4));
    }
    if(band(9.6,114,9.6,146)>53&&band(9.6,177,9.6,213)>53&&band(9.6,98,9.6,105)>130){
      pockets.push(box(1.7,82,9.6,147.4),box(9.8,149.5,14,172.5),box(1.7,174.7,9.6,215.2));
    }
    if(pockets.length)detail.serviceVoids=[...level.serviceVoids??[],...pockets];
    const consoles=[...level.consoles??[]];
    // Require all four upright strokes. Do not extrapolate the row
    // behind the island from the hob, a revision cloud or the seat count.
    if(band(-87,-62.2,-26,-62.2)>50&&[-87,-63.4,-47.8,-26.2].every(x=>band(x,-62,x,-48.5)>49)){
      const y=rel(island.top[0])[1],z=rel(island.top[1])[1];
      const edgeY=(x:number)=>y+(z-y)*(x+116)/94;
      for(const [a,b] of [[-87,-63.4],[-63.4,-47.8],[-47.8,-26.2]])
        consoles.push([point(a,edgeY(a)),point(b,edgeY(b)),point(b,-62.2),point(a,-62.2)]);
    }
    const insets=(level.livingInsets??[]).filter(q=>!bank(q,0,32.2,16.7,72.8));
    return {...level,...detail,structuralWalls:out,consoles,bayCabinets:[...level.bayCabinets??[],...cabinets],
      sliders:sliders.map(q=>q===lower?{...q,frameCut:true,widthPct:7.4*Math.sqrt(d)*100/w}:q),
      livingInsets:[...insets,box(-139,72.7,-.9,223.6),box(-.9,217.6,9,223.6)]};
  }
  return level;
}
