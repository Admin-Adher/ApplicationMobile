import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanAnalysis, Point } from '../../../../lib/copilot/plan-intelligence';
import type { SheetGeometry } from './volume-source';
import type { WallTrace } from './volume-walls';


type Core = Point & { span:number };
// A compact square shaft can contain a lift car on one floor and a cross
// on another. Measure its inside faces, not the changing car or the outside
// width of masonry. Keep these coordinates local to the two-sheet check.
function sectionCores(raster:SheetPixels):Core[] {
  const {pixels,width:w,height:h}=raster;
  if(!Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<420||
     Math.max(w,h)>2400||w*h>4000000||pixels.length!==w*h)return [];
  const min=Math.max(22,Math.ceil(w*.013)),max=Math.min(100,Math.ceil(w*.045));
  const mask=new Uint8Array(w*h);
  for(let i=0;i<mask.length;i++){
    const p=pixels[i];
    if((p>>>24)>245&&(p&255)+(p>>>8&255)+(p>>>16&255)<510)mask[i]=1;
  }
  const thick=Math.max(3,Math.round(w*.002));
  const left=Math.round(w*.08),right=w-left,top=Math.round(h*.08),bottom=h-top;
  let budget=22000;
  const found:Core[]=[];
  for(let y=top;y<bottom;y+=4){
    const row=y*w;
    let last=-1,from=left;
    for(let x=left;x<right;x++){
      if(mask[row+x])continue;
      if(x-from>=thick&&from>left){
        const lo=last,hi=from,span=hi-lo;
        last=x;
        if(lo>=left&&span>=min&&span<=max){
          if(--budget<0)return [];
          const solid=(j:number)=>mask[j*w+lo-1]&&mask[j*w+lo-thick]&&mask[j*w+hi]&&mask[j*w+hi+thick-1];
          let a=y,b=y;
          while(a>top&&y-a<=max&&solid(a-1))a--;
          while(b<bottom&&b-y<=max&&solid(b+1))b++;
          if(b-a+1>=span*.88&&b-a+1<=span*2){
            const cap=(j:number,f=.87)=>{
              let hits=0;
              for(let i=lo;i<hi;i++)hits+=mask[j*w+i];
              return hits>=span*f;
            };
            const reach=Math.ceil(span*.18);
            let low=a-reach,high=b+reach;
            for(let j=a-reach;j<=a+reach;j++)if(cap(j)&&cap(j-1,.64))low=j+1;
            for(let j=b+reach;j>=b-reach;j--)if(cap(j)&&cap(j+1,.64))high=j;
            if(low>a-reach&&high<b+reach&&Math.abs(high-low-span)<=span*.09){
              let ink=0;
              for(let j=low;j<high;j++)for(let i=lo;i<hi;i++)ink+=mask[j*w+i];
              const cx=(lo+hi)/2,cy=(low+high)/2;
              if(ink<span*(high-low)*.31&&!found.some(q=>Math.abs(q.x*w*.01-cx)<3&&Math.abs(q.y*h*.01-cy)<3)){
                found.push({x:cx*100/w,y:cy*100/h,span:span*100/w});
                if(found.length>40)return [];
              }
            }
          }
        }
      }
      from=x+1;
    }
  }
  return found;
}

// A repeated room layout or a single shaft cannot validate an alignment.
// Both cores must agree with the independent translation from all four
// printed cut marks. No new offset or bearing is inferred from them.
function sharedCores(left:Core[]=[],right:Core[]=[],shift:Point){
  if(left.length<2||right.length<2||left.length>40||right.length>40)return false;
  const shared=left.filter(a=>right.filter(b=>
    Math.abs(a.span-b.span)<=.07*Math.min(a.span,b.span)&&
    Math.hypot(a.x-b.x-shift.x,a.y-b.y-shift.y)<.13
  ).length===1);
  return shared.some(a=>shared.some(b=>Math.abs(a.x-b.x)>6&&Math.abs(a.y-b.y)>6));
}

type Pair = { key:string; start:Point; end:Point };
export type SectionFrame = { scale:number; across:Pair; down:Pair; cores?:Core[] };

