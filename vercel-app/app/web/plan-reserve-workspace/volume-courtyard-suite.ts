import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import type {FixtureFinish} from './volume-fixture-finishes';

// Refit the courtyard layout in the island's frame. All template measurements
// below are relative to the 94-unit counter. Never key off project or page IDs.
export function courtyardSuite(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width,height}=sheet;
  if(level.purpose||level.cover||level.measuredFloors||!level.structuralWalls?.length||!level.footprints||
    !level.beds||!level.nightstands||!level.consoles||!level.fittings||!level.kitchens||
    !level.baths||!level.basins||!level.insetCounters||!level.doors||width*height!==pixels.length||
    width<900||height<600||pixels.length>4000000||level.kitchens.length>24||level.structuralWalls.length>950)return level;
  const px=(a:Point)=>({x:a.x*width/100,y:a.y*height/100});
  for(const island of level.kitchens){
    if(island.top.length!==4||!island.hob||island.seats.length||island.single)continue;
    const [a,b,,d]=island.top.map(px);
    const scale=Math.hypot(b.x-a.x,b.y-a.y)/94.1;
    if(!(scale>.5&&scale<2)||Math.abs(Math.hypot(d.x-a.x,d.y-a.y)/scale-26)>1.5)continue;
    // Refine rotation from the long wall faces. A small error at the
    // counter can displace a far jamb by several line widths.
    const init=Math.atan2(b.y-a.y,b.x-a.x);
    const frame=(angle:number)=>{
      const c=Math.cos(angle)*scale,s=Math.sin(angle)*scale;
      const at=(u:number,v:number)=>({x:a.x+c*(u-42.4)-s*(v-54.1),y:a.y+s*(u-42.4)+c*(v-54.1)});
      const p=(u:number,v:number)=>{const q=at(u,v);return {x:q.x*100/width,y:q.y*100/height};};
      const rel=(t:Point)=>{const q=px(t),x=q.x-a.x,y=q.y-a.y;
        return {x:42.4+(x*c+y*s)/(scale*scale),y:54.1+(y*c-x*s)/(scale*scale)};};
      const ink=(x:number,y:number)=>{
        const q=at(x,y),u=Math.floor(q.x),v=Math.floor(q.y);
        if(u<0||u>=width||v<0||v>=height)return 0;
        const col=pixels[v*width+u];return 255-((col&255)+(col>>>8&255)+(col>>>16&255))/3;
      };
      return {p,rel,ink};
    };
    let best=-1,angle=init;
    for(let i=-16;i<=16;i++){
      const trial=init+i*.001,{ink}=frame(trial);
      let score=0;
      for(let j=0;j<53;j++){
        const t=j/52;
        score+=ink(159.7,80+t*248)+ink(334,146+t*215)+ink(243.5,283+t*195)+ink(162,362+t*112);
      }
      if(score>best){best=score;angle=trial;}
    }
    const {p,rel,ink}=frame(angle);
    const near=(q:Point[],x:number,y:number,r=6)=>{
      if(q.length!==4)return false;
      const u=rel(q[0]),v=rel(q[2]);return Math.hypot((u.x+v.x)/2-x,(u.y+v.y)/2-y)<r;
    };
    const bedIds=[[303,46],[303,91],[301,323],[190,404]].map(([x,y])=>level.beds!.findIndex(q=>near(q,x,y)));
    const standIds=[[322,69],[322,114],[321,294],[321,352],[171,374],[171,434]].map(([x,y])=>level.nightstands!.findIndex(q=>near(q,x,y)));
    const deskIds=[[252,69],[252,346],[238,417]].map(([x,y])=>level.consoles!.findIndex(q=>near(q,x,y,12)));
    if([...bedIds,...standIds,...deskIds].includes(-1)||!level.baths.some(q=>near(q,292,180))||
       !level.insetCounters.some(q=>near(q,254,180))||![162,199].every(y=>level.basins!.some(q=>near(q,255,y)))||
       !level.fittings.some(f=>f.kind==='washer'&&near(f.ring,175,263)))continue;
    const inside=(q:Point)=>{const t=rel(q);return t.x>-6&&t.x<341&&t.y>-6&&t.y<494;};
    const local=(q:Point[])=>q.every(inside);
    const outlines=level.footprints.filter(local);
    if(outlines.length!==2||!outlines.some(q=>q.length>70&&q.some(t=>rel(t).y>475))||
       !outlines.some(q=>q.length>=4&&q.every(t=>{const z=rel(t);return z.x>154&&z.x<206&&z.y>169&&z.y<210;})))continue;
    const match=(x:number,y:number,r:number,b:number)=>{
      let hits=0;
      for(let j=1;j<=20;j++){
        const u=x+(r-x)*j/21,v=y+(b-y)*j/21;
        if(Math.max(ink(u,v),ink(u+.8,v),ink(u-.8,v),ink(u,v+.8),ink(u,v-.8))>90)hits++;
      }
      return hits>=15;
    };
    // Verify the four bays, sanitary blocks, service corridor, side
    // entrance and terrace individually before replacing raster edges.
    if(![[159.6,80,159.6,172],[159.6,211,159.6,324],[334,146,334,358],
      [245,282,245,478],[247,140,328,140],[247,218,328,218],[235,279,328,279],
      [165,360,243,360],[167,108,198,108],[168,145,199,145],[166,174,199,174],
      [166,249,199,249],[164,277,204,277],[187,324,187,358],[304,162,304,198],
      [228,283,228,357],[284,221,284,275],[242,18,242,76],[19,99,19,121],
      [12,334,157,334],[248,412,322,412],[167,481,241,481],[248,13,323,13]
    ].every(w=>match(w[0],w[1],w[2],w[3])))continue;
    const walls=level.structuralWalls.filter(w=>!inside(w.a)||!inside(w.b));
    const localDoors=level.doors.filter(w=>inside(w.a)&&inside(w.b));
    if(level.structuralWalls.length-walls.length<52||localDoors.length<5||localDoors.length>9||
      level.sliders?.some(w=>inside(w.a))||level.wardrobes?.some(local)||
      level.footprints.some(q=>!local(q)&&q.some(inside))||
      [...level.liftCars??[],...level.stairs??[],...level.serviceVoids??[]].some(local))continue;
    const box=(x:number,y:number,r:number,b:number)=>[p(x,y),p(x,b),p(r,b),p(r,y)];
    const across=(x:number,y:number,r:number,b:number)=>[p(x,y),p(r,y),p(r,b),p(x,b)];
    const line=(x:number,y:number,r:number,b:number,g:number)=>({a:p(x,y),b:p(r,b),widthPct:g*scale*100/width});
    const v=(x:number,r:number,y:number,b:number)=>walls.push(line((x+r)/2,y,(x+r)/2,b,r-x));
    const h=(x:number,r:number,y:number,b:number)=>walls.push(line(x,(y+b)/2,r,(y+b)/2,b-y));
    const doors=level.doors.filter(w=>!localDoors.includes(w));
    const sliders=[...level.sliders??[]],slidingAccess=[...level.slidingAccess??[]];
    const wardrobes=[...level.wardrobes??[]],consoles=level.consoles.slice(),serviceVoids=[...level.serviceVoids??[]];
    const finish:FixtureFinish[]=[];
    const floor=(kind:FixtureFinish['finish'],...paths:Point[][])=>{for(const points of paths)finish.push({finish:kind,points:points.slice().reverse()});};
    // Keep the recessed outer edges. The parallel short marks at the
    // courtyard are overhead detail, not a row of floor partitions.
    const slab=[[0,0],[11,0],[11,11.8],[163.8,11.8],[163.8,7],[242,7],[242,11.8],[323.7,11.8],
      [323.7,0],[334.6,0],[334.6,489.3],[323.7,489.3],[323.7,487],[247.2,487],[247.2,483.3],
      [160,483.3],[160,487],[0,487]].map(([x,y])=>p(x,y));
    const footprints=level.footprints.filter(q=>!outlines.includes(q));footprints.push(slab);
    // Kitchen wall and the stepped returns around the service niches.
    v(0,2.4,0,89.7);h(2.4,11,0,2);v(9,11,2,25.7);h(4.5,9,23.7,25.7);
    v(4.5,6.1,25.7,51.8);h(2.4,10.6,51.8,53.2);v(9.2,10.6,53.2,58.3);
    h(2.4,10.6,58.3,59.7);v(4.5,6.1,59.7,87);h(2.4,18.5,87,89.7);
    v(18.5,20.6,87,98);v(18.5,20.6,121.7,143);doors.push(line(19.55,98,19.55,121.7,2.1));
    h(0,10.6,132.5,143);h(10.6,18.5,132.5,134.3);h(10.6,18.5,141,143);
    v(0,2.5,143,202);v(7.4,9.5,143,186);h(9.5,20.5,183.5,186);v(18.2,20.5,186,202);
    h(6.6,20.5,202,204.4);v(0,6.6,202,365);v(6.6,10.6,204.4,212);
    v(18.2,20.5,204.4,208);v(18.2,20.5,215.4,322.2);
    doors.push(line(19.35,208,19.35,215.4,2.3));h(9,20.5,322.2,324.5);v(9,11,324.5,365);
    h(0,11,365,375);v(0,2.5,375,380);v(0,2.5,390,487);v(8.8,11,375,487);
    h(2.5,8.8,484.5,487);
    const ventGrilles=[...level.ventGrilles??[],box(0,380,2.5,390)];
    serviceVoids.push(box(2.5,375,8.8,484.5));
    serviceVoids.push(box(2.4,2,9,23.7),box(2.4,25.7,4.5,51.8),box(2.4,53.2,9.2,58.3),
      box(2.4,59.7,4.5,87),box(10.6,134.3,18.5,141),box(2.5,143,7.4,186),box(2.5,186,18.2,202),
      box(10.6,204.4,18.2,212),box(6.6,212,18.2,247),box(6.6,247,12,270),box(6.6,270,18.2,322.2),box(6.6,322.2,9,365));
    consoles.push(box(6.1,26,20.5,51.8),box(10.6,51.8,20.5,59.7),box(6.1,59.7,20.5,86.5),
      box(9.5,143,23,183.5),box(18.2,247,12,270));
    sliders.push({frameCut:true,...line(11,15.4,158.7,15.4,7.2),panels:4},{frameCut:true,...line(11,334,158.7,334,7.6),panels:4},
      {frameCut:true,...line(247.2,13.85,323.7,13.85,4.1),panels:2},{frameCut:true,...line(247.2,412,323.7,412,4),panels:2},
      {frameCut:true,...line(164.8,481.3,243,481.3,4),panels:2});
    const kitchens=level.kitchens.map(k=>k===island?{...k,top:across(42.6,54.5,136.6,80.7),
      sink:across(44.8,56.9,64.4,67.5),hob:across(81.7,56.5,100.7,68.1)}:k);
    floor('kitchen',box(2,15,161.35,89.6),box(19.5,87.3,160,334),box(9.4,142,20,184),box(10.9,324,20,334));
    floor('terrace',box(0,89.6,19.5,132.6),box(10.8,334,161,487),box(247,412,324,487),box(161.35,7,244,78));
    // Courtyard, cross-passage and twin bedroom. Leave the cross-passage
    // open on both sides, including the sill previously lost to a hole.
    v(158.7,164,11.8,51);v(241.7,247.2,11.8,77.2);
    slidingAccess.push(line(161.35,51,161.35,77.2,2));
    h(158.7,247.2,77.2,85.5);
    v(158.7,167.3,85.5,174.2);v(167.3,171.6,109.8,144.4);v(167.3,171.6,146.8,168);
    v(198.6,204.2,85.5,117.4);v(198.6,204.2,137.4,168);
    h(167.3,182.5,107.1,109.8);h(197.5,198.6,107.1,109.8);
    h(167.3,182.5,144.4,146.8);h(197.5,198.6,144.4,146.8);
    h(167.3,204.2,168,174.2);
    doors.push(line(197.5,108.45,182.5,108.45,2.7),line(197.5,145.6,182.5,145.6,2.4));
    slidingAccess.push(line(201.4,117.4,201.4,137.4,2));
    h(204.2,206,171,174.2);doors.push(line(227,172.6,206,172.6,3.2));
    h(227,243,171,175);v(243,247.2,85.5,117.4);v(243,247.2,137.4,140);
    h(227,243,85.5,87);h(227,243,116,117.4);h(227,243,137.4,138.9);h(227,243,169.5,171);
    for(const [t,b] of [[87,101.7],[101.7,116],[138.9,153.6],[153.6,169.5]])wardrobes.push(box(227.6,t,243,b));
    slidingAccess.push(line(245,117.4,245,137.4,2));
    h(323.7,334.6,0,2);v(323.7,325.7,2,15.9);h(325.7,329.1,13.9,15.9);
    h(329.1,332.6,12.1,13.9);v(329.1,331.1,13.9,140);v(332.6,334.6,2,140);
    serviceVoids.push(box(325.7,2,332.6,12.1),box(325.7,12.1,329.1,13.9),box(331.1,13.9,332.6,140));
    v(158.7,164.5,174.2,179.6);v(198.6,204.2,174.2,179.6);
    h(164.5,198.6,174.2,176.5);v(158.7,164.5,200.3,204);v(198.6,204.2,200.3,204);
    const halls=[...level.halls??[],line(161.6,179.6,161.6,200.3,2),line(201.4,179.6,201.4,200.3,2)];
    floor('bath',box(167,85,199,168.3),box(198.8,117.3,201.4,137.5));
    floor('bedroom',box(201.4,85.3,243.2,172.6),box(242.8,117.2,247.5,137.6),box(247,13.8,329.3,140.3));
    floor('kitchen',box(157,179.5,166,200.4),box(164.4,176.3,199,204.3),box(198,179.5,205,200.4),
      box(204,172.6,243.1,221.2),box(203.5,221,232.4,280.6),box(231.9,221,234,240));
    // Guest WC, washer and rear washroom.
    v(158.7,164.2,204,275);h(164.2,166,204,208);h(187.2,204.2,204,206.3);
    v(187.2,189.3,206.3,218);h(189.3,198.6,206.3,218);
    v(198.6,204.2,206.3,250.8);h(164.2,198.6,248.3,250.8);
    v(201.5,204.2,250.8,256);v(201.5,204.2,273.5,275);h(158.7,204.2,275,282.3);
    doors.push(line(166,205.2,187.2,205.2,2.4),line(202.85,273.5,202.85,256,2.7));
    floor('bath',box(164,205,199,249));floor('laundry',box(164,250,203.5,275.2));
    for(const [t,b] of [[175,190],[190,204],[204,217]])consoles.push(box(243,t,231.7,b));
    h(231.7,243,217,221);h(204.2,205.7,278.5,282.3);h(226,233.8,278.5,282.3);h(233.8,243,280.2,282.3);
    doors.push(line(226,280.4,205.7,280.4,3.8));
    v(158.7,165.9,282.3,359.4);v(198,204.2,282.3,301.2);v(198,204.2,321,334);
    slidingAccess.push(line(201,301.2,201,321,2));
    h(165.9,170.1,321,323.8);h(185.1,198,321,323.8);v(185.1,192,323.8,359.4);
    h(192,198,323.8,334);h(165.9,185.1,357.7,359.4);
    doors.push(line(185.1,322.4,170.1,322.4,2.8));
    h(158.7,204,359.4,362.4);h(227,243,359.4,362.4);
    slidingAccess.push(line(204,360.9,227,360.9,2));
    for(const [t,b] of [[282.3,308],[308,333],[333,359.4]])wardrobes.push(box(228,t,243,b));
    floor('bath',box(165.7,282.1,198.3,322.5),box(198,301,201,321.3),box(165.7,322,185.4,358));
    floor('bedroom',box(201,280.6,243.4,360.1),box(192,333.8,202,359.6),box(204,359,227,362.7));
    // Main bath, service slot between shower and WC and double wardrobe.
    h(243,329.1,140,144.3);v(327.7,334.6,144.3,363.4);h(329.1,334.6,140,144.3);
    v(243,248,144.3,217);v(303.2,305.8,144.3,145.5);v(303.2,305.8,160.5,200.2);v(303.2,305.8,215.2,217);
    h(305.8,327.7,176.2,178.5);h(305.8,327.7,182.2,184.5);
    serviceVoids.push(box(305.8,178.5,327.7,182.2));
    doors.push(line(304.5,145.5,304.5,160.5,2.6),line(304.5,215.2,304.5,200.2,2.6));
    h(243,260.5,217,221);h(281.3,327.7,217,221);slidingAccess.push(line(260.5,219,281.3,219,2));
    v(231.6,233.8,239,254.5);h(233.8,243.2,239,250);h(233.8,258,250,253);
    v(254.8,258,221,250);v(231.6,233.8,274.5,278.5);h(233.8,264,277,280.2);h(283.8,327.7,277,280.2);
    doors.push(line(232.7,239,232.7,221,2.2),line(232.7,254.5,232.7,274.5,2.2));
    slidingAccess.push(line(264,278.6,283.8,278.6,2));
    for(const [x,r] of [[283.8,306],[306,327.7]]){
      wardrobes.push(across(x,236.2,r,221),across(x,261.7,r,277));
    }
    floor('bath',box(247.7,144,303.5,219),box(303,144,328,176.4),box(303,184.3,328,217.2));
    floor('kitchen',box(233.2,220.8,255,250.2));
    floor('closet',box(257.7,219,328,277.3),box(232.1,252.9,258,277.3),box(264,277,284,278.6));
    // The lining, tables and padded heads share the same rear plane.
    v(243,247.2,280.2,479.3);v(158.7,164.8,362.4,483.3);v(243,247.2,479.3,483.3);
    v(327.7,330.1,363.4,412.2);v(332.1,334.6,363.4,489.3);v(323.7,326.1,410,487);
    h(326.1,327.7,410,412.2);h(323.7,332.1,487,489.3);
    serviceVoids.push(box(330.1,363.4,332.1,412.2),box(326.1,412.2,332.1,487));
    floor('bedroom',box(247,278.6,328,412),box(164.6,362.1,243.2,481.3));
    const beds=level.beds.slice(),nightstands=level.nightstands.slice();
    const bedsideLights=[...level.bedsideLights??[]],bedsideShelves=[...level.bedsideShelves??[]];
    const headboardBackings=[...level.headboardBackings??[],box(329.1,24.2,327.1,137.4),
      box(327.7,282.4,326,402.1),box(164.8,365,166.4,472)];
    beds[bedIds[0]]=box(327.15,31.4,281.8,62.2);beds[bedIds[1]]=box(327.15,75.8,281.8,106.4);
    beds[bedIds[2]]=box(326.05,302.1,280,343);beds[bedIds[3]]=box(166.35,383.6,212.3,424.9);
    for(const [j,x,u,t,b,y] of [[0,327.12,317,63.7,73.7,68.7],[1,327.12,315.2,108.6,118.6,113.6],
      [2,326.02,316.6,284.3,300,295.4],[3,326.02,316.6,345.5,360.5,351.8],
      [4,166.38,175.8,365.5,381.3,374],[5,166.38,175.8,427.4,442.4,434.6]]){
      nightstands[standIds[j]]=box(x,t,u,b);
      const mid=(x+u)/2;
      bedsideLights.push(box(mid-4,y-4,mid+4,y+4));
    }
    bedsideShelves.push(box(316.6,345.5,326.02,400),box(175.8,427.4,166.38,469.5));
    consoles[deskIds[0]]=box(247.2,24.2,257,113.1);consoles[deskIds[1]]=box(247.2,285.4,257.1,402.2);
    consoles[deskIds[2]]=box(243,362.4,233,471.8);
    const fittedBacks=level.fittedBacks?.filter(f=>!local(f.panel));
    const fittings=level.fittings.slice();
    const refit=(kind:'wcBowl'|'vanitySingle'|'shower'|'washer',x:number,y:number,ring:Point[],showerFloor?:Point[])=>{
      const i=fittings.findIndex(f=>f.kind===kind&&near(f.ring,x,y,8));
      if(i<0)return false;
      fittings[i]={kind,room:fittings[i].room,ring,...(showerFloor?{showerFloor}:{})};return true;
    };
    if(!refit('shower',182,100,across(170,107,180,96),box(167.3,85.5,198.6,107.1))||
       !refit('vanitySingle',173,126,box(171.6,109.8,180.2,144.4))||
       !refit('wcBowl',177,158,box(171.6,153.4,185.8,162.2))||
       !refit('wcBowl',191,228,box(198.6,222.5,184.4,231.3))||
       !refit('vanitySingle',181,242,across(164.2,248.3,198.6,238))||
       !refit('washer',175,263,box(166.8,255.2,182,270.3))||
       !refit('vanitySingle',182,289,across(165.9,282.3,198,294.6))||
       !refit('wcBowl',173,310,box(165.9,305.5,180.1,314.3))||
       !refit('shower',171,345,box(165.9,343,176.9,353),box(165.9,323.8,185.1,357.7))||
       !refit('shower',316,171,across(309.3,176.2,319.3,165.2),box(305.8,144.3,327.7,176.2))||
       !refit('wcBowl',317,191,across(312.4,184.5,321.2,198.7)))continue;
    const baths=level.baths.map(q=>near(q,292,180)?box(301,160.6,282.6,200.2):q);
    const basins=level.basins.map(q=>near(q,255,162)?box(251.3,156.4,258.2,168.3):
      near(q,255,199)?box(251.3,192.6,258.2,204.6):q);
    const insetCounters=level.insetCounters.map(q=>near(q,254,180)?box(248,144.3,260.5,216.9):q);
    const openings=level.openings?.filter(w=>!inside(w.a));
    const thresholds=[...level.thresholds??[],line(161.35,51,161.35,77.2,2)];
    const panelTracks=[...level.panelTracks??[],line(201.4,117.4,201.4,137.4,2),line(201,301.2,201,321,2),
      line(260.5,219,281.3,219,2),line(264,278.6,283.8,278.6,2),line(204,360.9,227,360.9,2)];
    return {...level,structuralWalls:walls,footprints,kitchens,doors,ventGrilles,thresholds,panelTracks,sliders,slidingAccess,openings,halls,
      fittings,baths,basins,insetCounters,wardrobes,consoles,serviceVoids,beds,nightstands,bedsideLights,
      bedsideShelves,headboardBackings,fittedBacks,measuredFloors:{outline:slab,patches:finish}};
  }
  return level;
}
