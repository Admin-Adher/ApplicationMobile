import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';

type End = 'a' | 'b';
type Joint = { point: Point; target: Segment; mate?: End };
type Tip = { blocked: boolean; joint?: Joint };
type Segment = WallTrace & {
  source: WallTrace;
  dir: Point;
  length: number;
  tips: Record<End,Tip>;
};

const delta=(a:Point,b:Point)=>({x:a.x-b.x,y:a.y-b.y});
const dot=(a:Point,b:Point)=>a.x*b.x+a.y*b.y;
const cross=(a:Point,b:Point)=>a.x*b.y-a.y*b.x;
const valid=(p:Point)=>p && Number.isFinite(p.x) && Number.isFinite(p.y) &&
  p.x>=0 && p.x<=100 && p.y>=0 && p.y<=100;
const epsilon=1e-6;

function sameTrace(shorter:Segment, longer:Segment,tolerance:number) {
  // Opposite winding is fine. Never join consecutive parallel runs, even
  // if only a couple of pale pixels separate them at a doorway.
  if (Math.abs(cross(shorter.dir,longer.dir))>0.035) return false;
  const a=delta(shorter.a,longer.a),b=delta(shorter.b,longer.a);
  if (Math.max(Math.abs(cross(a,longer.dir)),Math.abs(cross(b,longer.dir)))>tolerance) return false;
  const s=dot(a,longer.dir),t=dot(b,longer.dir);
  const low=Math.min(s,t), high=Math.max(s,t);
  return low>=-tolerance && high<=longer.length+tolerance &&
    Math.min(high,longer.length)-Math.max(low,0)>=shorter.length*.93;
}

function endNear(line:Segment,distance:number,tolerance:number):End|undefined {
  if (Math.abs(distance)<=tolerance) return 'a';
  if (Math.abs(distance-line.length)<=tolerance) return 'b';
}

function nominate(tip:Tip,joint:Joint) {
  // If two different walls are plausible destinations there isn't enough
  // evidence. Leave the observed endpoint exactly where the raster put it.
  if (tip.joint) tip.blocked=true;
  else tip.joint=joint;
}

function protectOpening(a:Segment,b:Segment,tolerance:number) {
  for (const s of ['a','b'] as const) {
    const sign=s==='b'?1:-1;
    const t=(dot(a.dir,b.dir)>0)===(s==='b')?'a':'b';
    const gap=delta(b[t],a[s]);
    const d=dot(gap,a.dir)*sign;
    if (d>=-epsilon && d<3*tolerance && Math.abs(cross(gap,a.dir))<=tolerance) {
      a.tips[s].blocked=true;
      b.tips[t].blocked=true;
    }
  }
}

function inspectPair(a:Segment,b:Segment,tolerance:number,width:number,height:number) {
  const den=cross(a.dir,b.dir);
  if (Math.abs(den)<.09) return protectOpening(a,b,tolerance);
  // Very acute intersections are unstable after raster quantisation.
  if (Math.abs(den)<.7) return;
  const d=delta(b.a,a.a);
  const u=cross(d,b.dir)/den, v=cross(d,a.dir)/den;
  const ta=Math.min(tolerance,a.length*.1), tb=Math.min(tolerance,b.length*.1);
  if (u < -ta || v < -tb || u>a.length+ta || v>b.length+tb) return;
  const s=endNear(a,u,ta), t=endNear(b,v,tb);
  if (!s && !t) return;
  const point={x:a.a.x+u*a.dir.x,y:a.a.y+u*a.dir.y};
  if (point.x<0 || point.y<0 || point.x>width || point.y>height) return;
  if (s && t) {
    // At a corner both short displacements must fit a single gap budget.
    if (Math.hypot(a[s].x-b[t].x,a[s].y-b[t].y)>tolerance*1.35) return;
  } else {
    // At a T the crossbar must continue clearly on both sides.
    const inset=s ? Math.min(v,b.length-v) : Math.min(u,a.length-u);
    if (inset<tolerance*2) return;
  }
  if (s) nominate(a.tips[s],{point,target:b,mate:t});
  if (t) nominate(b.tips[t],{point,target:a,mate:s});
}

// Pixels, not raw sheet percentages, determine angles and tolerances on a
// non-square drawing. The function only cleans rendering geometry. It never
// emits an extra segment or changes source features, dimensions or pin data.
export function refineWallJoints(walls:WallTrace[],width:number,height:number):WallTrace[] {
  if (![width,height].every(n=>Number.isFinite(n) && n>0) || walls.length>480) return walls;
  const px=(p:Point)=>({x:p.x*width/100,y:p.y*height/100});
  const extent=Math.max(width,height);
  const tolerance=Math.min(3.75,extent*.0026);
  const candidates:Segment[]=[];
  for (const source of walls) {
    if (!source || !valid(source.a) || !valid(source.b)) continue;
    const a=px(source.a),b=px(source.b),d=delta(b,a);
    const length=Math.hypot(d.x,d.y);
    if (length<epsilon || !Number.isFinite(length)) continue;
    candidates.push({source,a,b,length,dir:{x:d.x/length,y:d.y/length},tips:{a:{blocked:false},b:{blocked:false}}});
  }
  const kept:Segment[]=[];
  for (const line of [...candidates].sort((a,b)=>b.length-a.length)) {
    if (!kept.some(longer=>sameTrace(line,longer,tolerance*.7))) kept.push(line);
  }
  for (let i=0;i<kept.length;i++) {
    for (let j=i+1;j<kept.length;j++) inspectPair(kept[i],kept[j],tolerance,width,height);
  }
  function finalPoint(line:Segment,end:End) {
    const {blocked,joint}=line.tips[end];
    if (blocked || !joint) return line.source[end];
    const {point,target,mate}=joint;
    // Do not move one half of a corner if the other half was vetoed.
    if (mate && (target.tips[mate].blocked || target.tips[mate].joint?.target!==line)) return line.source[end];
    if (Math.hypot(point.x-line[end].x,point.y-line[end].y)<epsilon) return line.source[end];
    return {x:point.x*100/width,y:point.y*100/height};
  }
  const accepted=new Set(kept);
  return candidates.filter(line=>accepted.has(line)).map(line=>({a:finalPoint(line,'a'),b:finalPoint(line,'b')}));
}
