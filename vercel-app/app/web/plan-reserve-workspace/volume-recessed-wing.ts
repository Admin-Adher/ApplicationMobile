import {completeBaySuite} from './volume-bay-suite';
import {dimensionSpan,shadedApron} from './volume-glazed-rim';
import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import {insideRoom,type VolumeLevel} from './volume-geometry';
import type {WallTrace} from './volume-walls';

// Register a narrow through-suite by its glazing span. Coordinates in this
// frame are ratios to a single bay, independent of page size and bearing.
function frame(sheet:SheetPixels,bay:WallTrace,hand:number,span=74){
  const {width:w,height:h,pixels}=sheet;
  const u=(bay.b.x-bay.a.x)*w/(100*span),v=(bay.b.y-bay.a.y)*h/(100*span);
  const scale=Math.hypot(u,v);
  const p=(x:number,y:number)=>({x:bay.a.x+(x*u-hand*y*v)*100/w,y:bay.a.y+(x*v+hand*y*u)*100/h});
  const local=(q:Point)=>{
    const x=(q.x-bay.a.x)*w/100,y=(q.y-bay.a.y)*h/100;
    return {x:(x*u+y*v)/(scale*scale),y:hand*(y*u-x*v)/(scale*scale)};
  };
  const ink=(x:number,y:number)=>{
    const q=p(x,y),a=Math.floor(q.x*w/100),b=Math.floor(q.y*h/100);
    if(a<0||b<0||a>=w||b>=h)return 0;
    const c=pixels[b*w+a];
    return (c>>>24)>220?255-((c&255)+(c>>>8&255)+(c>>>16&255))/3:0;
  };
  const count=(hit:(t:number)=>boolean)=>{
    let n=0;
    for(let i=1;i<20;i++)if(hit(i/20))n++;
    return n;
  };
  const probes=[-1,-.5,0,.5,1];
  function stroke(x:number,y:number,r:number,b:number,threshold=64){
    const dx=r-x,dy=b-y,len=Math.hypot(dx,dy);
    return count(t=>probes.some(j=>ink(x+t*dx-j*dy/len,y+t*dy+j*dx/len)>=threshold))>=14;
  }
  // An isolated sill, section line or continuous partition is insufficient.
  // Look for both radii, the open sector and the curved stroke in between.
  function swing(x:number,y:number,dx:number,dy:number){
    const arc=count(t=>{
      const a=t*Math.PI/2;
      const at=(f:number)=>ink(x+dx*f*Math.cos(a),y+dy*f*Math.sin(a));
      return at(.68)<55&&probes.some(j=>at(1+j/Math.abs(dx))>35);
    });
    return arc>=13&&stroke(x,y,x+dx,y,36)&&stroke(x,y,x,y+dy,36);
  }
  return {scale,local,p,ink,stroke,swing,count};
}

export function recessedWing(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  // Each successful pass consumes a distinct opening, never the glazing it
  // just emitted. Support repeated wings without mutating the input level.
  const limit=Math.min(100,level.openings?.length??0);
  for(let i=0;i<limit;i++){
    const next=repairWing(sheet,level);
    if(next===level)break;
    level=next;
  }
  return level;
}

