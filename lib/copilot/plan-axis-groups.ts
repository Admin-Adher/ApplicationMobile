import type { PlanFeature, Point } from './plan-intelligence';

type Mark = { point: Point; index: number; code: string; letters: boolean };
type Pair = { a: Mark; b: Mark; ux: number; uy: number; length: number };

const axisCode = (label:string) => label.trim().toUpperCase().replace(/[,]/g,'.').replace(/[’‘′]/g,"'").replace(/[″"]/g,"''");
const project = (p:Pair,q:Point) => (q.x-p.a.point.x)*p.ux + (q.y-p.a.point.y)*p.uy;
const offset = (p:Pair,q:Point) => (q.y-p.a.point.y)*p.ux - (q.x-p.a.point.x)*p.uy;

function neighbouring(p: Pair, q: Pair) {
  if (p === q || p.a.letters !== q.a.letters || Math.abs(p.ux*q.uy-p.uy*q.ux) > .012) return false;
  const separation = Math.abs(offset(p,q.a.point));
  if (separation < 1 || separation > Math.min(p.length,q.length)*1.25) return false;
  const x = project(p,q.a.point), y = project(p,q.b.point);
  const left = Math.abs(Math.min(x,y)), right = Math.abs(Math.max(x,y)-p.length);
  const limit = Math.max(1.5, Math.min(p.length,q.length)*.10);
  // A shorter grid line may stop at a setback while sharing the other edge.
  return Math.min(left,right) < limit && (Math.max(left,right) < limit ||
    (Math.min(p.length,q.length) > .38*Math.max(p.length,q.length) && separation < Math.min(p.length,q.length)*.45));
}

function corroborated(p: Pair, marks: Mark[]) {
  // A second view can repeat every code, shifted by one column of the
  // drawing sheet. Observe the translation in the OTHER family as well.
  // Never connect a pair of views just because both are neatly aligned.
  const cross = marks.filter(m=>m.letters !== p.a.letters).map(m=>({
    code:m.code, along:project(p,m.point), side:offset(p,m.point),
  })).filter(m=>Math.abs(m.side) < p.length*2.2 && m.along > -p.length*1.1 && m.along < p.length*2.1);
  let row=false;
  for(let i=0;i<cross.length;i++){
    const a=cross[i];
    for(let j=0;j<i;j++){
      const b=cross[j], separation=Math.abs(a.side-b.side), span=Math.abs(a.along-b.along);
      if(a.code===b.code){
        if(separation<.05*p.length && Math.abs(span-p.length)<.06*p.length)return false;
      } else if(span>.13*p.length && separation<Math.max(.35,span*.035) &&
          Math.min(a.along,b.along)>-.08*p.length && Math.max(a.along,b.along)<1.08*p.length) {
        row=true;
      }
    }
  }
  return row;
}

/**
 * Display-only grouping, in page percentages. Opposite endpoint pairs
 * require exactly two occurrences, a parallel neighbour and evidence of
 * a transverse grid. A label repeated on the same border, in several
 * views, or without supporting marks remains a set of independent points.
 * Never edit the original evidence or the room geometry.
 */
export function groupPlanAxes<T extends PlanFeature>(axes:T[]):T[]{
  if(axes.length<6 || axes.length>600)return axes;
  const byCode=new Map<string,Mark[]>(), marks:Mark[]=[];
  for(const [index,point] of axes.entries()){
    if(!point.axis||point.kind!=='symbol'||point.reference||point.candidate||
       !(point.x>=0&&point.x<=100&&point.y>=0&&point.y<=100))continue;
    const code=axisCode(point.label);
    if(!/^(?:[A-Z]{1,2}(?:\.?\d{1,3})?|\d{1,4}(?:\.\d{1,2})?[A-Z]?)'{0,2}$/.test(code))continue;
    const mark={point,index,code,letters:/^[A-Z]/.test(code)};
    marks.push(mark);
    const group=byCode.get(code)??[];
    group.push(mark);
    byCode.set(code,group);
  }
  const pairs:Pair[]=[];
  for(const group of byCode.values()){
    if(group.length!==2)continue;
    const [a,b]=group;
    const dx=b.point.x-a.point.x,dy=b.point.y-a.point.y;
    const length=Math.hypot(dx,dy);
    if(length<9)continue;
    pairs.push({a,b,length,ux:dx/length,uy:dy/length});
  }
  const hidden=new Set<number>(), paired=new Map<number,Point[]>();
  const supported=pairs.filter(p=>pairs.some(q=>neighbouring(p,q)) && corroborated(p,marks));
  for(const p of supported){
    if(!supported.some(q=>neighbouring(p,q)))continue;
    const left=axes[p.a.index], right=axes[p.b.index];
    const second=right.confirmed&&!left.confirmed;
    const keep=second?p.b:p.a, other=second?p.a:p.b;
    paired.set(keep.index,[keep,other].map(({point:{x,y}})=>({x,y})));
    hidden.add(other.index);
  }
  if(!paired.size)return axes;
  return axes.flatMap((f,i)=>{
    const axisEnds=paired.get(i);
    return hidden.has(i)?[]:[axisEnds?{...f,axisEnds}:f];
  });
}
