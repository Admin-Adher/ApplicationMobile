import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';
import { galleryProfile } from './volume-gallery';

const samples=Array.from({length:20},(_,i)=>(i+.5)/20);
const hits=(check:(t:number)=>boolean)=>samples.filter(check).length;

// The short ends of a gallery can carry the same fine outline as its long
// edge. A pair of terminal piers and a clear aisle are necessary evidence.
// A low rail is a rendering convention, never a measured parapet height.
export function gallerySides(sheet:SheetPixels,level:VolumeLevel){
  const walls=level.structuralWalls,rails=level.rails,posts=level.posts,rings=level.footprints;
  const {width:w,height:h,pixels}=sheet;
  if(!walls?.length||walls.length>512||!rings?.length||rings.reduce((n,r)=>n+r.length,0)>4096||
     !rails?.length||rails.length>200||!posts?.length||posts.length>200||
     !Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<96||Math.max(w,h)>2400||
     w*h>4_000_000||w*h!==pixels.length||
     rings.some(r=>r.length<3||r.some(p=>!(p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100))))return;
  const profile=galleryProfile(sheet,rings,false);
  if(!profile?.sides)return;
  const {u,v,at,point,top,inner,back,facade,left,right,extent}=profile;
  const ink=(x:number,y:number)=>255-at(Math.floor(x),Math.floor(y));
  const local=(line:WallTrace)=>{
    const a=u(line.a),b=u(line.b),c=v(line.a),d=v(line.b);
    return {line,x:Math.min(a,b),X:Math.max(a,b),y:Math.min(c,d),Y:Math.max(c,d)};
  };
  const lines=walls.map(local),edges=rails.map(local),piers=posts.map(local);
  const gates=[...level.doors??[],...level.openings??[],...level.sliders??[],...level.passages??[],
    ...level.thresholds??[],...level.sideAccess??[],...level.suiteAccess??[],...level.slidingAccess??[],
    ...level.halls??[]].map(local);
  const change=new Map<WallTrace,WallTrace[]>(),lowered:WallTrace[]=[];
  const depth=facade-back,size=back-inner;
  if(size<7||size>21||depth<size*2.7||depth>size*10)return;
  for(const [edge,dir] of [[left,1],[right,-1]]){
    const sides=lines.filter(l=>l.X-l.x<.6&&Math.abs(edge-l.x)<4&&
      l.y>=top&&l.y<=inner+2&&l.Y>facade+3&&l.Y<facade+size*1.6);
    if(sides.length!==1)continue;
    const side=sides[0],x=side.x;
    const pier=(y:number,Y:number)=>piers.some(q=>q.x<=x+1&&q.X>=x-1&&q.X-q.x>=size*.6&&
      q.y>y&&q.Y<Y&&q.Y-q.y<1);
    if(!pier(inner,back)||!edges.some(q=>q.x<=x&&q.X>=x&&q.y>=top&&q.Y<=inner)||
       [...lines,...gates,...edges].some(q=>q!==side&&q.x<x+3&&q.X>x-3&&q.y<facade-1&&q.Y>back+1))continue;
    // A material return has ink on the inward side. Verify the fine
    // outboard stroke as well as blank space on BOTH sides of the detail.
    if(hits(t=>{
      const y=back+1+t*(depth-2);
      const dark=(d:number)=>ink(x+d*dir,y);
      return dark(0)>167&&dark(-1)>75&&dark(-2)>61&&dark(-1)+dark(-2)<340&&
        [-4,-3,1,2,3,4].every(d=>dark(d)<80);
    })<18)continue;
    if(hits(t=>ink(x+dir*(2+size*.4*t),facade+size*.45)>103)<18||
       hits(t=>ink(x+dir*size*.4,back+3+(depth-7)*t)<90)<17)continue;
    // The pier at the parapet already exists. Retain the facade end
    // unless a separate post already occupies that exact position.
    change.set(side.line,pier(facade,side.Y)?[]:[{a:point(x,facade),b:point(x,side.Y)}]);
    lowered.push({a:point(x,back),b:point(x,facade)});
  }

  // At the opposite edge a short run of two parallel rails can be
  // classified as two full-height walls. Lower only the printed interval
  // between existing rails, keeping any non-overlapping masonry return.
  const along=lines.filter(l=>l.Y-l.y<.6&&l.y>extent-2*size&&l.Y<=extent+1);
  const flush=(x:number,y:number,dir:number)=>edges.some(q=>q.Y-q.y<.6&&Math.abs(q.y-y)<.7&&
    Math.abs((dir<0?q.X:q.x)-x)<.7&&q.X-q.x>4*size);
  for(const a of along){
    const span=a.X-a.x;
    if(span<size*1.4||span>size*4||!flush(a.x,a.y,-1)||!flush(a.X,a.y,1))continue;
    const mates=along.filter(b=>b.y-a.y>=size*.7&&b.y-a.y<=size*1.4&&extent-b.y<3&&
      b.x<=a.x+.4&&b.X>=a.X-.4&&a.x-b.x<=size&&b.X-a.X<=size&&
      (flush(b.x,b.y,-1)||flush(b.X,b.y,1)));
    if(mates.length!==1)continue;
    const b=mates[0],d=b.y-a.y;
    if(change.has(b.line)||[...lines,...edges,...gates].some(q=>q!==a&&q!==b&&q.x<a.X-1&&q.X>a.x+1&&
       q.y<b.y+2&&q.Y>a.y-2))continue;
    if(hits(t=>{
      const x=a.x+span*(.2+.65*t);
      return ink(x,a.y)>170&&ink(x,b.y)>170&&ink(x,a.y-2)<65&&ink(x,b.y+2)<65&&
        [.27,.38,.66,.78].every(s=>ink(x,a.y+s*d)<112);
    })<18)continue;
    const start=Math.max(a.x,b.x),end=Math.min(a.X,b.X);
    const cross=(x:number,X:number)=>({a:point(x,b.y),b:point(X,b.y)});
    const keep:WallTrace[]=[];
    if(start-b.x>.5)keep.push(cross(b.x,start));
    if(b.X-end>.5)keep.push(cross(end,b.X));
    change.set(a.line,[]);
    change.set(b.line,keep);
    lowered.push(a.line,cross(start,end));
  }
  if(!change.size||change.size>16||rails.length+lowered.length>200)return;
  return {updated:{...level,structuralWalls:walls.flatMap(wall=>change.get(wall)??[wall]),
    rails:[...rails,...lowered]},repairs:[...change.keys()]};
}
