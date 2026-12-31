import {footCabinet} from './volume-bed-cabinet';
import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import {insideRoom,type VolumeLevel} from './volume-geometry';
import {roomFinish} from './volume-room-finish';

type Sets={backings?:Point[][];owners?:{beds:string[];nightstands:string[];consoles:string[]};consoles?:Point[][];beds:Point[][];nightstands:Point[][];shelves:Point[][]};
type Ink=(u:number,v:number)=>number;
type Rect={lo:number;hi:number;back:number;face:number};
type Bank={bed:Rect;stands:Rect[];shelves:Rect[];score:number};
const {abs,min,max,round}=Math;
const span=(l:number,r:number)=>Array.from({length:max(0,Math.floor(r)-Math.ceil(l)+1)},(_,i)=>i+Math.ceil(l));
const fraction=(rows:number[],test:(i:number)=>boolean)=>rows.filter(test).length/rows.length;
const pale=(q:number)=>q>=33&&q<=125;

// A light, double dashed outline has seven dashes on each long side.
// Check the spaces as well as the strokes. A number or a floor grid may
// cover one corner, but cannot supply a missing row or a continuous edge.
function rail(ink:Ink,u:number,back:number,pitch:number){
  const pair=(v:number)=>min(ink(u,v),ink(u+1,v));
  if(!pale(pair(back+round(.24*pitch)))||pair(back+round(.75*pitch))>28)return 0;
  let marked=0,clear=0;
  for(let i=0;i<7;i++){
    const v=back+round((i+.25)*pitch);
    // A crossing grid makes a dash darker locally. Its lightest sample
    // must still match the intensity of a furniture stroke.
    if(pale(min(pair(v),pair(v-1),pair(v+1))))marked++;
    if(i===6)break;
    const space=back+round((i+.75)*pitch);
    if([space-1,space,space+1].filter(k=>max(ink(u,k),ink(u+1,k))<28).length>=2)clear++;
  }
  return marked>=5&&clear>=3?marked+clear:0;
}

// A narrower bed has an odd number of end dashes. The centre of the
// head is a stroke instead of a gap. A backing line can darken the
// spaces, so also check that the head strokes rise above that line.
function ends(ink:Ink,mid:number,back:number,pitch:number,narrow:boolean){
  const marked=(v:number,k:number)=>{
    const u=round(mid+pitch*k);
    return pale(ink(u,v))&&pale(ink(u-1,v))&&pale(ink(u+1,v));
  };
  const broken=(v:number)=>[-1.5,-.5,.5,1.5].every(k=>marked(v,k))&&
    [-2,-1,0,1,2].filter(k=>ink(round(mid+pitch*k),v)<28).length>=3;
  const odd=(v:number,head:boolean)=>{
    const sample=(k:number)=>ink(round(mid+pitch*k),v);
    if(!marked(v,-1)||!marked(v,1)||sample(0)<33)return false;
    const threshold=head?min(65,min(sample(-1),sample(0),sample(1))-12):28;
    return [-1.5,-.5,.5,1.5].filter(k=>sample(k)<threshold).length>=3;
  };
  if(!(narrow?odd(back+1,true):broken(back+1)))return;
  const foot=span(back+6.32*pitch,back+6.76*pitch).filter(v=>narrow?odd(v,false):
    broken(v)&&(marked(v,2.55)||marked(v,-2.55)));
  if(foot.length<2||foot.length>4||foot[foot.length-1]-foot[0]!==foot.length-1)return;
  return (foot[0]+foot[foot.length-1])/2;
}

// A hatched top has repeated diagonal strokes, not horizontal dimension
// lines. Both wings of the built-in piece must share the hatch direction.
function hatch(ink:Ink,l:number,r:number,back:number,front:number){
  let total=0,forward=0,reverse=0;
  for(let u=Math.ceil(l);u<r;u++)for(let v=back+3;v<front-5;v++){
    const q=ink(u,v);
    if(q<22||q>47)continue;
    total++;
    const hit=(k:number)=>ink(u+1,v+k)>15&&ink(u+1,v+k)<56;
    if(hit(1))forward++;
    if(hit(-1))reverse++;
  }
  if(total>=.12*(r-l)*(front-back-8)&&max(forward,reverse)>.72*total&&
      min(forward,reverse)<.36*total)return Math.sign(forward-reverse);
}

