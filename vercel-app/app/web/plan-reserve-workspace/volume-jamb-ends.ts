import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];

// Extend an ordinary joint to close small cracks, but never extend
// a collinear wall into a door. Undo the vertical foreshortening
// before comparing bearings. Ends can have different neighbours.
export function wallEnds(openings:WallTrace[],tilt:number,gauge:number){
  const sin=Math.sin(tilt),join=gauge*.32;
  const ends=new Map<number,Map<number,Point[]>>();
  function add(at:Point,towards:Point){
    let row=ends.get(at.x);
    if(!row)ends.set(at.x,row=new Map());
    let targets=row.get(at.y);
    if(!targets)row.set(at.y,targets=[]);
    targets.push(towards);
  }
  for(const {a,b} of openings){add(a,b);add(b,a);}
  return (at:Point,other:Point)=>{
    const targets=ends.get(at.x)?.get(at.y);
    if(!targets)return join;
    const dx=at.x-other.x,dy=(at.y-other.y)/sin;
    for(const p of targets){
      const x=p.x-at.x,y=(p.y-at.y)/sin,dot=dx*x+dy*y;
      if(dot>0&&Math.abs(dx*y-dy*x)<dot*.25)return 0;
    }
    return join;
  };
}