function repairWing(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {structuralWalls:walls,openings,doors,footprints,beds,consoles,nightstands}=level;
  const {width:w,height:h,pixels}=sheet;
  if(level.purpose||level.cover||level.measuredFloors||!walls?.length||walls.length>850||
    !openings?.length||openings.length>100||!doors||doors.length>196||!beds||!nightstands||
    !consoles||beds.length>100||consoles.length>100||nightstands.length>200||
    (level.fittings?.length??0)>314||!footprints?.length||footprints.flat().length>4096||pixels.length!==w*h||
    pixels.length>4e6||!w||!h)return level;
  const {abs,min,max,hypot}=Math;
  for(const window of openings)for(const reverse of [false,true])for(const hand of [1,-1]){
    if(window.casement)continue;
    const origin=reverse?{a:window.b,b:window.a}:window;
    const {scale,p,local,stroke,swing,count,ink}=frame(sheet,origin,hand);
    if(!(scale>.65&&scale<2.6))continue;
    const near=(q:Point,x:number,y:number,r=2)=>{const a=local(q);return hypot(a.x-x,a.y-y)<r;};
    function at(bank:Point[][],x:number,y:number,r=4){
      return bank.find(q=>q.length===4&&near({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2},x,y,r));
    }
    const bed=at(beds,21,-76),desk=at(consoles,69,-78);
    const top=at(nightstands,3,-107),bottom=at(nightstands,1,-47);
    if(!bed||!desk||!top||!bottom)continue;
    const find=(bank:WallTrace[],x:number,y:number,r:number,b:number,tol=2.2)=>bank.find(e=>
      (near(e.a,x,y,tol)&&near(e.b,r,b,tol))||(near(e.b,x,y,tol)&&near(e.a,r,b,tol)));
    const wc=find(doors,19.5,-186,34,-187),entry=find(doors,51,-282,72,-282);
    const small=find(openings,-5.5,-181,-5.5,-168),large=find(openings,-5.5,-274,-5.5,-261);
    if(!wc||!entry||!small||!large)continue;
    // Require a continuous footprint, the existing service spine and the
    // two jambs. Reject conflicting geometry instead of drawing over it.
    if(![[-1,-174],[15,-267],[35,-340],[25,-70],[59,-300],[60,-394],[71,-22]].every(([x,y])=>
      footprints.reduce((on,q)=>on!==insideRoom(p(x,y),q),false)))continue;
    // Compare the support of a band, not the number or direction of the
    // segments making it up. A split or merged face is common on exports.
    const remove=new Set<WallTrace>();
    function supported(x:number,y:number,r:number,b:number,tolerance=2.2){
      const dx=r-x,dy=b-y,len=hypot(dx,dy);
      const project=(point:Point)=>{
        const t=local(point),u=t.x-x,v=t.y-y;
        return {offset:abs(u*dy-v*dx)/len,run:(u*dx+v*dy)/len};
      };
      const pieces:{lo:number;hi:number;wall:WallTrace}[]=[];
      for(const wall of walls!){
        const a=project(wall.a),z=project(wall.b);
        const lo=min(a.run,z.run),hi=max(a.run,z.run);
        if(max(a.offset,z.offset)>tolerance||lo< -tolerance||hi>len+tolerance||
          hi-lo<min(.5,len*.25)||abs(a.offset-z.offset)>max(1.3,(hi-lo)*.12))continue;
        pieces.push({lo,hi,wall});
      }
      let end=0;
      for(const {lo,hi,wall} of pieces.sort((a,b)=>a.lo-b.lo)){
        if(lo>end+tolerance||lo<end-tolerance||hi<=end)return false;
        remove.add(wall);end=hi;
      }
      return end>0&&end>=len-tolerance;
    }
    const bands=[
      [76,-271,76,5],[-7,-168,-7,15],[66,-406,66,-319],[-2,0,0,0],[74,0,82,0],
      [-8,-261,-8,-181],[45,-282,47,-212],[38,-187,34,-187],[19.5,-186,-10,-185],
      [-10,-162,38,-164],[43,-366,43,-319],[38,-209,38,-164],[-10,-9,-10,37],
      [4,-365,43,-366],[-8,-405,66,-405],[-8,-282,53,-282],[83,-410,83,-381],
      [76,-71,81,-73],[-8,-405,-8,-319],[-8,-282,-8,-274],
    ];
    if(!bands.every(([x,y,r,b])=>supported(x,y,r,b)))continue;
    const crosses=({a,b}:WallTrace)=>{
      const x=local(a),y=local(b);
      return max(x.x,y.x)>-8&&min(x.x,y.x)<76&&max(x.y,y.y)>-404&&min(x.y,y.y)<1;
    };
    if(walls.some(e=>!remove.has(e)&&crosses(e))||
      [doors,openings,level.sliders,level.passages,level.halls,level.jambs,level.thresholds,level.rails,
        level.slidingAccess,level.suiteAccess,level.sideAccess,level.panelTracks,level.posts]
        .some(g=>g?.some(e=>e!==window&&e!==small&&e!==large&&e!==wc&&e!==entry&&crosses(e))))continue;
    const busy=(ring:Point[])=>ring.some((a,i)=>crosses({a,b:ring[(i+1)%ring.length]}));
    if([level.stairs,level.serviceVoids,level.liftWells,level.baths,level.toilets,level.basins,
      level.wardrobes,level.chairs,level.armchairs,level.deskLights,level.bedsideLights,level.bedsideShelves,beds,consoles,nightstands]
      .some(g=>g?.some(q=>q!==bed&&q!==desk&&q!==top&&q!==bottom&&busy(q)))||
      level.fittings?.some(f=>busy(f.ring)&&!(f.kind==='washer'&&near(f.ring[0],6,-367,3))))continue;
    // A thick stripe through the clear width is not a door, even if a
    // nearby annotation happens to provide a matching arc.
    if([[19.5,37.5,-319.5],[46,64,-319.5],[19.8,34.3,-232.5]].some(([x,r,y])=>
      count(t=>ink(x+t*(r-x),y-1.6)>120&&ink(x+t*(r-x),y+1.6)>120)>11))continue;
    if(!swing(37.4,-319,-18,-18)||!swing(46,-319,18,-18)||
       !swing(15,-289.5,24.5,-24.5)||!swing(34.3,-232.7,-14.5,-14.5))continue;
    const edges=[
      [3,-365,41,-365],[40,-361,40,-322],[3,-330,18,-330],[66,-399,66,-323],
      [16,-283,49,-283],[47,-278,47,-234],[-1,-232,18,-232],[36,-232,45,-232],
      [39,-207,39,-188],[-2,-163,35,-163],[-4,-122,48,-122],[71,-122,75,-122],
      [75,-235,75,-135],[68,-20,68,-11],[69,-11,80,-11],[1,0,73,0],
    ];
    if(!stroke(11,-5.5,26,-5.5,36)||!stroke(58,-5.5,72,-5.5,36)||!edges.every(([x,y,r,b])=>stroke(x,y,r,b,92)))continue;
    const box=(x:number,y:number,r:number,b:number)=>[p(x,y),p(r,y),p(r,b),p(x,b)];
    const along=(x:number,y:number,r:number,b:number)=>[p(x,y),p(x,b),p(r,b),p(r,y)];
    const line=(x:number,y:number,r:number,b:number,g:number)=>({a:p(x,y),b:p(r,b),widthPct:g*scale*100/w});
    const out=walls.filter(e=>!remove.has(e));
    const horizontal=(x:number,r:number,y:number,b:number)=>out.push(line(x,(y+b)/2,r,(y+b)/2,b-y));
    const vertical=(x:number,r:number,y:number,b:number)=>out.push(line((x+r)/2,y,(x+r)/2,b,r-x));
    const voids=[...level.serviceVoids??[]];
    // Exterior returns and the offset pair at the landing.
    horizontal(-8,84,-409,-407);horizontal(1,67.5,-407,-405);
    vertical(-8,-5.5,-407,-321);vertical(1,3.8,-405,-331);
    vertical(64.5,67.5,-405,-321);vertical(81,84,-407,-381);
    horizontal(67.5,84,-381,-379);horizontal(3.8,45,-367,-364);
    vertical(37.5,40.5,-364,-321);vertical(42.5,45,-364,-321);
    voids.push(box(40.5,-364,42.5,-321));
    horizontal(1,19.5,-331,-329);vertical(17.5,19.5,-329,-321);
    horizontal(-8,19.5,-321,-318);horizontal(37.5,46,-321,-318);
    horizontal(64,83,-321,-318);vertical(78,83,-318,-311);
    vertical(14,16,-318,-314);vertical(14,16,-289.5,-284.5);
    horizontal(-8,51,-284.5,-281.5);horizontal(72,83,-284.5,-281.5);
    vertical(78,83,-291,-284.5);
    // Keep the side windows, bath reveal and both service pockets hollow.
    vertical(-8,-3,-281.5,-274);vertical(-8,-3,-261,-181);vertical(-8,-3,-168,-164);
    vertical(45,50,-281.5,-231);horizontal(-3,19.8,-234,-231);horizontal(34.3,45,-234,-231);
    vertical(37,40,-209,-162);horizontal(40,49,-209,-206);vertical(47,49,-206,-187);
    horizontal(40,49,-187,-185);vertical(40,49,-185,-170);
    voids.push(box(40,-206,47,-187));
    horizontal(-3,19.5,-187,-184);horizontal(34,37,-187,-184);
    horizontal(-8,40,-164,-161);vertical(47,49,-170,-144);horizontal(40,47,-162,-160);
    voids.push(box(40,-170,47,-162));
    // Leave an open route beside the partition and a solid pier at the bay.
    vertical(-8,-4,-161,-2);vertical(-10,-8,-9,37);
    vertical(75,83,-281.5,-2);
    horizontal(-4,49,-123,-120);horizontal(71,75,-123,-120);
    horizontal(68,75,-20,-10);horizontal(-8,0,-2,2);horizontal(74,83,-2,2);
    voids.push(box(-5.5,-407,1,-321));
    const nextDoors=doors.filter(e=>e!==wc&&e!==entry);
    nextDoors.push(line(19.5,-319.5,37.5,-319.5,3),line(46,-319.5,64,-319.5,3),
      line(15,-314,15,-289.5,2),line(51,-283,72,-283,3),
      line(19.8,-232.5,34.3,-232.5,3),line(19.5,-185.5,34,-185.5,3));
    // Test the weaker fixture strokes separately. The dashed section crossing
    // both bowls must never count as a wall or as evidence for another basin.
    const faint=(x:number,y:number,r:number,b:number)=>stroke(x,y,r,b,13);
    const fixtures=[...level.fittings??[]];
    const pan=(x:number,y:number)=>{
      if(stroke(x,y-4,x+8,y-4,38)&&stroke(x,y+4,x+8,y+4,38)&&
        count(t=>ink(x+8+4*Math.sin(t*Math.PI),y+4*Math.cos(t*Math.PI))>20)>=8)
        fixtures.push({kind:'wcBowl',room:'',ring:along(x,y-4,x+12,y+4)});
    };
    pan(3.9,-341);pan(-2.8,-174);
    if(faint(5,-353,37,-353)&&faint(23,-360,34,-360)&&faint(23,-355,34,-355))
      fixtures.push({kind:'vanityRight',room:'',ring:box(3.9,-364,37.4,-353),basinSpan:[.57,.93]});
    if(faint(10,-228,10,-189)&&faint(2,-221,2,-211)&&faint(2,-201,2,-191))
      fixtures.push({kind:'vanityDouble',room:'',ring:along(-3,-231,10,-187)});
    if(faint(3,-276,35,-276)&&faint(3,-261,35,-261)&&faint(1,-256,44,-256)&&faint(9,-273,32,-273))
      fixtures.push({kind:'bathTub',room:'',ring:box(2,-277,41,-260)});
    const cupboards=[...level.wardrobes??[]];
    if(faint(-2,-145,46,-145)&&faint(21,-160,21,-146))
      cupboards.push(box(-3,-161,21,-145),box(21,-161,47,-145));
    if(faint(68,-378,68,-324)&&faint(69,-324,81,-324))cupboards.push(along(81,-379,68,-321));
    const lights=[...level.bedsideLights??[]];
    const desks=consoles.slice(),lamps=[...level.deskLights??[]],chairs=[...level.chairs??[]];
    const stands=nightstands.slice();
    const disc=(x:number,y:number)=>count(t=>{
      const a=t*Math.PI*2;
      return [2.4,3.4,4].some(r=>ink(x+r*Math.cos(a),y+r*Math.sin(a))>57);
    })>=13;
    for(const [stand,y,b,cy] of [[top,-117,-100,-107],[bottom,-53,-13,-47]] as const){
      if(!disc(2,cy)||!faint(7,y+1,7,b-1))continue;
      stands[stands.indexOf(stand)]=box(-3,y,7,b);
      lights.push(box(-2,cy-4,6,cy+4));
    }
    if(faint(64.5,-96,64.5,-21)&&faint(65,-20,74,-20)){
      desks[desks.indexOf(desk)]=box(75,-99,64.5,-20);
      if(disc(69,-50))lamps.push(box(73,-54,65,-46));
      if(faint(54,-42,54,-37)&&faint(58,-44,64,-44)&&faint(58,-33,64,-33))
        chairs.push(box(53,-44,64,-33));
    }
    if(faint(11,-32,28,-45)&&faint(28,-45,35,-36)&&faint(35,-36,18,-23)&&faint(18,-23,11,-32))
      fixtures.push({kind:'paddedSeat',room:'',ring:[p(11,-32),p(18,-23),p(35,-36),p(28,-45)]});
    const wet=[...level.bathInsets??[],box(3.8,-364,37.5,-321),box(-3,-281.5,45,-234),
      box(-3,-231,37,-187),box(-3,-184,37,-164)];
    return {...level,structuralWalls:out,doors:nextDoors,serviceVoids:voids,fittings:fixtures,
      openings:openings.filter(e=>e!==window).map(e=>e===small||e===large?{...e,casement:true}:e),
      sliders:[...level.sliders??[],{...line(0,0,74,0,3.6),panels:2}],
      wardrobes:cupboards,nightstands:stands,bedsideLights:lights,
      consoles:desks,deskLights:lamps,chairs,bathInsets:wet,
      bedroomInsets:[...level.bedroomInsets??[],box(-4,-161,75,-2),box(49,-231,75,-161)],
      utilityInsets:[...level.utilityInsets??[],box(3.8,-405,64.5,-367),box(45,-367,64.5,-321)]};
  }
  return level;
}