// Store only paired cut marks. The opposite ends of two different cuts
// give four controls. A single repeated drawing reference cannot align floors.
export function sectionFrame(analysis:PlanAnalysis,raster?:SheetPixels):SectionFrame|undefined {
  const {lines}=analysis;
  if(analysis.partial||!Array.isArray(lines)||lines.length>3500)return;
  const refs=new Map<string,Point[]>(),scales=new Set<number>();
  const pairs=[[] as Pair[],[] as Pair[]];
  for(const [x,y,text] of lines){
    if(!(x>=0&&x<=100&&y>=0&&y<=100)||typeof text!=='string'||text.length>360)return;
    const key=text.trim().toUpperCase();
    if(/^(?:NOT TO SCALE|N\.?T\.?S\.?|SIN ESCALA|SANS [ÉE]CHELLE|HORS [ÉE]CHELLE)$/.test(key))return;
    const ratio=/^(?:(?:ESCALA|[EÉ]CHELLE|SCALE)\s*:?\s*)?1\s*[:/]\s*([1-9]\d{1,3})$/.exec(key);
    if(ratio)scales.add(Number(ratio[1]));
    if(!/^\d{1,3}[.-][A-Z]\d{1,3}[.-]\d{1,3}$/.test(key))continue;
    if(!refs.has(key))refs.set(key,[]);
    refs.get(key)!.push({x,y});
  }
  if(scales.size!==1||refs.size>128)return;
  for(const [key,pts] of refs){
    if(pts.length!==2)continue;
    const [a,b]=pts;
    const dx=Math.abs(a.x-b.x),dy=Math.abs(a.y-b.y);
    const u=dx*analysis.width,v=dy*analysis.height;
    const vertical=v>u,axis=vertical?'y':'x';
    if(Math.max(dx,dy)<32||Math.min(u,v)>.12*Math.max(u,v))continue;
    const [start,end]=a[axis]<b[axis]?[a,b]:[b,a];
    pairs[vertical?1:0].push({key,start,end});
  }
  if(pairs.some(p=>p.length!==1))return;
  const across=pairs[0][0],down=pairs[1][0];
  if([down.start,down.end].some(p=>p.x<across.start.x+6||p.x>across.end.x-6)||
     [across.start,across.end].some(p=>p.y<down.start.y+6||p.y>down.end.y-6))return;
  return {scale:[...scales][0],across,down,...(raster?{cores:sectionCores(raster)}:{})};
}

// Confirm two separated structural corners in the original linework.
// Corrected walls, room labels, inferred sides and paper edges are excluded.
function sharedCorners(left:WallTrace[],right:WallTrace[],shift:Point){
  if(!left.length||!right.length||left.length>480||right.length>480)return false;
  function runs(lines:WallTrace[],axis:'x'|'y',offset:Point) {
    const fixed=axis==='x'?'y':'x';
    return lines.filter(({a,b})=>Math.abs(a[fixed]-b[fixed])<.045&&Math.abs(a[axis]-b[axis])>=1.55)
      .map(({a,b})=>({at:(a[fixed]+b[fixed])/2+offset[fixed],
        lo:Math.min(a[axis],b[axis])+offset[axis],hi:Math.max(a[axis],b[axis])+offset[axis]}))
      .filter(q=>q.at>8&&q.at<92&&q.lo>5&&q.hi<95);
  }
  function matches(axis:'x'|'y') {
    const to=runs(right,axis,shift),out:{at:number;lo:number;hi:number}[]=[];
    for(const a of runs(left,axis,{x:0,y:0})){
      for(const b of to){
        if(Math.abs(a.at-b.at)>.085)continue;
        const lo=Math.max(a.lo,b.lo),hi=Math.min(a.hi,b.hi);
        if(hi-lo<1.5)continue;
        out.push({at:a.at,lo,hi});
        if(out.length>80)return [];
      }
    }
    return out;
  }
  const h=matches('x'),v=matches('y');
  let first:Point|undefined;
  for(const a of h)for(const b of v) {
    if(!(b.at>=a.lo-.18&&b.at<=a.hi+.18&&a.at>=b.lo-.18&&a.at<=b.hi+.18))continue;
    if(!first)first={x:b.at,y:a.at};
    else if(Math.abs(first.x-b.at)>6&&Math.abs(first.y-a.at)>6)return true;
  }
  return false;
}

export function sectionRegistration(a:SheetGeometry,b:SheetGeometry):Point|undefined{
  const p=a.sections,q=b.sections;
  if(!p||!q||a.axes.length||b.axes.length||p.scale!==q.scale||
    a.level.width!==b.level.width||a.level.height!==b.level.height||
    !a.registrationWalls||!b.registrationWalls)return;
  const controls:Point[]=[];
  for(const axis of ['across','down'] as const){
    if(p[axis].key!==q[axis].key)return;
    for(const key of ['start','end'] as const){
      const u=p[axis][key],v=q[axis][key];
      controls.push({x:u.x-v.x,y:u.y-v.y});
    }
  }
  const x=controls.reduce((s,t)=>s+t.x/4,0),y=controls.reduce((s,t)=>s+t.y/4,0);
  if(!(Math.hypot(x,y)<10)||controls.some(r=>Math.hypot(r.x-x,r.y-y)>.025))return;
  if(sharedCorners(a.registrationWalls,b.registrationWalls,{x,y}))return {x,y};
  if(a.registrationWalls.length&&b.registrationWalls.length&&sharedCores(p.cores,q.cores,{x,y}))return {x,y};
}
