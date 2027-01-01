import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import type {WallTrace} from './volume-walls';

type Frame={
  p:(x:number,y:number)=>Point; local:(q:Point)=>Point;
  ink:(x:number,y:number)=>number; unit:number;
};
type Stroke=(x:number,y:number,r:number,b:number,min?:number)=>boolean;
type Span=[number,number,number,number];
type Wall=NonNullable<VolumeLevel['structuralWalls']>[number];

// Only after registration against the long glazed bay. Identify both
// faces of each lining, the old fragments and the furniture it backs.
export function pairedLinings(level:VolumeLevel,{p,local,ink,unit}:Frame,
  segment:Stroke,rect:Stroke,circle:(x:number,y:number,r:number,min:number)=>boolean):VolumeLevel {
  const walls=level.structuralWalls;
  if(!walls?.length||walls.length>820||!level.serviceVoids?.length||!level.consoles?.length||
    !Number.isFinite(unit)||unit<=0||unit*12>=1||level.rooms.some(r=>r.confirmed))return level;
  const near=(q:Point,x:number,y:number,t=2)=>{
    const a=local(q);return Math.hypot(a.x-x,a.y-y)<t;
  };
  const at=(q:Point[],x:number,y:number,t=3)=>q.length===4&&
    near({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2},x,y,t);
  const match=(s:WallTrace,[x,y,r,b]:Span)=>near(s.a,x,y)&&near(s.b,r,b)||near(s.b,x,y)&&near(s.a,r,b);
  const across=(s:WallTrace,[l,t,r,b]:Span)=>{
    const a=local(s.a),z=local(s.b);
    return Math.max(a.x,z.x)>l&&Math.min(a.x,z.x)<r&&Math.max(a.y,z.y)>t&&Math.min(a.y,z.y)<b;
  };
  const remove=new Set<Wall>(),added:Wall[]=[];
  function replace(spans:Span[],areas:Span[]){
    const hits=new Set<Wall>();
    for(const span of spans){
      const candidates=walls!.filter(s=>match(s,span));
      if(candidates.length!==1)return false;
      hits.add(candidates[0]);
    }
    const conflicts=(s:WallTrace)=>areas.some(a=>across(s,a));
    if(hits.size!==spans.length||walls!.some(s=>!hits.has(s)&&conflicts(s))||
      [level.doors,level.passages,level.halls,level.openings,level.sliders,level.thresholds,
       level.sideAccess,level.suiteAccess,level.slidingAccess].some(bank=>bank?.some(conflicts)))return false;
    for(const wall of hits)remove.add(wall);
    return true;
  }
  const run=(x:number,y:number,r:number,b:number,g:number)=>added.push({a:p(x,y),b:p(r,b),widthPct:g*unit});
  const h=(x:number,r:number,y:number,b:number)=>run(x,(y+b)/2,r,(y+b)/2,b-y);
  const v=(x:number,r:number,y:number,b:number)=>run((x+r)/2,y,(x+r)/2,b,r-x);
  const box=(x:number,y:number,r:number,b:number)=>[p(x,y),p(r,y),p(r,b),p(x,b)];
  const along=(x:number,y:number,r:number,b:number)=>[p(x,y),p(x,b),p(r,b),p(r,y)];
  const voids=level.serviceVoids.slice(),consoles=level.consoles.slice();
  const detail:Partial<VolumeLevel>={};
  const pocket=voids.findIndex(q=>at(q,173.3,198.4));
  const buffet=consoles.findIndex(q=>at(q,168,159));
  const closet=level.wardrobes;
  if(pocket>=0&&buffet>=0&&[146,170,192].every(y=>closet?.some(q=>at(q,195,y)))&&
     level.doors?.some(s=>near(s.a,204,210)||near(s.b,204,210))&&
     segment(178,46,178,205,105)&&segment(184,46,184,217,105)&&
     segment(166,184,166,220,110)&&segment(166,221,186,221,88)&&segment(187,208,203,208,65)&&
     ink(175,194)<55&&ink(170,242)<55&&
     replace([[167.5,133,202,133],[182,44,182,133],[182,133,187,223],[182,189,182,207],
       [178.5,207,168,207],[168,207,168,189],[168,189,178.5,189],[202.5,203,202.5,209]],
       [[165,134,203,210],[165,210,188,222],[178,45,185,131]])){
    // Continuous core and separate ledges. The lower shoulder returns
    // to the jamb instead of continuing diagonally into the corridor.
    v(177.7,186.4,44.1,206);
    h(165.8,177.7,132,135.5);h(186.4,205.6,130,133.4);
    v(176.3,177.7,135.5,183.3);
    consoles[buffet]=along(176.3,135.5,160,183.3);
    h(165.7,177.7,183.3,186.5);v(165.7,169,186.5,218);
    voids[pocket]=box(169,186.5,177.7,206);
    v(172.4,186.4,206,218);
    h(165.7,186.4,218,222);h(186.4,204,203,210);
    // A small leaf and framed recess never make a walk-through door.
    if((level.wallHatches?.length??0)<32&&!level.wallHatches?.some(q=>at(q,168,211,8))&&
       rect(169,207,172,215,25)&&segment(158,215,165,215,18)&&
       segment(158,215,165,207,18)&&ink(161,212)<44){
      detail.wallHatches=[...level.wallHatches??[],along(165.1,207.3,172.4,215.4)];
    }else v(169,172.4,206,218);
  }

  const long=voids.findIndex(q=>at(q,175.2,310));
  const desk=consoles.findIndex(q=>at(q,193,416.7));
  if(long>=0&&desk>=0&&voids.length<=96&&level.chairs?.some(q=>at(q,208,436))&&
     level.doors?.some(s=>near(s.a,204,257)||near(s.b,204,257))&&
     level.sliders?.some(s=>s.panels===2&&match(s,[185,486,281,485]))&&
     level.sliders.some(s=>s.panels===4&&match(s,[-1,374,182,374]))&&
     rect(166,249,171,258,55)&&segment(183,354,183,483,80)&&segment(185,354,185,483,80)&&
     segment(180,379,180,484,80)&&segment(200,356,200,475,14)&&
     segment(196,345,205,343,65)&&segment(201,345,202,353,50)&&
     ink(172,273)<50&&ink(172,321)<50&&ink(170,242)<55&&
     replace([[167,259,204,259],[167,259,167,361],[167,361,184,361],[184,260,184,361],
       [184,343,203,343],[203,343,203,355],[203,355,184,355],[186,358,184,476],
       [182,386,183,425],[181,444,182,486],[182,486,185,486]],
       [[165,248,203,262],[165,262,187,362],[183,341,209,357],[179,357,186,372],[179,377,186,484]])){
    v(165.6,172,248.5,256.5);h(165.6,204.3,256.5,261);
    v(165.6,168.8,261,360);v(182.8,186,261,342);
    h(165.6,179.6,360,363);
    // Keep the offset return open to the recess, and the two tracks
    // separate. The short diagonal is a drawing detail, not a door.
    h(182.8,208,342,345.1);v(204.6,208,345.1,353);
    run(200,345,201.6,353,1.3);
    h(182.8,209,353,356.1);
    voids[long]=box(168.8,261,182.8,360);
    voids.push(box(182.8,345.1,204.6,353));
    if((level.liningInserts?.length??0)<32&&!level.liningInserts?.some(q=>at(q,172,299,9))&&
       rect(168.8,285,175.8,313,32)&&segment(178,283,178,315,35)){
      detail.liningInserts=[...level.liningInserts??[],box(168.8,285,175.8,313)];
      h(168.8,178.3,282.7,285);v(175.8,178.3,285,313);h(168.8,178.3,313,315.3);
    }
    v(182.8,185.9,356.1,360);v(179.6,185.9,360,483.7);
    h(179.6,185.2,483.7,488.7);
    consoles[desk]=along(185.9,356.1,200.3,475.1);
    // Stop the inferred parquet at the track, not at the last grid cell.
    if(level.beds?.some(q=>at(q,255,406))&&
      walls.some(s=>match(s,[232,309,229,351])||match(s,[229,351,285,349]))&&
      !level.bedroomInsets?.some(q=>at(q,236,420,30)))
      detail.bedroomInsets=[...level.bedroomInsets??[],box(185.9,356.1,284,483.5)];
    if((level.deskLights?.length??0)<100&&!level.deskLights?.some(q=>at(q,193,453,9))&&
       circle(193,453,4.5,70)&&ink(193,453)>75&&ink(193,447)<60)
      detail.deskLights=[...level.deskLights??[],box(188.4,448.4,197.6,457.6)];
  }
  if(!remove.size||!added.every(s=>[s.a,s.b].every(q=>q.x>=0&&q.x<=100&&q.y>=0&&q.y<=100)))return level;
  return {...level,...detail,serviceVoids:voids,consoles,structuralWalls:[...walls.filter(s=>!remove.has(s)),...added]};
}
