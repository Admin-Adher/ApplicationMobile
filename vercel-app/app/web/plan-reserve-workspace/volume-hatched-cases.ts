import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';
import { hatch, ridge } from './volume-bay-cabinets';
import { wallGauge } from './volume-jamb-ends';
import { defaultCeiling, metersAtScale } from './volume-heights';

type Point=WallTrace['a'];
type Group='wardrobes'|'bayCabinets';
type Match={kind:Group;piece:Point[];replace:WallTrace;with:WallTrace[]};
const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;

// In small recesses the front and back of a fitted unit can both be
// traced as partitions. Work in the frame of the front. Keep the rear,
// require the actual returns and verify the hatch independently of them.
export function hatchedCases(sheet:SheetPixels,level:VolumeLevel){
  const found:Match[]=[];
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const walls=level.structuralWalls??[],glass=level.sliders??[];
  const access=[...level.doors??[],...level.passages??[],...level.slidingAccess??[],...level.halls??[]];
  const fixed=[...access,...glass,...level.sideAccess??[],...level.suiteAccess??[],...level.thresholds??[],
    ...level.rails??[],...level.posts??[],...level.jambs??[],...level.openings??[],...level.panelTracks??[],...level.swingPairs??[]];
  const occupied=[level.beds,level.stairs,level.toilets,level.baths,level.basins,level.bidets,level.wardrobes,
    level.bayCabinets,level.consoles,level.insetCounters,level.serviceCounters,level.serviceCabinets,level.serviceSinks,
    level.bathSurrounds,level.sofas,level.tables,level.nightstands,level.benches,level.armchairs,level.chairs,
    level.sideTables,level.lowTables,level.loungers,level.coffeeTables,level.decks].flatMap(a=>a??[]);
  const breadth=level.metersPerWidth??metersAtScale(level.width,level.printScale);
  if(!breadth||!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<96||w*h>4e6||
    scale<.75||scale>1.2||pixels?.length!==w*h||!walls.length||walls.length>512||fixed.length>768||
    occupied.length>768||[...walls,...fixed].some(l=>!valid(l?.a)||!valid(l.b))||
    occupied.some(q=>q?.length!==4||!q.every(valid)))return found;
  const half=wallGauge(defaultCeiling*w/(scale*breadth),0)*.5;
  if(!(half>.5&&half<3))return found;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const traces=walls.map(line=>({line,a:px(line.a),b:px(line.b)}));
  const used=new Set<WallTrace>();
  for(const {line,a,b} of traces){
    if(used.has(line))continue;
    const run=Math.hypot(b.x-a.x,b.y-a.y);
    const short=run>=26&&run<=49;
    if(short ? !access.length : run<64||run>200||!glass.length)continue;
    const u=(b.x-a.x)/run,v=(b.y-a.y)/run;
    const along=(p:Point)=>(p.x-a.x)*u+(p.y-a.y)*v;
    const normal=(p:Point)=>(p.x-a.x)*v-(p.y-a.y)*u;
    const backs=traces.filter(t=>{
      if(used.has(t.line))return false;
      const x=normal(t.a),y=normal(t.b);
      if(Math.abs(x-y)>1.5||Math.abs(x)<11||Math.abs(x)>19)return false;
      const s=along(t.a),e=along(t.b);
      return Math.min(s,e)<2&&Math.max(s,e)>run-2;
    });
    if(backs.length!==1)continue;
    const rear=backs[0],sign=Math.sign(normal(rear.a));
    const depth=sign*(normal(rear.a)+normal(rear.b))/2;
    const X=(p:Point)=>normal(px(p))*sign,Y=(p:Point)=>along(px(p));
    const at=(x:number,y:number)=>({x:(a.x+u*y+sign*v*x)*100*scale/w,y:(a.y+v*y-sign*u*x)*100*scale/h});
    const ink=(x:number,y:number)=>{
      const i=Math.floor((a.x+u*y+sign*v*x)*scale),j=Math.floor((a.y+v*y-sign*u*x)*scale);
      if(i<0||j<0||i>=w||j>=h)return 0;
      const p=pixels[j*w+i];
      return 255-((p&255)+(p>>>8&255)+(p>>>16&255))/3;
    };
    const cross=(y:number,f:number)=>ink(2+f*(depth-4),y);
    let start=0,end=run,rail:number|undefined;
    const span=(l:WallTrace,t:number)=>Math.max(Math.abs(Y(l.a)-t),Math.abs(Y(l.b)-t))<3.6;
    if(short){
      // A hallway face between two returns, with an opening just beyond
      // the front on each end. Never remove a continuous partition.
      const jamb=(t:number)=>access.some(l=>span(l,t)&&Math.max(X(l.a),X(l.b))<0&&Math.max(X(l.a),X(l.b))>-9);
      const cap=(t:number)=>{
        const matches=walls.filter(l=>span(l,t)&&Math.max(X(l.a),X(l.b))>depth-2&&Math.min(X(l.a),X(l.b))<0);
        if(matches.length!==1||!jamb(t))return;
        const {a,b}=matches[0];
        const atFront=Y(a)-X(a)*(Y(b)-Y(a))/(X(b)-X(a));
        if(ridge(atFront-1.5,atFront+1.5,cross)!==undefined)return atFront;
      };
      const head=cap(0),tail=cap(run);
      if(head===undefined||tail===undefined||tail-head<24)continue;
      start=head+half;
      end=tail-half;
    }else{
      // The window-side lining continues on BOTH sides of the short case.
      // Locate the two end boards near the end away from the glazing.
      const bay=(t:number)=>glass.some(l=>span(l,t)&&Math.min(Math.abs(X(l.a)),Math.abs(X(l.b)))<12);
      if(bay(0)===bay(run))continue;
      const reverse=bay(0),axis=(t:number)=>reverse?run-t:t;
      const face=(t:number,f:number)=>cross(axis(t),f);
      const first=ridge(6,16,face),last=ridge(30,52,face);
      if(first===undefined||last===undefined||last-first<21||last-first>35)continue;
      start=axis(reverse?last:first)+half;
      end=axis(reverse?first:last)-half;
      rail=ridge(depth*.29,depth*.64,(x,f)=>ink(x,start+2+(end-start-4)*f));
      if(rail===undefined||ridge(depth*.68,depth-2,(x,f)=>ink(x,start+2+(end-start-4)*f))===undefined)continue;
      // The recess ends at a change of finish. A continuous hatch
      // between two grid strokes is not a window-side cabinet.
      let empty=0;
      for(let j=0;j<20;j++)if(face(last+5,(j+.5)/20)<95)empty++;
      if(empty<12)continue;
    }
    const side=(x:number,f:number)=>ink(x,start+1+(end-start-2)*f);
    if(ridge(-1,1,side)===undefined||ridge(depth-1,depth+1,side)===undefined||
       !hatch(ink,{back:0,front:depth,start,end},rail))continue;
    let clear=0;
    for(let i=0;i<24;i++)if(side(-3,(i+.5)/24)<90)clear++;
    if(clear<17)continue;
    const overlaps=(ps:Point[],pad:number)=>ps.some(p=>X(p)>-1)&&ps.some(p=>X(p)<depth-half-pad)&&
      ps.some(p=>Y(p)>start+pad)&&ps.some(p=>Y(p)<end-pad);
    if(fixed.some(l=>overlaps([l.a,l.b],0))||occupied.some(q=>overlaps(q,.35))||
       walls.some(l=>l!==line&&l!==rear.line&&overlaps([l.a,l.b],.6)))continue;
    const backAt=(t:number)=>X(rear.line.a)+(t-Y(rear.line.a))*(X(rear.line.b)-X(rear.line.a))/
      (Y(rear.line.b)-Y(rear.line.a));
    const front=[at(0,start),at(0,end)],back=[at(backAt(end)-half,end),at(backAt(start)-half,start)];
    const piece=short?[...front,...back]:[...back,...front];
    if(!piece.every(valid))continue;
    const parts:WallTrace[]=[];
    if(!short){
      const left=at(0,start-half),right=at(0,end+half);
      parts.push({a:line.a,b:left},{a:left,b:at(backAt(start-half),start-half)},
        {a:right,b:at(backAt(end+half),end+half)},{a:right,b:line.b});
    }
    found.push({kind:short?'wardrobes':'bayCabinets',piece,replace:line,with:parts});
    occupied.push(piece);
    used.add(line);used.add(rear.line);
    if(found.length>=24)break;
  }
  return found;
}