// A twin bedroom can inherit the four leaves of the adjacent kitchen.
// Check the two tracks, both beds and the narrow partition behind the desk.
export function doubleFront(sheet:SheetPixels,level:VolumeLevel,lines:[number,number,string][]=[]):VolumeLevel {
  const {sliders,beds,kitchens,structuralWalls:walls}=level;
  const {width:w,height:h,pixels}=sheet;
  if(level.purpose||level.cover||level.measuredFloors||!sliders?.length||sliders.length>64||
    !beds?.length||beds.length>100||!kitchens?.length||kitchens.length>24||!walls?.length||
    walls.length>850||!w||!h||pixels.length!==w*h||pixels.length>4e6)return level;
  const {min,max,hypot}=Math;
  for(const wide of sliders)for(const a of [wide.a,wide.b])for(const hand of [1,-1]){
    if(wide.panels!==4)continue;
    const {p,local,scale,ink,count,swing}=frame(sheet,{a,b:a===wide.a?wide.b:wide.a},hand,180);
    if(!(scale>.62&&scale<2.6))continue;
    const near=(q:Point,x:number,y:number,t=3)=>{const r=local(q);return hypot(r.x-x,r.y-y)<t;};
    const matches=(e:WallTrace,x:number,y:number,r:number,s:number,t=3)=>
      (near(e.a,x,y,t)&&near(e.b,r,s,t))||(near(e.b,x,y,t)&&near(e.a,r,s,t));
    const short=sliders.find(q=>q!==wide&&q.panels===4&&matches(q,185,0,288,0,4));
    if(!short)continue;
    const center=(q:Point[])=>({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2});
    if(!kitchens.some(k=>k.top.length===4&&k.seats?.length===4&&near(center(k.top),82,63,7))||
      ![46,97].every(y=>beds.some(q=>q.length===4&&near(center(q),255,y,6)))||
      !level.consoles?.some(q=>q.length===4&&near(center(q),192,71,5)))continue;
    const find=(x:number,y:number,r:number,s:number,t=3)=>walls.find(q=>matches(q,x,y,r,s,t));
    const rim=find(62,-21,291,-21,5),spine=find(179,46,186,225,4),back=find(185,0,183,130,4);
    const outer=find(287,35,287,149,4),top=find(288,-4,288,33),overlap=find(287,10,286,83,4);
    const full=find(288,1,287,149,4);
    const join=find(-2,-21,-2,10),sill=find(167,135,202,135),end=find(287,137,231,136,4);
    if(!rim||!spine||!back||!(full||outer&&top&&overlap)||!join||!sill||!end)continue;
    const crosses=(e:WallTrace)=>{
      const i=local(e.a),j=local(e.b);
      return max(i.x,j.x)>164&&min(i.x,j.x)<186&&max(i.y,j.y)>3&&min(i.y,j.y)<133;
    };
    if([level.openings,level.doors,level.passages,level.halls,level.slidingAccess,level.thresholds,sliders]
      .some(bank=>bank?.some(crosses))||walls.some(e=>e!==spine&&e!==back&&crosses(e)))continue;
    const stroke=(x:number,y:number,r:number,s:number)=>count(t=>
      [-2,-1.5,-1,-.5,0,.5,1,1.5,2].some(d=>ink(x+t*(r-x)+(x===r?d:0),y+t*(s-y)+(y===s?d:0))>80))>=15;
    if(!stroke(167,15,167,134)||!stroke(167,14,181,14)||!stroke(184,4,184,132)||
      !stroke(286,10,286,130)||!stroke(0,-22,62,-22)||!stroke(188,0,278,0))continue;
    const removed=new Set([rim,spine,back,outer,top,overlap,full]);
    const next=walls.filter(q=>!removed.has(q));
    const line=(x:number,y:number,r:number,s:number,width:number)=>
      next.push({a:p(x,y),b:p(r,s),widthPct:width*scale*100/w});
    const left=(e:WallTrace)=>local(e.a).x<local(e.b).x?e.a:e.b;
    const high=(e:WallTrace)=>local(e.a).y<local(e.b).y?e.a:e.b;
    const joint=local(high(join)),base=local(left(sill)),edge=local(left(end)===end.a?end.b:end.a);
    const detail=(level.rails?.length??0)<=195&&stroke(1,-7,275,-7)&&stroke(278,-18,278,-5)&&stroke(286,-16,286,-5)
      &&stroke(0,7,177,7)&&stroke(186,2,275,2);
    const rails=[...level.rails??[]];
    const lip=(x:number,y:number,r:number,s:number,width:number)=>
      rails.push({a:p(x,y),b:p(r,s),lip:true,widthPct:width*scale*100/w});
    const leftFace=joint.x+(join.widthPct??0)*w/(200*scale);
    const startX=detail&&Math.abs(leftFace)<1?leftFace:0;
    const span=detail&&stroke(2,20,177,20)?dimensionSpan(lines,level,local,p):undefined;
    const endX=span?startX+span:180;
    const outside=local(left(rim)===rim.a?rim.b:rim.a);
    const apron=detail?shadedApron({ink,p},outside.x,joint.y-2,level):undefined;
    const exterior=apron&&!(level.roofPatches??[]).some(r=>insideRoom(apron.patch[1],r)||
      insideRoom(apron.patch[0],r))&&!(level.footprints??[]).some(r=>insideRoom(apron.patch[1],r));
    if(detail){
      // A horizontal plan alone does not establish a full-height opaque
      // wall outside the tracks. Show the two outlines at slab level.
      lip(joint.x,joint.y,edge.x,joint.y,2);
      lip(0,-7,278,-7,1.3);
      lip(278,joint.y,278,-4,2);
      lip(278,-4,edge.x,-4,2);
      lip(edge.x,joint.y,edge.x,0,2);
      line(edge.x,0,edge.x,edge.y,4);
    }else{
      line(joint.x,joint.y,edge.x,joint.y,2);
      line(edge.x,joint.y,edge.x,edge.y,4);
    }
    line(278,0,edge.x,0,4);
    line(endX,0,185,0,3);
    line(181.5,0,181.5,14.5,3);
    line(base.x,14.5,181.5,14.5,3);
    line(base.x,14.5,base.x,base.y,3);
    line(184,0,184,46,2);
    line(181.5,46,181.5,base.y,7);
    const tail=high(spine)===spine.a?spine.b:spine.a;
    next.push({...spine,a:p(181.5,base.y),b:tail});
    const serviceVoids=[...level.serviceVoids??[],
      [p(base.x+1.5,16),p(183,16),p(183,46),p(base.x+1.5,46)],
      [p(base.x+1.5,46),p(178,46),p(178,base.y-1),p(base.x+1.5,base.y-1)]];
    const start=left(short)===short.a;
    let doors=level.doors;
    // The landing below a paired frontage may lead to another suite.
    // Require all three door swings independently of the glazing evidence.
    const divider=find(233,280,233,357,4),floor=find(229,351,285,349,4);
    const jamb=find(230,238,230,258,4),landing=find(230,245,283,245,4);
    const inLower=(e:WallTrace)=>{
      const i=local(e.a),j=local(e.b);
      return max(i.x,j.x)>164&&min(i.x,j.x)<280&&max(i.y,j.y)>252&&min(i.y,j.y)<346;
    };
    if(doors&&doors.length<190&&divider&&floor&&jamb&&landing&&
      ![doors,level.openings,level.passages,level.halls,level.slidingAccess,level.thresholds,sliders]
        .some(bank=>bank?.some(inLower))&&
      !walls.some(e=>e!==divider&&e!==jamb&&inLower(e))&&
      swing(228.5,258.5,-24.5,24.5)&&swing(242.5,275,17,-17)&&swing(242.5,321.5,17,17)&&
      stroke(166,260,166,344)&&stroke(183,264,183,341)&&stroke(170,261,201,261)&&
      stroke(261,275,281,275)&&stroke(261,322,281,322)&&stroke(186,344,201,344)&&stroke(186,356,201,356)){
      next.splice(next.indexOf(divider),1);
      const bottom=local(left(floor)),upper=local(high(jamb)===jamb.a?jamb.b:jamb.a);
      line(166,260,203.5,260,3);
      line(166,260,166,362,3);
      line(166,362,183,362,3);
      line(183,261,183,362,3);
      line(183,344,202,344,3);
      line(202,344,202,356,3);
      line(202,356,183,356,3);
      serviceVoids.push([p(167.5,262),p(181.5,262),p(181.5,360),p(167.5,360)]);
      line(upper.x,upper.y,232,284,5);
      line(232,309,bottom.x,bottom.y,5);
      doors=[...doors,{a:p(203.5,258.5),b:p(upper.x,upper.y),widthPct:2*scale*100/w}];
      for(const y of [275,321.5]){
        line(232,y,242.5,y,3);
        line(259.5,y,283,y,3);
        doors.push({a:p(242.5,y),b:p(259.5,y),widthPct:2.5*scale*100/w});
      }
    }
    const track=(direction:number,width:number)=>({
      stagger:(direction>0?1:-1) as 1|-1,widthPct:width*scale*100/w,
    });
    const reverse=a!==wide.a;
    const joined:VolumeLevel={...level,structuralWalls:next,serviceVoids,doors,
      ...(detail?{rails}:{}),
      ...(exterior?{roofPatches:[...level.roofPatches??[],apron.patch],
        ...(apron.drain?{roofOutlets:[...level.roofOutlets??[],apron.drain]}:{})}:{}),
      sliders:sliders.map(q=>q===wide&&detail?
        {...q,a:p(reverse?endX:startX,2),b:p(reverse?startX:endX,2),...track(hand,8)}:
        q!==short?q:{...q,a:p(start?185:278,0),b:p(start?278:185,0),panels:2,...(detail?track(-hand,4):{})})};
    if(!detail||!span)return joined;
    const axis={a:p(startX,2),b:p(endX,2)};
    const aligned=frame(sheet,axis,hand,180);
    return completeBaySuite(joined,{...aligned,hand,unit:aligned.scale*100/w},lines);
  }
  return level;
}

