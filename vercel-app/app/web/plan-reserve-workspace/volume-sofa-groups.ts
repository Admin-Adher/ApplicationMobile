import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';

// The main and return share a vertex exactly. Check the two axes as
// well so that merely touching chairs and independent sofas stay separate.
// Tests use affine coordinates to survive rotation and foreshortening.
export function sofaGroups(sofas:Point[][]) {
  const groups:{main:Point[];side?:Point[];outline:Point[]}[]=[];
  for(let i=0;i<sofas.length;i++){
    const main=sofas[i],next=sofas[i+1];
    const [a,b,c,d]=main;
    if(next?.length===4&&d&&next[0].x===d.x&&next[0].y===d.y){
      const x=b.x-a.x,y=b.y-a.y,u=d.x-a.x,v=d.y-a.y,det=x*v-y*u;
      const local=(p:Point)=>({s:((p.x-d.x)*v-(p.y-d.y)*u)/det,t:((p.y-d.y)*x-(p.x-d.x)*y)/det});
      const p=local(next[1]),q=local(next[2]),r=local(next[3]);
      if(Math.abs(p.s)<1e-6&&p.t>0&&r.s>0&&r.s<.5&&Math.abs(r.t)<1e-6&&
        Math.abs(q.s-r.s)<1e-6&&Math.abs(q.t-p.t)<1e-6){
        groups.push({main,side:next,outline:[a,b,c,next[3],next[2],next[1]]});
        i++;
        continue;
      }
    }
    groups.push({main,outline:main});
  }
  return groups;
}

// A console is measured only alongside a corner sofa and an independent
// low table. Remove only an isolated duplicate of its full back edge.
export function withoutConsoleEdges(walls:WallTrace[],consoles:Point[][]|undefined,
    connections:WallTrace[],width:number,height:number){
  if(!consoles?.length||consoles.length>32||walls.length>512||connections.length>512)return walls;
  const px=(p:Point)=>({x:p.x*width/100,y:p.y*height/100});
  const gap=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
  const traces=[...walls,...connections];
  return walls.filter(wall=>{
    const a=px(wall.a),b=px(wall.b),length=gap(a,b);
    if(!(length>0))return true;
    const tolerance=Math.min(3,length*.035);
    if(!consoles.some(quad=>{
      if(quad.length!==4)return false;
      const p=px(quad[0]),q=px(quad[1]);
      return Math.max(gap(a,p),gap(b,q))<=tolerance||Math.max(gap(a,q),gap(b,p))<=tolerance;
    }))return true;
    // Keep an entire cross-wall, jamb, return, or neighbour arriving at
    // either end. Project even long oblique segments into the wall frame.
    const local=(p:Point)=>{
      const x=(p.x-a.x)/length,y=(p.y-a.y)/length;
      return {s:x*(b.x-a.x)+y*(b.y-a.y),t:y*(b.x-a.x)-x*(b.y-a.y)};
    };
    const pad=Math.max(4,2*tolerance);
    return traces.some(other=>{
      if(wall===other)return false;
      const p=local(px(other.a)),q=local(px(other.b));
      if(Math.max(p.s,q.s)<-pad||Math.min(p.s,q.s)>length+pad||
        Math.max(p.t,q.t)<-pad||Math.min(p.t,q.t)>pad)return false;
      if(Math.abs(p.t)<=pad||Math.abs(q.t)<=pad)return true;
      const crossing=p.s+(q.s-p.s)*p.t/(p.t-q.t);
      return crossing>=-pad&&crossing<=length+pad;
    });
  });
}
