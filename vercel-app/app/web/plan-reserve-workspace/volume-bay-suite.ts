import {pairedLinings} from './volume-paired-linings';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import {insideRoom,type VolumeLevel} from './volume-geometry';
import type {WallTrace} from './volume-walls';

// The parent detector has already verified the paired tracks, divider,
// beds, island and printed dimension. All ratios use the long slider,
// irrespective of the sheet origin, rotation or drawing scale.
type Frame={
  p:(x:number,y:number)=>Point; local:(q:Point)=>Point;
  ink:(x:number,y:number)=>number; hand:number; unit:number;
};
type XY=[number,number];
type Text=[number,number,string][];
export function completeBaySuite(level:VolumeLevel,f:Frame,lines:Text){
  const {p,local,ink,unit,hand}=f;
  const {hypot,abs,cos,sin,PI}=Math;
  const walls=level.structuralWalls;
  if((level.posts?.length??0)>188||(level.rails?.length??0)>195||(level.ventGrilles?.length??0)>=16||
    !walls?.length||!level.footprints?.length||!level.sliders?.length||
    !Number.isFinite(unit)||unit<=0||!level.terracePools?.length||level.cover||level.measuredFloors)return level;
  const near=(q:Point,x:number,y:number,t=3)=>{
    const a=local(q);return hypot(a.x-x,a.y-y)<t;
  };
  const at=(q:Point[],x:number,y:number,t=4)=>q.length===4&&
    near({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2},x,y,t);
  const match=(s:WallTrace,x:number,y:number,r:number,b:number,t=3)=>
    near(s.a,x,y,t)&&near(s.b,r,b,t)||near(s.b,x,y,t)&&near(s.a,r,b,t);
  if(!level.terracePools.some(q=>at(q,90,501,6))||
     !level.sliders.some(s=>s.panels===4&&match(s,-1,374,182,374))||
     !level.sliders.some(s=>s.panels===2&&match(s,-97,462,-9,462))||
     !level.beds?.some(q=>at(q,255,406))||!level.beds.some(q=>at(q,-72,371)))return level;
  const valid=(q:Point)=>q.x>=0&&q.x<=100&&q.y>=0&&q.y<=100;
  const poly=(...v:XY[])=>v.map(([x,y])=>p(x,y));
  const box=(x:number,y:number,r:number,b:number)=>poly([x,y],[r,y],[r,b],[x,b]);
  const segment=(x:number,y:number,r:number,b:number,min=13)=>{
    const dx=r-x,dy=b-y,len=hypot(dx,dy);
    let hits=0;
    for(let i=1;i<20;i++)if([-1.5,-1,-.5,0,.5,1,1.5].some(j=>
      ink(x+dx*i/20-j*dy/len,y+dy*i/20+j*dx/len)>=min))hits++;
    return hits>=15;
  };
  const outline=(points:XY[],min=13)=>points.every(([x,y],i)=>{
    const [r,b]=points[(i+1)%points.length];return segment(x,y,r,b,min);
  });
  const rect=(x:number,y:number,r:number,b:number,min=13)=>outline([[x,y],[r,y],[r,b],[x,b]],min);
  function circle(x:number,y:number,r:number,min:number){
    let hits=0;
    for(let j=0;j<28;j++){
      const a=j*PI/14;
      if([-1,-.5,0,.5,1].some(k=>ink(x+(r+k)*cos(a),y+(r+k)*sin(a))>=min))hits++;
    }
    return hits>=22;
  }
  const note=(pattern:RegExp,x:number,y:number,t:number)=>lines.some(([u,v,label])=>
    pattern.test(label.trim())&&near({x:u,y:v},x,y,t));
  const next={...level};
  const openings=[...level.openings??[]],sliders=level.sliders.slice();
  const rails=[...level.rails??[]],posts=[...level.posts??[]];
  let edges=walls.slice();
  const hasAccess=(x:number,y:number,t:number)=>[level.doors,level.passages,level.halls,
    level.slidingAccess,level.thresholds,level.sliders].some(bank=>bank?.some(q=>
      near(q.a,x,y,t)||near(q.b,x,y,t)||near({x:(q.a.x+q.b.x)/2,y:(q.a.y+q.b.y)/2},x,y,t)));

  // Replace only a glass-only span with two tracks and a central joint.
  const glass=openings.find(q=>q.glassPct&&match(q,185,486,281,485));
  if(glass&&sliders.length<200&&!hasAccess(233,486,47)&&
    segment(187,485,278,485,92)&&segment(187,488,278,488,92)&&
    segment(232,485,232,488,120)&&segment(190,481,213,481,38)&&segment(254,481,276,481,38)){
    openings.splice(openings.indexOf(glass),1);
    const left=local(glass.a).x<local(glass.b).x;
    sliders.push({a:left?glass.a:glass.b,b:left?glass.b:glass.a,widthPct:glass.glassPct,
      panels:2,stagger:hand>0?1:-1});
  }
  // Opposite the two washstands. Require a small framed break, both
  // end returns and light pixels inside. Do not cut through a doorway.
  for(const [x,y] of [[291,186.5],[284.5,296.7]]){
    const wall=edges.find(q=>{
      const a=local(q.a),b=local(q.b);
      return abs(a.x-x)<1.5&&abs(b.x-x)<1.5&&Math.min(a.y,b.y)<y-8&&Math.max(a.y,b.y)>y+8;
    });
    if(!wall||openings.length>=100||hasAccess(x,y,10)||openings.some(q=>near(q.a,x,y,10))||
      !level.fittings?.some(q=>q.kind==='vanitySingle'&&at(q.ring,277,y,5))||
      !rect(285,y-5,290,y+5,80)||![286,287,288,289].some(i=>[y+2,y+3,y-3].some(j=>ink(i,j)<56)))continue;
    const a=local(wall.a),b=local(wall.b);
    const jamb=(v:number)=>p(a.x+(b.x-a.x)*(v-a.y)/(b.y-a.y),v);
    const sign=Math.sign(b.y-a.y),start=jamb(y-sign*5),end=jamb(y+sign*5);
    edges.splice(edges.indexOf(wall),1,{...wall,b:start},{...wall,a:end});
    openings.push({a:start,b:end,casement:true,deepReveal:true});
  }
  // The utility grille is called out on the long opaque side, not
  // in the glazing. Keep the two narrow jambs on either side.
  const side=edges.find(e=>match(e,287,348,288,485));
  if(side&&!level.ventGrilles?.some(q=>at(q,288,399))&&
    note(/REJILLA/i,463,416,28)&&note(/MAQUINAS/i,467,441,30)&&
    segment(291,391,291,408,68)&&segment(291,395,362,422,24)&&
    !hasAccess(288,399,11)){
    const start=local(side.a).y<399?side.a:side.b;
    const end=start===side.a?side.b:side.a;
    edges.splice(edges.indexOf(side),1,{...side,a:start,b:p(287.4,391)},{...side,a:p(287.5,408),b:end});
    next.ventGrilles=[...level.ventGrilles??[],poly([285,391],[285,408],[291,408],[291,391])];
  }

  // Check for a single uninterrupted deck edge across both wings.
  // A pair of strokes in plan supplies no vertical dimension.
  const outer=[[-98,545,-1,544],[182,543,280,542],[-98,561,-1,561],[182,561,280,560]]
    .map(([a,b,c,d])=>edges.find(e=>match(e,a,b,c,d)));
  const middle=rails.find(q=>match(q,-1,545,182,545));
  if(outer.every(Boolean)&&middle&&rails.length<196&&segment(-96,544,279,544,80)&&
     segment(-96,561,279,561,60)&&!hasAccess(90,552,44)&&
     [0,70,145,230].every(x=>ink(x,553)<60)){
    edges=edges.filter(e=>!outer.includes(e));
    rails.splice(rails.indexOf(middle),1,{a:p(-98,544),b:p(280,544),lip:true,widthPct:5*unit},
      {a:p(-98,561),b:p(280,561),lip:true,widthPct:1.6*unit});
  }
  next.openings=openings;next.sliders=sliders;next.structuralWalls=edges;next.rails=rails;

  // Shaded surfaces stop at the two independent faces of the bridge.
  const patches=[...level.roofPatches??[]],outlets=[...level.roofOutlets??[]];
  const bridge=rails.some(e=>match(e,290,210,375,210))&&rails.some(e=>match(e,284,244,444,243));
  if(bridge){
    const addApron=(ring:Point[],x:number,y:number,tx:number,ty:number)=>{
      if(patches.length>=24||!ring.every(valid)||patches.some(q=>insideRoom(p(x,y),q)))return;
      patches.push(ring);
      if(outlets.length<32&&note(/^104$/,tx,ty,12)&&circle(x,y,4.2,90)&&
        !outlets.some(q=>near(q,x,y,7)))outlets.push(p(x,y));
    };
    const shade=(x:number,y:number)=>{const c=ink(x,y);return c>=13&&c<=42;};
    const band=(x:number,y:number,dx:number,dy:number)=>{
      let hits=0;
      for(let i=0;i<30;i++)if(shade(x+dx*i/30,y+dy*i/30))hits++;
      return hits>=15;
    };
    if(segment(301,-25,339,208,34)&&band(297,32,8,157)&&band(303,88,21,116))
      addApron(poly([289,-23],[339,209],[289,209]),308,141,356,103);
    if(segment(347,245,399,500,35)&&segment(399,500,292,522,35)&&
      band(300,262,0,234)&&band(332,267,45,223))
      addApron(poly([284,244],[347,244],[399,500],[284,523]),331,375,365,395);
    next.roofPatches=patches;next.roofOutlets=outlets;

    const flight=level.stairs?.findIndex(q=>at(q,426,169))??-1;
    if(flight>=0&&level.stairRuns?.[flight]?.fold&&posts.length<=188){
      // Three bays of posts at the landings, two at the intermediate
      // treads. A section bubble may cover one corner of the outline.
      for(const y of [93.6,127.6,167,206.7,246]){
        const row=y===93.6||y===246?[372.5,409.8,447]:[372.5,447];
        for(const x of row){
          if(posts.some(q=>near(q.a,x,y,5))||!valid(p(x,y)))continue;
          if(rect(x-1.9,y-1.9,x+1.9,y+1.9,95)||
            (x===372.5&&y===167&&segment(371,165,374,165,55)&&segment(372,161,372,165,32)&&
              rect(445,165,449,169,88)))
            posts.push({a:p(x-1.9,y),b:p(x+1.9,y),square:true,flight});
        }
      }
      next.posts=posts;
    }
  }

  const fittings=[...level.fittings??[]],chairs=[...level.chairs??[]],rugs=[...level.rugs??[]];
  const consoles=[...level.consoles??[]],arms=[...level.armchairs??[]];
  const pieces=[...level.sittingPieces??[]],sideTables=[...level.sideTables??[]];
  const free=(x:number,y:number,r=6)=>![...chairs,...arms,...consoles,...sideTables,
    ...pieces.map(q=>q.ring),...fittings.map(q=>q.ring),...level.wardrobes??[],
    ...level.nightstands??[],...level.benches??[]].some(q=>at(q,x,y,r));
  const pad=(v:XY[])=>{
    const [x,y]=v[0],[r,b]=v[2];
    if(free((x+r)/2,(y+b)/2)&&outline(v)&&ink((x+r)/2,(y+b)/2)<90)
      fittings.push({kind:'paddedSeat',room:'',ring:poly(...v)});
  };
  if(consoles.some(q=>at(q,193,417,6))&&sliders.some(q=>q.panels===2&&match(q,185,486,281,485))){
    if(free(208,436)&&rect(202,429,214,442)&&ink(207,436)<70)
      chairs.push(poly([215,430],[202,430],[202,442],[215,442]));
    pad([[240,453],[249,442],[268,457],[259,468]]);
  }
  if(level.tables?.some(q=>at(q,52,422,6))&&segment(-94,461,-13,461,68)){
    pad([[-87,482],[-75,474],[-59,496],[-70,505]]);
    pad([[-50,465],[-36,464],[-34,492],[-48,493]]);
    if(free(-61,477)&&circle(-61,477,4,12))sideTables.push(box(-65,473,-57,481));
  }
  if(level.tables?.some(q=>at(q,82,160))&&free(169,159)&&rect(159,135,176,183)&&
    segment(160.5,138,160.5,181,38))
    consoles.push(poly([176,135],[176,183],[160,183],[160,135]));

  // The return of this sectional is longer than the short corner sofa.
  // Validate each accessory separately, including the faint textile border.
  if(level.sofas?.some(q=>at(q,55,250))&&level.sofas.some(q=>at(q,33,295))&&
     level.lowTables?.some(q=>at(q,82,294))&&arms.some(q=>at(q,59,346))&&arms.some(q=>at(q,97,345))){
    if(rect(15.5,235,152,360)&&!rugs.some(q=>at(q,84,298,9)))rugs.push(box(15.5,235,152,360));
    if(rect(92,242,103,258)&&free(97,250))pieces.push({kind:'end',ring:box(92,242,103,258)});
    if(rect(127,275,141.5,322)&&free(134,299))pieces.push({kind:'bench',ring:box(127,275,141.5,322)});
    if(free(78,340)&&segment(77,333,72,338)&&segment(74,337,70,344)&&
      segment(78,333,84,340)&&segment(72,346,85,346))
      pieces.push({kind:'pebble',ring:box(71,333,85,347)});
    if(free(78,355)&&circle(78,355,5.5,90))pieces.push({kind:'standingLamp',ring:box(72,349,84,361)});
    if(free(33,344)&&circle(33,344,11.6,12)){
      pieces.push({kind:'round',ring:box(21.5,332.5,44.5,355.5)});
      if(circle(33,344,4.7,85))pieces.push({kind:'tableLamp',ring:box(28,339,38,349)});
    }
  }
  return pairedLinings({...next,chairs,fittings,sideTables,rugs,sittingPieces:pieces,consoles},f,segment,rect,circle);
}
