import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point,PlanAnalysis} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

// Court with paired dressing rooms, a pool deck and an open service
// recess. The outer wall provides scale and axes. Keep raw rings for
// survey comparisons. Only suppress a flood-fill artefact at display.
export function courtPockets(sheet:SheetPixels,level:VolumeLevel,notes?:PlanAnalysis['lines']):VolumeLevel{
  const {width:w,height:h,pixels}=sheet,{structuralWalls:lines,footprints}=level;
  if(level.envelope?.kind!=='garden'||level.cover||level.purpose||level.stairs?.length||
    !lines?.length||lines.length>512||!footprints||footprints.length>64||level.slabRepairs?.length||
    level.serviceVoids?.length||level.liningInserts?.length||level.rooms.some(t=>t.confirmed)||
    w*h!==pixels.length||w*h>4e6||!level.terracePools?.length||!level.decks?.length)return level;
  const outer=footprints.find(q=>q.length===12&&q[0].x<q[1].x&&q[0].y===q[1].y);
  if(!outer)return level;
  const {max,min,abs,floor,hypot}=Math;
  const a=outer[0],scale=(outer[1].x-a.x)*w/100000;
  if(!(scale>.66&&scale<1.6))return level;
  const x=(t:Point)=>(t.x-a.x)*w/100/scale,y=(t:Point)=>(t.y-a.y)*h/100/scale;
  const p=(u:number,v:number)=>({x:a.x+u*100*scale/w,y:a.y+v*100*scale/h});
  const box=(l:number,t:number,r:number,b:number)=>[p(l,t),p(r,t),p(r,b),p(l,b)];
  const near=(t:Point,u:number,v:number)=>hypot(x(t)-u,y(t)-v)<1.6;
  const edge=(u:number,v:number,r:number,b:number)=>(t:{a:Point;b:Point})=>near(t.a,u,v)&&near(t.b,r,b);
  if(!near(outer[2],1000,525)||!near(outer[4],987.5,489.5)||!near(outer[5],887.5,489.5)||
     !lines.some(t=>edge(0,1,996,1)(t)||edge(0,3,996,3)(t))||!lines.some(edge(478,66,532,66))||
     !lines.some(edge(364,65,364,118))||!lines.some(edge(493,377,493,402))||
     !lines.some(edge(886,416,886,525))||!lines.some(edge(899,410,899,489)))return level;
  const ink=(l:number,t:number,r:number,b:number)=>{
    let sum=0;
    for(let i=0;i<48;i++){
      const f=(i+.5)/48,pt=p(l+(r-l)*f,t+(b-t)*f),u=floor(pt.x*w/100),v=floor(pt.y*h/100);
      if(u<0||u>=w||v<0||v>=h)return 0;
      const col=pixels[u+w*v];
      if(col>>>24>220)sum+=255-max(col&255,col>>>8&255,col>>>16&255);
    }
    return sum/48;
  };
  const repairs:Point[][]=[];
  const match=(l:number,t:number,r:number,b:number)=>{
    const matches=footprints.filter(q=>q.length>=4&&q.length<=10&&
      abs(min(...q.map(x))-l)<1.2&&abs(max(...q.map(x))-r)<1.2&&
      abs(min(...q.map(y))-t)<1.2&&abs(max(...q.map(y))-b)<1.2);
    return matches.length===1?matches[0]:undefined;
  };
  const basin=match(480.5,48.5,488.5,64.5),aisle=match(343.5,73.5,359.5,86.5)??
    footprints.find(q=>q.length===10&&near(q[0],345.5,73.5)&&near(q[3],343.5,86.5)&&
      near(q[5],355.5,114.5)&&near(q[6],363.5,114.5)&&near(q[9],359.5,73.5)&&
      q.every(t=>x(t)>342&&x(t)<365&&y(t)>72&&y(t)<116));
  const shaft=match(478.5,378.5,489.5,395.5),fold=match(887.5,434.5,894.5,450.5);
  if(!basin||!aisle||!shaft||!fold)return level;
  // A dimension terminates in clear floor. In contrast the offset
  // chase has both a dark jamb and a short perpendicular return.
  if(ink(484,67,484,86)<110||ink(481.5,49,481.5,62)>55||
    ink(360.5,78,360.5,86)<90||ink(362,72.5,409,72.5)<110||
    ink(476,378,476,390)<125||ink(490,379,490,396)<110||
    ink(886,432,886,483)<130||ink(887,428.5,895,428.5)<50)return level;
  const affected=[basin,aisle,shaft,fold,box(169,382,184,402),box(249,123,260,143),
    box(518,123,527,143),box(591,382,619,401),box(323,487,336,518),box(411,377,478,397)];
  const blocked=(q:Point[])=>affected.some(r=>min(...q.map(x))<max(...r.map(x))-.3&&
    min(...q.map(y))<max(...r.map(y))-.3&&max(...q.map(x))>min(...r.map(x))+.3&&
    max(...q.map(y))>min(...r.map(y))+.3);
  if([level.sliders,level.doors,level.passages,level.openings,level.slidingAccess].some(g=>g?.some(t=>blocked([t.a,t.b])))||
    [level.beds,level.wardrobes,level.bayCabinets,level.consoles,level.fittings?.map(t=>t.ring)].some(g=>g?.some(blocked)))return level;
  repairs.push(basin,aisle,shaft,fold);
  // An unlinked extract can also enclose the vestibule itself between
  // dimension ticks. Require the printed label, both jambs and open floor.
  const vestibule=footprints.find(q=>q.length===24&&near(q[0],365.5,380.5)&&near(q[4],362.5,457.5)&&
    near(q[14],402.5,472.5)&&near(q[21],392.5,385.5)&&q.every(t=>x(t)>361&&x(t)<405&&y(t)>378&&y(t)<474));
  if(vestibule&&lines.some(edge(408,376,408,425))&&lines.some(edge(405,424,405,524))&&
     level.rooms.some(r=>/^vest[ií]bulo\b/i.test(r.label)&&near(r,351.3,471.6))&&
     ink(377,392,377,452)<60&&ink(366,425,399,425)<65)repairs.push(vestibule);
  const walls=lines.map(t=>{
    if(y(t.a)<0&&y(t.a)>-9&&x(t.a)>240&&x(t.a)<540&&abs(x(t.a)-x(t.b))<.2&&
       y(t.b)>28&&y(t.b)<95)return {...t,a:p(x(t.a),1)};
    if(edge(969,405,1001,405)(t)||edge(963,326,1001,326)(t))return {...t,b:p(996,y(t.b))};
    return t;
  });
  const wall=(l:number,t:number,r:number,b:number,g=2.2)=>walls.push({a:p(l,t),b:p(r,b),widthPct:g*scale*100/w});
  const voids=[box(478,378,490,396.5)];
  wall(477,377,493,377);wall(477,377,477,392.5);
  if(ink(421,390.5,475,390.5)>105&&ink(421,392.5,475,392.5)>75&&ink(421,378,421,390)>125){
    // Offset at the end of the vanity. Keep the two narrow branches
    // of the void, rather than extruding its whole bounding rectangle.
    wall(420,377,420,392.5);wall(420,391.5,477,391.5);wall(410,377,421,377);
    voids.push(box(421.3,392.65,478,396.5),box(412,378.2,418.8,396.5));
  }
  // Flanking wall pockets need a closed head and two sides. There
  // are no doors or cabinet fronts within these bands.
  if(ink(168.5,384,168.5,401)>105&&ink(183.5,384,183.5,399)>105&&ink(171,399.3,181,399.3)>70){
    wall(169,382,169,401);wall(169,400.5,184,400.5);
    voids.push(box(170.2,382.5,182,399.3));
  }
  if(ink(259,124,259,141)>95&&ink(251,123.2,258,123.2)>70){
    wall(258.3,123,258.3,146);wall(249,124,258,124);
    voids.push(box(250.4,125.3,257,142));
  }
  if(ink(518,125,518,141)>95&&ink(520,123.3,526,123.3)>70){
    wall(518,124,530,124);
    voids.push(box(520,125.3,526.8,142));
  }
  const inserts:Point[][]=[];
  if(ink(595.2,383,595.2,395)>72&&ink(615.8,383,615.8,395)>72&&ink(596,395.5,615,395.5)>75){
    inserts.push(box(595.2,382.5,615.8,395.4));
    wall(591,398,620,398,4.6);wall(591,379,620,379,5.8);
  }
  if(ink(323.2,488,323.2,516)>55&&ink(336.2,488,336.2,500)>95){
    inserts.push(box(324.8,487.5,334,517.5));
    wall(324,485,324,520);wall(335.3,485,335.3,500);wall(335.3,511,335.3,520);
  }
  if(ink(887,411,887,427)>70&&ink(895.5,412,895.5,426)>50){
    inserts.push(box(887.5,411,895.5,428.3));
    wall(886,410,898,410);wall(886,429.3,898,429.3);
  }
  // Restore the perimeter behind the folding screen. Never pave over
  // the open recess or use its empty centre as a service cupboard.
  if(ink(887,523.7,996,523.7)>150&&ink(887,518,988,518)>150&&
     ink(999,489,999,517)>130&&ink(989,489,989,517)>130){
    wall(886,520.8,995,520.8,5.8);
  }
  // A dimension chain at the open side of a garden vestibule can be
  // split into two stubs and a phantom door. Require the printed offsets,
  // both alignment notes and thin, isolated extension strokes. Preserve
  // any measured wall or unrelated opening, including the hinged leaves.
  const label=(u:number,v:number,re:RegExp)=>notes?.some(([px,py,str])=>
    re.test(str)&&hypot(x({x:px,y:py})-u,y({x:px,y:py})-v)<3);
  const loose=(u:number,v:number,r:number,b:number)=>walls.find(t=>!t.widthPct&&edge(u,v,r,b)(t));
  const across=loose(799,341,827,341),left=loose(799,341,802,341),right=loose(826,341,827,341);
  const extension=loose(831,341,886,341),run=loose(832,340,832,523);
  const leaf=level.doors?.find(t=>!t.widthPct&&edge(802,341,826,341)(t));
  const marks=across&&!leaf&&!left&&!right?[across]:!across&&leaf&&left&&right?[left,right]:[];
  let structuralWalls=walls,doors=level.doors;
  if(extension&&run&&marks.length&&notes&&notes.length<3500&&
     label(823,358,/^MANTENER$/i)&&label(867,354,/^ALINEAR$/i)&&label(813,358,/^1[.,]20$/)&&
     label(813,449,/^4[.,]90$/)&&label(775,383,/^VEST[IÍ]BULO$/i)&&
     ink(802,341,826,341)>120&&ink(802,339,826,339)<65&&ink(802,343,826,343)<65&&
     ink(832,345,832,517)>100&&ink(833.5,345,833.5,517)<60&&
     ink(835,341,870,341)>120&&ink(835,339,870,339)<65&&ink(835,343,870,343)<65){
    structuralWalls=walls.filter(t=>t!==extension&&t!==run&&!marks.includes(t));
    if(leaf)doors=doors?.filter(t=>t!==leaf);
  }
  return {...level,structuralWalls,doors,slabRepairs:repairs,serviceVoids:voids,
    ...(inserts.length?{liningInserts:inserts}:{})};
}