function wing(ink:Ink,origin:number,side:number,back:number,pitch:number){
  const at:Ink=(u,v)=>ink(origin+side*u,v);
  const reach=span(.78*pitch,1.92*pitch);
  const faces=span(back+1.12*pitch,back+1.6*pitch).filter(v=>
    fraction(reach,u=>pale(at(u,v))&&pale(at(u,v+1)))>.86&&
    fraction(reach,u=>at(u,v+2)<24)>.75);
  if(faces.length!==1)return;
  const face=faces[0],depth=face-back;
  const top=span(back+1,face-3);
  const near=span(.16*pitch,.52*pitch).find(u=>
    fraction(top,v=>max(at(u,v),at(u+1,v),at(u+2,v))>43)>.85&&
    fraction(top,v=>at(u-1,v)<28)>.73);
  if(!near)return;
  // A separate short pedestal is set back from the full counter face.
  // Three edges must be visible within the hatched top.
  const pedestal=span(back+.63*depth,face-2).find(v=>fraction(span(.74*pitch,1.92*pitch),u=>
    pale(at(u,v))&&pale(at(u,v+1)))>.87);
  if(!pedestal)return;
  const returnLine=(u:number)=>fraction(span(back+1,pedestal-1),v=>pale(at(u,v)))>.86;
  const a=span(.52*pitch,.82*pitch).find(returnLine);
  const b=span(1.87*pitch,2.29*pitch).find(returnLine);
  if(!a||!b||b-a<1.17*pitch||b-a>1.72*pitch)return;
  // A short shelf can terminate immediately outside the pedestal.
  // Require its own cap, then two empty rows beyond it. Check the
  // hatching inside the pedestal if no exposed length is available.
  const cap=(u:number)=>fraction(top,v=>pale(at(u,v)))>.77&&
    fraction(top,v=>at(u+1,v)<26)>.83&&fraction(top,v=>at(u+2,v)<26)>.83;
  const far=span(b+2,9*pitch).find(cap);
  if(!far)return;
  const short=far<3.6*pitch;
  if(short&&far>2.65*pitch)return;
  const edge=span(.75*pitch,far-4);
  if(fraction(edge,u=>pale(at(u,face))||pale(at(u,face+1)))<.9||
     fraction(edge,u=>at(u,face+2)<26)<.79)return;
  const direction=short?hatch(at,a+3,b-3,back,face):hatch(at,2.5*pitch,far-4,back,face);
  if(!direction)return;
  const rect=(l:number,r:number,v:number):Rect=>({lo:origin+side*(side>0?l:r),hi:origin+side*(side>0?r:l),back,face:v});
  return {short,shelf:rect(near,far,face+.5),stand:rect(a,b,pedestal),direction:side*direction};
}

function scan(ink:Ink,len:number,anchor:number){
  let best:Bank|undefined;
  const along=span(max(0,anchor-160),min(len-1,anchor+160));
  if(fraction(along,u=>ink(u,0)>155)<.67)return;
  for(let back=1;back<=14;back++){
    if(fraction(along,u=>pale(ink(u,back)))<.55)continue;
    // On a thick compound wall the axis can be far from the inner
    // face. Require a second continuous dark line close to the head.
    if(back>5&&!span(back-5,back-1).some(v=>fraction(along,u=>ink(u,v)>155)>.85))continue;
    // At the head the first dash on each side joins the rear edge.
    // Find these paired strokes once before considering their pitch.
    const starts=along.filter(u=>pale(ink(u,back+1))&&pale(ink(u+1,back+1))&&
      pale(ink(u,back+3))&&pale(ink(u+1,back+3))&&
      min(ink(u-2,back+3),ink(u-2,back+5))<34&&min(ink(u+3,back+3),ink(u+3,back+5))<34);
    if(starts.length<2||starts.length>32)continue;
    for(let pitch=10;pitch<=20;pitch+=.25){
      const strokes=starts.map(u=>({u,score:rail(ink,u,back,pitch)})).filter(s=>s.score>0);
      if(strokes.length<2||strokes.length>20)continue;
      for(const a of strokes)for(const b of strokes){
        const width=b.u-a.u;
        const narrow=width>=4.75*pitch&&width<=5.05*pitch;
        if(!narrow&&(width<5.68*pitch||width>6.05*pitch)||a.score+b.score<21)continue;
        const mid=(a.u+b.u+1)/2;
        const foot=ends(ink,mid,back,pitch,narrow);
        if(!foot)continue;
        const left=wing(ink,a.u,-1,back,pitch),right=wing(ink,b.u+1,1,back,pitch);
        if(!left||!right||left.short&&right.short||left.direction!==right.direction||abs(left.shelf.face-right.shelf.face)>1||
           abs(left.stand.face-right.stand.face)>1||abs(left.stand.hi+right.stand.lo-2*mid)>2||
           abs(left.stand.lo+right.stand.hi-2*mid)>2||left.shelf.lo< -3||right.shelf.hi>len+3)continue;
        // Grid lines and a caption can cross the mattress. A solid,
        // densely hatched or filled interior is not the same symbol.
        const inner=span(back+.6*pitch,foot-.6*pitch);
        if(fraction(span(a.u+.6*pitch,b.u-.6*pitch),u=>
          fraction(inner,v=>ink(u,v)<24)>.68)<.76)continue;
        const score=a.score+b.score;
        if(best&&(abs(a.u-best.bed.lo)>2||abs(foot-best.bed.face)>2||abs(b.u-best.bed.hi)>2))return;
        if(!best||best.score<score)best={score,bed:{lo:a.u,hi:b.u+1,back,face:foot},
          shelves:[left.shelf,right.shelf],stands:[left.stand,right.stand]};
      }
    }
  }
  return best;
}

