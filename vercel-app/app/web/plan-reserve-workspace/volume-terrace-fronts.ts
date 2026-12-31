import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import type {WallTrace} from './volume-walls';

const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;

// In a setback the outer slab stroke and the parallel railing can both be
// traced as full-height walls. Find the *exterior* side of a pair of bays,
// require an outdoor seating group, two continuous bands with clear space
// between them and an independent slab edge. Split at the jambs only.
export function terraceFronts(sheet:SheetPixels,level:VolumeLevel):VolumeLevel {
  const {pixels,width:w,height:h}=sheet;
  const {sliders,footprints:rings,structuralWalls:original,tables,chairs,rails=[]}=level;
  if(level.purpose||level.cover||!original?.length||original.length>500||!sliders||sliders.length<2||
    sliders.length>48||!rings?.length||rings.length>96||!tables?.length||!chairs?.length||rails.length>180||
    !Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<200||Math.max(w,h)>2400||
    w*h>4e6||pixels.length!==w*h)return level;
  const barriers=[...level.doors??[],...level.passages??[],...level.openings??[],...level.thresholds??[],
    ...level.sideAccess??[],...level.slidingAccess??[],...level.halls??[],...level.suiteAccess??[],
    ...level.swingPairs??[],...level.panelTracks??[],...level.posts??[],...level.jambs??[]];
  const objects=[...level.stairs??[],...level.beds??[],...level.fittings?.map(f=>f.ring)??[],
    ...level.baths??[],...level.basins??[],...level.toilets??[],...level.bidets??[],...level.kitchens?.map(q=>q.top)??[]];
  const parts=[...objects,...tables,...chairs];
  if(parts.length>600||parts.some(r=>r.length!==4||!r.every(valid))||barriers.length>480||
    [...original,...sliders,...rails,...barriers].some(l=>!valid(l.a)||!valid(l.b))||
    rings.reduce((n,r)=>n+r.length,0)>4096||rings.some(r=>r.length<3||!r.every(valid)))return level;
  let walls=original;
  const add:WallTrace[]=[];
  for(const bay of sliders)for(const dir of [-1,1]){
    const ax=bay.a.x*w/100,ay=bay.a.y*h/100,dx=bay.b.x*w/100-ax,dy=bay.b.y*h/100-ay;
    const L=Math.hypot(dx,dy);
    if(L<95||L>Math.max(w,h)*.22)continue;
    const c=dx/L,s=dy/L;
    const local=(p:Point)=>{
      const x=p.x*w/100-ax,y=p.y*h/100-ay;
      return {x:x*c+y*s,y:(y*c-x*s)*dir};
    };
    const world=(x:number,y:number)=>({x:(ax+x*c-y*dir*s)*100/w,y:(ay+x*s+y*dir*c)*100/h});
    const ends=(l:WallTrace)=>[local(l.a),local(l.b)].sort((a,b)=>a.x-b.x);
    const mates=sliders.filter(l=>{
      const [a,b]=ends(l);
      return a.y<-.9*L&&a.y>-2.7*L&&Math.abs(a.y-b.y)<2&&Math.abs(a.x)<.09*L&&Math.abs(b.x-L)<.09*L;
    });
    if(mates.length!==1)continue;
    const centre=(r:Point[])=>local({x:(r[0].x+r[2].x)/2,y:(r[0].y+r[2].y)/2});
    const seats=chairs.map(centre);
    if(!tables.some(r=>{
      const a=centre(r);
      if(a.x<.12*L||a.x>.88*L||a.y<.14*L||a.y>.42*L)return false;
      const around=seats.filter(p=>p.x>0&&p.x<L&&p.y>0&&p.y<L*.6&&Math.hypot(p.x-a.x,p.y-a.y)<.27*L);
      return around.length>=4&&around.some(p=>p.x<a.x)&&around.some(p=>p.x>a.x);
    }))continue;
    const outlines=rings.map(r=>r.map(local));
    const depths=[.08,.25,.5,.75,.92].map(k=>{
      const x=k*L,ys:number[]=[];
      for(const path of outlines)path.forEach((a,i)=>{
        const b=path[(i+1)%path.length];
        if((a.x>x)!==(b.x>x))ys.push(a.y+(b.y-a.y)*(x-a.x)/(b.x-a.x));
      });
      const cuts=ys.filter(v=>v>L*.1).sort((a,b)=>a-b);
      return cuts.length%2?cuts[0]:NaN;
    });
    const depth=depths[2];
    if(!depths.every(v=>v>.65*L&&v<1.22*L&&Math.abs(v-depth)<4))continue;
    const block=(line:WallTrace)=>{
      const [a,b]=ends(line);
      return b.x>2&&a.x<L-2&&Math.max(a.y,b.y)>4&&Math.min(a.y,b.y)<depth+.13*L;
    };
    if([...barriers,...rails,...add,...sliders].some(block)||objects.some(r=>r.map(local)
      .some(p=>p.x>0&&p.x<L&&p.y>0&&p.y<depth)))continue;
    // The inner band is broader than a dimension line. Insist on both
    // continuous strokes, not a row of dashes beyond the building.
    const dark=(x:number,y:number)=>{
      const u=Math.floor(ax+x*c-y*dir*s),v=Math.floor(ay+x*s+y*dir*c);
      if(u<0||v<0||u>=w||v>=h)return false;
      const k=pixels[u+w*v];
      return (k&255)+(k>>>8&255)+(k>>>16&255)<450;
    };
    const bands:{start:number;end:number}[]=[];
    for(let y=Math.floor(depth-.17*L);y<=depth+.12*L;y++){
      let ink=0;
      for(let j=0;j<80;j++)if(dark(L*(.06+j*.011),y))ink++;
      if(ink>=70){
        const prev=bands[bands.length-1];
        if(prev&&prev.end===y-1)prev.end=y;
        else bands.push({start:y,end:y});
      }
    }
    const inner=bands.find(b=>b.end-b.start>=2&&b.end-b.start<.07*L&&b.start<=depth+4&&
      bands.some(d=>d.start-b.end>4&&d.start-b.end<.14*L&&d.end>d.start&&d.end-d.start<.045*L));
    if(!inner)continue;
    const y=(inner.start+inner.end)/2;
    const pieces:WallTrace[]=[],intervals:number[][]=[];
    let blocked=false;
    for(const line of walls){
      if(!block(line)){pieces.push(line);continue;}
      const [a,b]=ends(line);
      if(a.x>L-.055*L||b.x<.055*L){pieces.push(line);continue;}
      if(b.x-a.x<.2*L||Math.abs(a.y-b.y)>.07*(b.x-a.x)||
        Math.min(a.y,b.y)<y-.065*L||Math.max(a.y,b.y)>y+.16*L){blocked=true;break;}
      const at=(x:number)=>world(x,a.y+(b.y-a.y)*(x-a.x)/(b.x-a.x));
      intervals.push([a.x,b.x]);
      if(a.x<-5)pieces.push({a:at(a.x),b:at(0)});
      if(b.x>L+5)pieces.push({a:at(L),b:at(b.x)});
    }
    let covered=0;
    for(const [a,b] of intervals.sort((a,b)=>a[0]-b[0]))if(a<=covered+.07*L)covered=Math.max(b,covered);
    if(blocked||covered<.92*L||intervals.length>6)continue;
    const edge={a:world(0,y),b:world(L,y)};
    if(!valid(edge.a)||!valid(edge.b))continue;
    walls=pieces;add.push(edge);
  }
  return !add.length||add.length>12||walls.length>512?level:{...level,structuralWalls:walls,rails:[...rails,...add]};
}
