import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
type Candidate={walls:WallTrace[];doors:WallTrace[];slidingAccess:WallTrace[];posts?:VolumeLevel['posts']};
const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
const diff=(a:Point,b:Point)=>({x:a.x-b.x,y:a.y-b.y});
const dot=(a:Point,b:Point)=>a.x*b.x+a.y*b.y;
const norm=(a:Point)=>Math.hypot(a.x,a.y);
const cross=(a:Point,b:Point)=>a.x*b.y-a.y*b.x;

// One-to-one matching of existing openings is independent of the raster
// detector. A mirrored jamb can reverse the order of the endpoints.
export function clearVestibule(source:VolumeLevel,change:Candidate){
  const {walls,doors,slidingAccess,posts=source.posts??[]}=change;
  const prior=source.doors??[],sliding=source.slidingAccess??[];
  if(!walls.length||walls.length>512||doors.length>200||slidingAccess.length>200||posts.length>200||
     doors.length<prior.length||slidingAccess.length!==sliding.length||posts.length<(source.posts?.length??0)||
     !(source.width>0&&source.height>0))return false;
  const ratio=2000/Math.max(source.width,source.height);
  const px=(p:Point)=>({x:p.x*source.width*ratio/100,y:p.y*source.height*ratio/100});
  const gap=(a:Point,b:Point)=>norm(diff(px(a),px(b)));
  if([...walls,...doors,...slidingAccess,...posts].some(l=>!l||!valid(l.a)||!valid(l.b)||gap(l.a,l.b)<.01))return false;
  function preserved(old:WallTrace[],next:WallTrace[]){
    const free=new Set(next);
    for(const l of old){
      if(free.delete(l))continue;
      const matches=[...free].filter(q=>Math.min(
        Math.max(gap(l.a,q.a),gap(l.b,q.b)),Math.max(gap(l.a,q.b),gap(l.b,q.a))
      )<=5&&gap(q.a,q.b)>=.8*gap(l.a,l.b));
      if(matches.length!==1)return false;
      free.delete(matches[0]);
    }
    return true;
  }
  if(!preserved(prior,doors)||!preserved(sliding,slidingAccess)||!preserved(source.posts??[],posts))return false;
  const kept=new Set(source.structuralWalls);
  const oldGaps=new Set([...prior,...sliding,...source.openings??[],...source.passages??[],
    ...source.sliders??[],...source.sideAccess??[],...source.suiteAccess??[],...source.halls??[]]);
  const gaps=[...doors,...slidingAccess,...source.openings??[],...source.passages??[],
    ...source.sliders??[],...source.sideAccess??[],...source.suiteAccess??[],...source.halls??[]];
  const changed=walls.filter(l=>!kept.has(l));
  for(const g of gaps){
    const a=px(g.a),axis=diff(px(g.b),a),len=norm(axis);
    if(!(len>0))return false;
    const u={x:axis.x/len,y:axis.y/len};
    const margin=Math.min(1.5,len*.1);
    // Test only the affected pairs. Existing defects outside this repair
    // are handled by the broader audit and must not hide a local defect.
    for(const l of oldGaps.has(g)?changed:walls){
      const p=diff(px(l.a),a),q=diff(px(l.b),a);
      const s=dot(p,u),t=dot(q,u);
      if(Math.max(s,t)<=margin||Math.min(s,t)>=len-margin)continue;
      const left=cross(p,u),right=cross(q,u);
      if(Math.max(Math.abs(left),Math.abs(right))<.8)return false;
      if(left*right<=0&&left!==right){
        const hit=s+(t-s)*left/(left-right);
        if(hit>margin&&hit<len-margin)return false;
      }
    }
  }
  return true;
}
