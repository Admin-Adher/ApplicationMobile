import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanAnalysis, Point } from '../../../../lib/copilot/plan-intelligence';
import { insideRoom, type VolumeLevel } from './volume-geometry';

// A thin service-room callout joins the lining to the door symbol. The
// resulting notched cell is floor only if the leaf actually swings into it.
export function serviceBay(sheet:SheetPixels,level:VolumeLevel,lines:PlanAnalysis['lines']):VolumeLevel{
  const {width:w,height:h,pixels}=sheet,{footprints:rings,structuralWalls:walls}=level;
  if(level.envelope?.kind!=='garden'||!rings||rings.length<2||rings.length>96||!walls?.length||
    walls.length>300||!lines?.length||lines.length>3500||w*h!==pixels.length||w*h>4000000)return level;
  const labels=lines.filter(l=>typeof l?.[2]==='string'&&/^M\.?E\.?P\.?$/i.test(l[2].trim()));
  if(labels.length!==1)return level;
  const x=(p:Point)=>p.x*w/100,y=(p:Point)=>p.y*h/100;
  const ink=(u:number,v:number)=>{
    const c=pixels[Math.floor(v)*w+Math.floor(u)];
    return (c&255)+(c>>>8&255)+(c>>>16&255)<540;
  };
  for(const ring of rings){
    if(ring.length<6||ring.length>12)continue;
    const l=Math.min(...ring.map(x)),r=Math.max(...ring.map(x)),t=Math.min(...ring.map(y)),b=Math.max(...ring.map(y));
    const d=b-t,span=r-l;
    if(d<18||d>64||span<1.6*d||span>2*d||l<d||r+d>w||b+d>h||t<d)continue;
    const [u,v]=labels[0];
    if(!Number.isFinite(u+v)||u*w/100<r||u*w/100>r+3*span||Math.abs(v*h/100-(t+b)/2)>.35*d)continue;
    const corner=(s:number,k:number)=>ring.some(p=>Math.abs(x(p)-l-s*span)<.08*span&&Math.abs(y(p)-t-k*d)<.09*d);
    if(!corner(0,0)||!corner(0,1)||!corner(1,0)||!corner(.72,1)||!corner(.72,.78)||!corner(1,.78)||corner(1,1))continue;
    const other=rings.filter(q=>q!==ring);
    if(other.filter(q=>ring.every(p=>insideRoom(p,q))).length!==1||
      other.some(q=>q.some(p=>insideRoom(p,ring)))||
      lines.some(([x,y])=>insideRoom({x,y},ring)))continue;
    const base=walls.filter(e=>Math.abs(y(e.a)-b)<d*.1&&Math.abs(y(e.a)-y(e.b))<.1&&x(e.a)<l-d*.2&&x(e.b)>r-d*.2);
    if(base.length!==1||!walls.some(e=>Math.abs(y(e.a)-t)<d*.22&&Math.abs(y(e.a)-y(e.b))<.1&&x(e.a)<l&&x(e.b)>r-.1*d))continue;
    const wall=base[0],sill=y(wall.a);
    // Find the two jambs in the interrupted wall core, independently of
    // the thin closed-leaf stroke and any perpendicular dimension line.
    const jamb=(start:number,step:number)=>{
      for(let j=0;j<.42*d;j++){
        const s=Math.floor(start+j*step)+.5;
        if([.1,.14,.18].every(k=>ink(s,b+k*d)))return s;
      }
      return NaN;
    };
    const left=jamb(l+.12*d,-1),right=jamb(l+.7*d,1),radius=right-left;
    if(!(radius>.9*d&&radius<1.1*d&&left<=l))continue;
    const center=b+.04*d;
    let clear=0,leaf=0;
    for(let i=1;i<=19;i++){
      if(!ink(left+radius*i/20,b+.14*d))clear++;
      if(ink(left,center-radius*i/20))leaf++;
    }
    if(clear<16||leaf<14)continue;
    const swing=[0,1,2].every(sector=>{
      let hits=0;
      for(let i=1;i<=9;i++){
        const angle=(sector+i/10)*Math.PI/6;
        const mark=(k:number)=>ink(left+k*Math.cos(angle),center-k*Math.sin(angle));
        if([-.045,0,.045].some(f=>mark(radius*(1+f)))&&!mark(.8*radius))hits++;
      }
      return hits>=5;
    });
    if(!swing)continue;
    const crosses=(q:Point[])=>Math.min(...q.map(x))<r&&Math.max(...q.map(x))>left&&
      Math.min(...q.map(y))<sill+.18*d&&Math.max(...q.map(y))>t;
    if(other.some(q=>q.some((p,i)=>crosses([p,q[(i+1)%q.length]])))||
      [walls,level.doors,level.passages,level.sliders,level.openings,level.thresholds,level.rails,level.swingPairs,
        level.jambs,level.panelTracks,level.halls,level.sideAccess,level.suiteAccess,level.slidingAccess]
      .some(group=>group?.some(e=>e!==wall&&crosses([e.a,e.b])))||
      [level.stairs,level.serviceVoids,level.liftWells,level.decks].some(group=>group?.some(crosses)))continue;
    const door={a:{x:left*100/w,y:wall.a.y},b:{x:right*100/w,y:wall.a.y}};
    return {...level,footprints:other,doors:[...level.doors??[],door],
      structuralWalls:walls.flatMap(e=>e===wall?[{...e,b:door.a},{...e,a:door.b}]:[e])};
  }
  return level;
}
