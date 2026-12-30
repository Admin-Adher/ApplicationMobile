import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { insideRoom } from './volume-geometry';
import type { WallTrace } from './volume-walls';

export type BedContext = {
  footprints:Point[][];
  structuralWalls:WallTrace[];
  openings:WallTrace[];
  stairs:Point[][];
};

// Thick furniture strokes occasionally enclose an apparent void in a
// continuous floor. Only undo a complete, isolated U matching a verified
// mattress and a single nested cutout. Never shorten a connected wall.
export function fitBedFrames(beds:Point[][],frames:Point[][],context:BedContext){
  const {footprints,structuralWalls,openings,stairs}=context;
  const original={beds,footprints,structuralWalls};
  if(!frames.length||frames.length>24||footprints.length<2||footprints.length>64||
      structuralWalls.length>2000||openings.length>256||stairs.length>64||
      footprints.reduce((n,r)=>n+r.length,0)>4096)return original;
  const remove=new Set<WallTrace>(),fill=new Set<Point[]>(),extra:Point[][]=[];
  for(const q of frames){
    const [a,b,c,d]=q;
    const center={x:(a.x+c.x)/2,y:(a.y+c.y)/2};
    if(beds.some(bed=>insideRoom(center,bed))||stairs.some(run=>insideRoom(center,run)))continue;
    const enclosing=footprints.filter(r=>insideRoom(center,r));
    if(enclosing.length!==2)continue;
    // Work in the symbol's own basis, including on a rotated non-square page.
    const x=b.x-a.x,y=b.y-a.y,u=d.x-a.x,v=d.y-a.y,det=x*v-y*u;
    if(!Number.isFinite(det)||Math.abs(det)<1e-8)continue;
    const local=(p:Point)=>({x:((p.x-a.x)*v-(p.y-a.y)*u)/det,y:((p.y-a.y)*x-(p.x-a.x)*y)/det});
    const touches=(s:Point,t:Point)=>Math.max(s.x,t.x)>=-.045&&Math.min(s.x,t.x)<=1.045&&
      Math.max(s.y,t.y)>=-.045&&Math.min(s.y,t.y)<=1.045;
    const holes=enclosing.filter(r=>{
      const points=r.map(local);
      if(!points.every(p=>p.x>=-.04&&p.x<=1.04&&p.y>=-.04&&p.y<=1.04))return false;
      const area=Math.abs(points.reduce((sum,p,i)=>{
        const next=points[(i+1)%points.length];
        return sum+p.x*next.y-p.y*next.x;
      },0))/2;
      return area>.83&&area<1.04;
    });
    if(holes.length!==1||fill.has(holes[0]))continue;
    const near=(r:Point[])=>r.some((p,i)=>touches(local(p),local(r[(i+1)%r.length])));
    if(footprints.some(r=>r!==holes[0]&&near(r))||stairs.some(near)||
      openings.some(line=>touches(local(line.a),local(line.b))))continue;
    const edges=new Map<number,WallTrace>();
    let backed=false,blocked=false;
    for(const wall of structuralWalls){
      const s=local(wall.a),t=local(wall.b);
      if(!touches(s,t)){
        if(Math.min(s.x,t.x)<-.1&&Math.max(s.x,t.x)>1.1&&Math.abs(s.y-t.y)<.04&&
          Math.max(s.y,t.y)<-.045&&Math.min(s.y,t.y)>-.20)backed=true;
        continue;
      }
      const close=(p:Point,corner:Point)=>Math.hypot(p.x-corner.x,p.y-corner.y)<.059;
      const edge=[1,2,3].find(i=>{
        const p=local(q[i]),r=local(q[(i+1)%4]);
        return (close(s,p)&&close(t,r))||(close(s,r)&&close(t,p));
      });
      if(!edge||edges.has(edge)||remove.has(wall)){blocked=true;break;}
      edges.set(edge,wall);
    }
    if(blocked||!backed||edges.size!==3)continue;
    for(const edge of edges.values())remove.add(edge);
    fill.add(holes[0]);
    extra.push(q);
  }
  return extra.length?{beds:[...beds,...extra],footprints:footprints.filter(r=>!fill.has(r)),
    structuralWalls:structuralWalls.filter(wall=>!remove.has(wall))}:original;
}