const crosses=(q:Point[],a:Point,b:Point)=>q.length>2&&(insideRoom(a,q)||insideRoom(b,q))||q.some((p,i)=>{
  const t=q[(i+1)%q.length];
  const sign=(x:Point,y:Point,z:Point)=>(y.x-x.x)*(z.y-x.y)-(y.y-x.y)*(z.x-x.x);
  return min(a.x,b.x)<=max(p.x,t.x)&&min(p.x,t.x)<=max(a.x,b.x)&&
    min(a.y,b.y)<=max(p.y,t.y)&&min(p.y,t.y)<=max(a.y,b.y)&&
    sign(p,t,a)*sign(p,t,b)<=0&&sign(a,b,p)*sign(a,b,t)<=0;
});
const touches=(q:Point[],r:Point[])=>r.length>0&&(insideRoom(q[0],r)||r.some((a,i)=>crosses(q,a,r[(i+1)%r.length])));

// The room annotation may enclose only the caption. Require a clear
// route from it to the mattress, positive floor evidence and a supporting
// wall. Never extend the annotation, move an opening or trim any wall.
export function dashedBedroomSets(sheet:SheetPixels,level:VolumeLevel):Sets{
  const empty:Sets={beds:[],nightstands:[],shelves:[]};
  const {pixels,width:w,height:h}=sheet;
  const walls=level.structuralWalls??[],floor=level.footprints??[];
  if(level.purpose==='ceiling'||!(level.width>0&&level.height>0)||!Number.isFinite(level.width+level.height)||
    !Number.isSafeInteger(w)||!Number.isSafeInteger(h)||
    max(w,h)>2050||max(w,h)<1950||min(w,h)<800||w*h!==pixels.length||
    abs(w*level.height/(h*level.width)-1)>.006||!walls.length||walls.length>900||
    !floor.length||floor.length>128||level.rooms.length>400)return empty;
  const rooms=level.rooms.filter(r=>r.kind==='room'&&r.polygon&&r.polygon.length>=3&&!r.axis&&!r.candidate&&
    !r.reference&&!r.inferred&&!r.learned&&typeof r.label==='string');
  const fixed=[walls,level.openings,level.doors,level.passages,level.sliders,level.posts,level.jambs,
    level.rails,level.thresholds,level.halls,level.sideAccess,level.suiteAccess,level.slidingAccess,
    level.panelTracks,level.swingPairs].flatMap(a=>a??[]);
  const occupied=[level.beds,level.nightstands,level.benches,level.consoles,level.wardrobes,level.sofas,
    level.chairs,level.tables,level.loungers,level.sideTables,level.lowTables,level.armchairs,level.coffeeTables,
    level.stairs,level.baths,level.basins,level.toilets,level.bidets,level.decks,level.bayCabinets,
    level.serviceSinks,level.serviceCounters,level.serviceCabinets,level.insetCounters,level.bathSurrounds,
    level.caseworkLinings,level.headboardBackings,level.recycling,level.equipment,level.racks,level.squareTables,
    level.kitchens?.map(q=>q.top),level.fittings?.map(f=>f.ring)].flatMap(a=>a??[]);
  const out:Sets={beds:[],nightstands:[],shelves:[]};
  let budget=18000;
  for(const room of rooms){
    if(roomFinish(room.label)!=='bedroom'||!insideRoom(room,room.polygon!))continue;
    const matches:Sets[]=[];
    for(const wall of walls){
      const ax=wall.a.x*w/100,ay=wall.a.y*h/100,bx=wall.b.x*w/100,by=wall.b.y*h/100;
      const len=Math.hypot(bx-ax,by-ay);
      if(!Number.isFinite(len)||len<125||len>700||abs(ax-bx)>1e-6&&abs(ay-by)>1e-6)continue;
      const dx=Math.sign(round(bx-ax)),dy=Math.sign(round(by-ay));
      const rx=room.x*w/100-ax,ry=room.y*h/100-ay;
      const anchor=rx*dx+ry*dy,depth=ry*dx-rx*dy;
      if(abs(depth)<20||abs(depth)>200||anchor<0||anchor>len)continue;
      const turn=Math.sign(depth),ux=turn*dx,uy=turn*dy;
      const x=Math.floor(turn>0?ax:bx)+.5,y=Math.floor(turn>0?ay:by)+.5;
      const screen=(u:number,v:number)=>({x:x+ux*u-uy*v,y:y+uy*u+ux*v});
      const ink:Ink=(u,v)=>{
        const col=Math.floor(x+ux*u-uy*v),row=Math.floor(y+uy*u+ux*v);
        if(col<0||row<0||col>=w||row>=h)return 0;
        const p=pixels[row*w+col];
        return 255-((p&255)+(p>>>8&255)+(p>>>16&255))/3;
      };
      budget-=min(len,320);
      if(budget<0)return empty;
      const found=scan(ink,len,turn>0?anchor:len-anchor);
      if(!found)continue;
      const at=(u:number,v:number)=>{const a=screen(u,v);return {x:a.x*100/w,y:a.y*100/h};};
      const make=({lo,hi,back,face}:Rect)=>[at(lo,back),at(hi,back),at(hi,face),at(lo,face)];
      const front=(r:Rect)=>{const [a,b,c,d]=make(r);return [c,d,a,b];};
      const bed=make(found.bed),shelves=found.shelves.map(front),nightstands=found.stands.map(front);
      const center=at((found.bed.lo+found.bed.hi)/2,(found.bed.back+found.bed.face)/2);
      if(!touches(bed,room.polygon!)||fixed.some(({a,b})=>crosses([room,center],a,b)))continue;
      const allowed=(q:Point[])=>q.every(p=>floor.reduce((odd,r)=>odd!==insideRoom(p,r),false))&&
        !floor.some(r=>r.some((a,i)=>crosses(q,a,r[(i+1)%r.length])))&&
        !fixed.some(({a,b})=>crosses(q,a,b))&&!occupied.some(r=>touches(q,r))&&
        !rooms.some(r=>r!==room&&touches(q,r.polygon!));
      if(![bed,...shelves,...nightstands].every(allowed))continue;
      const cabinet=footCabinet(sheet,bed);
      const consoles=cabinet&&allowed(cabinet)&&!fixed.some(({a,b})=>crosses([center,cabinet[2]],a,b))
        ?[cabinet]:[];
      // A compound wall may have been traced on its outside face.
      // Carry the fitted headboard back only behind a continuous lining.
      const backings:Point[][]=[];
      const lo=found.shelves[0].lo,hi=found.shelves[1].hi,back=found.bed.back;
      if(back>7&&hi>lo&&span(back-5,back-1).some(v=>
        fraction(span(lo,hi),u=>ink(u,v)>155)>.96)){
        const q=make({lo,hi,back:.75,face:back});
        if(allowed(q))backings.push(q);
      }
      matches.push({beds:[bed],nightstands,shelves,consoles,backings});
    }
    if(matches.length!==1)continue;
    const m=matches[0];
    const owners:NonNullable<Sets['owners']>=out.owners??={beds:[],nightstands:[],consoles:[]};
    owners.beds.push(room.id);
    owners.nightstands.push(...m.nightstands.map(()=>room.id));
    if(m.consoles)owners.consoles.push(...m.consoles.map(()=>room.id));
    out.beds.push(...m.beds);out.nightstands.push(...m.nightstands);out.shelves.push(...m.shelves);
    if(m.backings?.length)(out.backings??=[]).push(...m.backings);
    if(m.consoles?.length)(out.consoles??=[]).push(...m.consoles);
    occupied.push(...m.beds,...m.shelves,...m.consoles??[]);
  }
  return out;
}
