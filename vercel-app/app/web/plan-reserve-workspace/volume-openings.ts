import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';

type Axis = {x:number;y:number};
type Segment = WallTrace & {axis:Axis; length:number};
const dot=(a:Point,b:Point)=>a.x*b.x+a.y*b.y;
const delta=(a:Point,b:Point)=>({x:b.x-a.x,y:b.y-a.y});
const along=(p:Point,d:Axis,t:number)=>({x:p.x+d.x*t,y:p.y+d.y*t});
const distance=(p:Point,q:Point)=>Math.hypot(p.x-q.x,p.y-q.y);
const valid=(p:Point)=>p.x>=0 && p.x<=100 && p.y>=0 && p.y<=100;

function segment(a:Point,b:Point):Segment {
  const length=distance(a,b);
  return {a,b,length,axis:{x:(b.x-a.x)/length,y:(b.y-a.y)/length}};
}

// Require a consistent inside/outside transition at the proposed facade.
// The same even-odd rule as the slab also allows a courtyard facade.
function atFacade(gap:Segment,rings:Point[][],reach:number) {
  function inside(p:Point) {
    let hit=false;
    for (const ring of rings) {
      let a=ring[ring.length-1];
      for (const b of ring) {
        if ((a.y>p.y)!==(b.y>p.y) && p.x<a.x+(b.x-a.x)*(p.y-a.y)/(b.y-a.y)) hit=!hit;
        a=b;
      }
    }
    return hit;
  }
  const normal={x:-gap.axis.y,y:gap.axis.x};
  let facing=0;
  for (const t of [.18,.34,.5,.66,.82]) {
    const p=along(gap.a,gap.axis,gap.length*t);
    facing+=Number(inside(along(p,normal,reach)))-Number(inside(along(p,normal,-reach)));
  }
  return Math.abs(facing)>=4;
}

// Check the ink in the drawing itself. A bare interruption, a door swing,
// a single axis or a continuous shaded wall is insufficient. Look for two
// parallel frame strokes with a light channel at the same sample columns.
function frame(raster:SheetPixels,gap:Segment,extent:number,protectOnly:boolean) {
  const {width:w,height:h,pixels}=raster;
  const {a,axis:d,length}=gap;
  const radius=Math.max(6,Math.round(extent*.005));
  function light(t:number,n:number) {
    const x=Math.floor(a.x+t*d.x-n*d.y), y=Math.floor(a.y+t*d.y+n*d.x);
    if (x<0 || y<0 || x>=w || y>=h) return -1;
    const p=pixels[y*w+x];
    return ((p&255)+(p>>>8&255)+(p>>>16&255))/3;
  }
  // Both ends must terminate on heavy wall ink, independently of the
  // vector trace. Do not infer openings from rails without real jambs.
  let solid=0;
  for (const side of [-1,1]) {
    let strong=0;
    for (let i=1;i<=4;i++) {
      let previous=false,core=0,adjacent=false;
      for (let n=-2;n<=2;n++) {
        const value=light(side===1?length+i:-i,n);
        const ink=value>=0 && value<160;
        if (ink && previous) adjacent=true;
        if (value>=0 && value<110) core++;
        previous=ink;
      }
      if(adjacent)strong++;
      if(adjacent&&core>=2)solid++;
    }
    if (strong<3) return false;
  }
  // A single antialiased dimension line can look two pixels thick
  // along its whole length. Require a dark core at the actual supports.
  if(!protectOnly&&solid<2)return false;
  const samples=Math.min(96,Math.floor(length)-3), profiles:Uint8Array[]=[];
  for (let n=-radius;n<=radius;n++) {
    const profile=new Uint8Array(samples);
    for (let i=0;i<samples;i++) {
      const value=light(2+i*(length-4)/(samples-1),n);
      if (value<0) return false;
      profile[i]=value;
    }
    profiles.push(profile);
  }
  const maxSpacing=Math.min(radius,Math.floor(length*.45));
  for (let left=0;left<profiles.length-2;left++) {
    for (let right=left+2;right<profiles.length && right-left<=maxSpacing;right++) {
      // Pair the lines around the gap, never a remote grid line or
      // the opposite edge of a room label with the wall itself.
      const offset=Math.abs((left+right)/2-radius);
      if (protectOnly ? offset>radius*.6 :
          left>radius+1 || right<radius-1 || offset>radius*.5) continue;
      for (let seam=left+1;seam<right;seam++) {
        let pairs=0,run=0,longestBreak=0;
        for (let i=0;i<samples;i++) {
          const dark=Math.max(profiles[left][i],profiles[right][i]);
          const white=profiles[seam][i];
          if (dark<202 && white>206 && white-dark>=46) {
            pairs++;
            run=0;
          } else longestBreak=Math.max(longestBreak,++run);
        }
        if (pairs>=samples*.7 && longestBreak<=Math.max(2,samples*.2)) return true;
      }
    }
  }
  return false;
}

