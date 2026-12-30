import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];

// A square return reaches the outer face of its neighbour. Only apply
// that extra material at a shared end, never across a gap in the plan.
export function wallEnds(openings:WallTrace[],tilt:number,gauge:number,walls:WallTrace[]=[]){
  const sin=Math.sin(tilt),join=gauge*.32;
  type Neighbours={gaps:Point[];walls:Point[]};
  const ends=new Map<string,Neighbours>();
  // Absorb only floating point differences between projected copies
  // of the same vertex. This tolerance is a millionth of a CSS pixel.
  const key=(p:Point)=>Math.round(p.x*1e6)+':'+Math.round(p.y*1e6);
  function add(at:Point,towards:Point,kind:keyof Neighbours){
    const id=key(at);
    let node=ends.get(id);
    if(!node)ends.set(id,node={gaps:[],walls:[]});
    node[kind].push(towards);
  }
  for(const {a,b} of openings){add(a,b,'gaps');add(b,a,'gaps');}
  for(const {a,b} of walls){add(a,b,'walls');add(b,a,'walls');}
  return (at:Point,other:Point)=>{
    const node=ends.get(key(at));
    if(!node)return join;
    // Compare bearings on the floor plane before vertical foreshortening.
    const dx=at.x-other.x,dy=(at.y-other.y)/sin;
    for(const p of node.gaps){
      const x=p.x-at.x,y=(p.y-at.y)/sin,dot=dx*x+dy*y;
      if(dot>0&&Math.abs(dx*y-dy*x)<dot*.25)return 0;
    }
    for(const p of node.walls){
      const x=p.x-at.x,y=(p.y-at.y)/sin;
      if(Math.abs(dx*x+dy*y)<Math.abs(dx*y-dy*x)*.05)return gauge*.5;
    }
    return join;
  };
}

// An illustrative partition is about 17.5 cm for a conventional 2.7 m
// storey. Keep that proportion at close range. A fixed pixel ceiling
// makes the wall shrink relative to the slab as the viewer zooms in.
export function wallGauge(rise:number,tilt:number) {
  return Math.max(1.8,rise/Math.cos(tilt)*.065);
}
