import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { DoorCut } from './volume-entrance';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];

// A slightly skewed sill can cross the centre of an independently read
// swing. Neither the new wall ends nor a neighbouring door are evidence.
// Require the full threshold and both jambs on the original, uncut traces.
export function pairedThreshold(sheet:SheetPixels,original:WallTrace[],walls:WallTrace[],door:WallTrace,
  spans:ReadonlyMap<WallTrace,readonly DoorCut[]>,gate:(gap:WallTrace)=>boolean,
  intersects:(a:Point,b:Point,c:Point,d:Point)=>boolean){
  const at=({a,b}:WallTrace,t:number)=>({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
  const p=at(door,.1),q=at(door,.9);
  const hits=walls.filter(l=>intersects(p,q,l.a,l.b));
  if(hits.length!==1)return;
  const [line]=hits;
  const cuts=spans.get(line);
  if(cuts?.length!==1)return;
  const {lo,hi,threshold}=cuts[0];
  if(!threshold||lo!==threshold.lo||hi!==threshold.hi||!(lo>0&&hi>lo&&hi<1))return;
  const a=at(line,lo),b=at(line,hi);
  const distance=(p:Point,q:Point)=>Math.hypot((p.x-q.x)*sheet.width/100,(p.y-q.y)*sheet.height/100);
  const error=Math.min(Math.max(distance(a,door.a),distance(b,door.b)),
    Math.max(distance(a,door.b),distance(b,door.a)));
  if(error>Math.min(2.5,distance(a,b)*.11)||Math.min(distance(line.a,a),distance(line.b,b))<3)return;
  const x=(b.x-a.x)*sheet.width/100,y=(b.y-a.y)*sheet.height/100;
  const dx=(door.b.x-door.a.x)*sheet.width/100,dy=(door.b.y-door.a.y)*sheet.height/100;
  if(Math.abs(x*dy-y*dx)>=.15*distance(a,b)*distance(door.a,door.b))return;
  const r=at({a,b},.1),s=at({a,b},.9);
  const across=original.filter(e=>e!==line&&intersects(r,s,e.a,e.b));
  if(across.length!==1||!spans.get(across[0])?.some(c=>!c.threshold&&
    distance(door.a,at(across[0],c.lo))<1e-6&&distance(door.b,at(across[0],c.hi))<1e-6))return;
  if(walls.some(e=>e!==line&&intersects(r,s,e.a,e.b))||!gate(door)||!gate({a,b}))return;
  return {index:walls.indexOf(line),parts:[{a:line.a,b:a},{a:b,b:line.b}]};
}
