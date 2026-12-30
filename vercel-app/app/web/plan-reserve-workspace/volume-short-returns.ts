import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);

// A short return may drift to the opposite face of a thick stroke.
// Project only onto a measured support. Never rotate an entire room,
// move an opening, or infer a new wall from an isolated dark line.
export function alignShortReturns(sheet:SheetPixels,level:VolumeLevel){
  const walls=level.structuralWalls??[],{width:w,height:h,pixels}=sheet;
  if(!walls.length||walls.length>512||!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||
     Math.min(w,h)<48||Math.max(w,h)>2400||w*h!==pixels.length)return walls;
  const gaps=[level.doors,level.passages,level.halls,level.slidingAccess,level.sideAccess,level.suiteAccess,
    level.sliders,level.openings,level.thresholds,level.panelTracks,level.rails,level.posts];
  if(gaps.some(g=>g&&g.length>512))return walls;
  const fixed=gaps.flatMap(g=>g??[]);
  const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  if(fixed.length>640||[...walls,...fixed].some(l=>!valid(l?.a)||!valid(l.b)))return walls;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  function frame(wall:WallTrace){
    const a=px(wall.a),b=px(wall.b),len=distance(a,b);
    const u=(b.x-a.x)/len,v=(b.y-a.y)/len;
    const t=(p:Point)=>(p.x-a.x)*u+(p.y-a.y)*v;
    const d=(p:Point)=>(p.y-a.y)*u-(p.x-a.x)*v;
    const near=(p:Point,m:number)=>Math.abs(d(p))<=m&&t(p)>=-m&&t(p)<=len+m;
    return {wall,a,b,len,u,v,t,d,near};
  }
  const lines=walls.map(frame),blocked=fixed.map(frame),doors=(level.doors??[]).map(frame);
  type Line=ReturnType<typeof frame>;
  const dot=(l:Line,r:Line)=>l.u*r.u+l.v*r.v;
  const changes=new Map<WallTrace,WallTrace>();
  const replace=(l:Line,p:Point,q:Point)=>p===l.a?{a:q,b:l.wall.b}:{a:l.wall.a,b:q};
  function hits(p:Point,q:Point,z:number){
    const len=distance(p,q),u=(q.x-p.x)/len,v=(q.y-p.y)/len;
    let n=0;
    for(let i=0;i<24;i++){
      const t=len*(.1+.8*(i+.5)/24);
      const x=Math.floor(p.x+t*u-z*v),y=Math.floor(p.y+t*v+z*u);
      if(x<0||y<0||x>=w||y>=h)continue;
      const c=pixels[y*w+x];
      if((c&255)+(c>>>8&255)+(c>>>16&255)<3*145)n++;
    }
    return n;
  }
  for(const l of lines){
    if(!(l.len>=10&&l.len<=32)||changes.has(l.wall))continue;
    for(const [p,q] of [[l.a,l.b],[l.b,l.a]]){
      if(blocked.some(g=>g.near(q,3)))continue;
      const supports=lines.filter(r=>r!==l&&r.near(q,3));
      if(supports.length!==1)continue;
      const r=supports[0],slope=Math.abs(dot(l,r));
      if(r.len<2*l.len||changes.has(r.wall)||Math.abs(r.d(q))>.35||slope<.055||slope>.145)continue;
      const t=r.t(p);
      if(t<0||t>r.len)continue;
      const tip={x:r.a.x+r.u*t,y:r.a.y+r.v*t};
      if(distance(q,tip)>3||blocked.some(g=>g.near(tip,3))||
         lines.some(m=>m!==r&&m!==l&&m.near(tip,3))||hits(p,tip,0)<22)continue;
      const point={x:tip.x*100/w,y:tip.y*100/h};
      const next=replace(l,q,point);
      if(t>6&&t<r.len-6){
        // Keep the pivot fixed. The closed leaf and the receiver must
        // independently confirm the direction of the double stroke.
        if(!doors.some(g=>g.len>9&&g.len<35&&Math.abs(dot(g,r))<.035&&
          ((distance(g.a,p)<.15&&g.t(q)<0)||(distance(g.b,p)<.15&&g.t(q)>g.len))))continue;
        if(![-3,3].some(z=>hits(p,tip,z)>=20&&hits(p,q,z)+4<=hits(p,tip,z)))continue;
      }else{
        // A cap between two parallel sides must share each corner.
        // Trim only the overlong side, and require a clear outer margin.
        const end=distance(q,r.a)<.1?r.a:distance(q,r.b)<.1?r.b:undefined;
        if(!end||l.len>20||blocked.some(g=>g.near(p,3)))continue;
        const other=lines.filter(m=>m!==l&&m.near(p,3));
        if(other.length!==1)continue;
        const b=other[0];
        if(b.len<2*l.len||Math.abs(dot(b,r))<.9999||changes.has(b.wall)||
           Math.min(distance(p,b.a),distance(p,b.b))>.1||!b.near(p,.1))continue;
        const far=end===r.a?r.b:r.a;
        if(distance(far,tip)>r.len-.5||Math.abs(r.t(far)-r.t(distance(p,b.a)<.1?b.b:b.a))>2)continue;
        const side=Math.sign((tip.x-p.x)*(far.y-p.y)-(tip.y-p.y)*(far.x-p.x));
        if(hits(p,tip,2*side)<20||hits(p,tip,-1.6*side)>3||hits(p,q,0)>19)continue;
        changes.set(r.wall,replace(r,end,point));
      }
      changes.set(l.wall,next);
      break;
    }
  }
  return changes.size?walls.map(l=>changes.get(l)??l):walls;
}