export function traceVolumeOpenings(raster:SheetPixels,walls:WallTrace[],footprints:Point[][],
  mode:'render'|'protect'='render'):WallTrace[] {
  const {width:w,height:h,pixels}=raster, extent=Math.max(w,h);
  if (!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<32||h<32||extent>2400||
      w*h>4_000_000||w*h!==pixels.length||walls.length<2||walls.length>480||
      !footprints.length||footprints.length>1365||footprints.reduce((n,r)=>n+r.length,0)>4096||
      footprints.some(r=>r.length<3||!r.every(valid))) return [];
  const toPixel=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const rings=footprints.map(r=>r.map(toPixel));
  const traces=walls.filter(l=>valid(l.a)&&valid(l.b)).map(l=>segment(toPixel(l.a),toPixel(l.b)))
    .filter(l=>l.length>=Math.max(6,extent*.004));
  const min=Math.max(9,extent*.005), max=extent*.075;
  const reach=Math.max(5,extent*.006), tolerance=Math.max(1.5,extent*.0015);
  const detected:Segment[]=[];
  let budget=1800;
  for (let i=0;i<traces.length && detected.length<100;i++) for (let j=i+1;j<traces.length;j++) {
    const first=traces[i],second=traces[j];
    if (Math.abs(dot(first.axis,second.axis))<.9986) continue;
    const forward=dot(first.axis,delta(first.a,second.a))>0;
    const a=forward ? first.b : first.a;
    const b=distance(a,second.a)<distance(a,second.b) ? second.a : second.b;
    const gap=segment(a,b);
    if (gap.length<min || gap.length>max || dot(delta(b,b===second.a ? second.b : second.a),gap.axis)<=0 ||
        dot(first.axis,gap.axis)*(forward?1:-1)<.985 ||
        Math.abs(dot(second.axis,gap.axis))<.985) continue;
    const normal={x:-gap.axis.y,y:gap.axis.x};
    if (Math.max(Math.abs(dot(normal,first.axis)),Math.abs(dot(normal,second.axis)))*gap.length>tolerance) continue;
    if (--budget<0) return [];
    // A trace already covering the interruption takes precedence. Do
    // not span multiple panes across a shorter intervening wall.
    if (traces.some((wall,k)=>{
      if (k===i||k===j||Math.abs(dot(gap.axis,wall.axis))<.995) return false;
      const da=delta(a,wall.a),db=delta(a,wall.b);
      if (Math.max(Math.abs(dot(da,normal)),Math.abs(dot(db,normal)))>tolerance*2) return false;
      const s=dot(da,gap.axis),t=dot(db,gap.axis);
      return Math.min(gap.length,Math.max(s,t))-Math.max(0,Math.min(s,t))>tolerance*2;
    })) continue;
    if (detected.some(k=>Math.min(distance(k.a,a)+distance(k.b,b),distance(k.a,b)+distance(k.b,a))<=reach)) continue;
    if (!frame(raster,gap,extent,mode==='protect') || !atFacade(gap,rings,reach)) continue;
    detected.push(gap);
    if (detected.length===100) break;
  }
  const toPercent=(p:Point)=>({x:p.x*100/w,y:p.y*100/h});
  return detected.map(l=>({a:toPercent(l.a),b:toPercent(l.b)}));
}
