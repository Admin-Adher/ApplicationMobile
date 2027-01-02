import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {RowSpace} from './volume-guest-row';
import {insideRoom,type VolumeLevel} from './volume-geometry';

const {abs,min,max}=Math;
// A guest row may include both a wall-backed settee and a detached
// terrace bench. Re-read their outlines separately after fitting the wall.
export function rowSeating(n:VolumeLevel,{box,span,ink,X,Y,P}:RowSpace,half:number):VolumeLevel{
  if(!n.guestWallView||!n.sliders||!n.footprints||!half||half>4||n.rooms.some(r=>r.confirmed)||
     (n.loungers?.length??0)>80||(n.sofas?.length??0)>100||n.threePanelBacks?.length)return n;
  const walls=n.guestWallView.map(span),glass=n.sliders.map(span).filter(z=>z.h<.5);
  const items=[n.sofas,n.loungers,n.beds,n.nightstands,n.tables,n.sideTables,n.armchairs,n.chairs,
    n.wardrobes,n.consoles,n.benches,n.lowTables,n.serviceVoids,n.headboardBackings].flatMap(a=>a??[]).map(box);
  const lines=[...n.guestWallView,...n.doors??[],...n.sliders,...n.openings??[],...n.posts??[],
    ...n.passages??[],...n.rails??[],...n.panelTracks??[]].map(span);
  const clear=(q:Point[],next:Point[])=>{
    const a=box(next);
    const crosses=(z:typeof a)=>z.l<a.r-.1&&z.r>a.l+.1&&z.t<a.b-.1&&z.b>a.t+.1;
    return !items.some(z=>z.q!==q&&crosses(z))&&!lines.some(crosses)&&
      next.every(p=>n.footprints!.reduce((v,r)=>v!==insideRoom(p,r),false));
  };
  function hits(x:number,y:number,u:number,v:number,limit=238){
    let h=0;
    for(let i=0;i<32;i++){
      const t=(i+.5)/32;
      if(ink(x+t*(u-x),y+t*(v-y),limit))h++;
    }
    return h;
  }
  const backs:Point[]=[];
  const sofas=n.sofas?.map(q=>{
    if(q.length!==4)return q;
    const {t,b,h,w,x}=box(q),back=X(q[0]),dir=Math.sign(x-back);
    if(w<20||w>40||h<1.38*w||h>1.92*w||abs(X(q[1])-back)>.2||
       abs(X(q[2])-X(q[3]))>.2||abs(Y(q[0])-Y(q[3]))>.2||abs(Y(q[1])-Y(q[2]))>.2||
       !glass.some(g=>g.l<x&&g.r>x&&g.y>b&&g.y<b+h*.45))return q;
    const near=walls.filter(z=>z.w<.3&&z.t<t&&z.b>b&&abs(z.x+dir*(z.s.widthPct?z.s.widthPct*10:half)-back)<.2);
    if(near.length!==1||hits(near[0].x,t,near[0].x,b,180)<26)return q;
    const U=(s:number)=>back+dir*s;
    // Both panel seams and a clear centre, then a continuous front
    // stroke joined at the arms. An adjacent table cannot supply a side.
    if(![.35,.65].every(k=>[-1,0,1].some(d=>hits(U(3),t+k*h+d,U(10),t+k*h+d)>=24))||
      hits(U(w*.62),t+3,U(w*.62),b-3,180)>14)return q;
    const strokes:number[]=[];
    for(let i=Math.floor(w);i<=min(w*1.35,h*.84);i++){
      if(hits(U(i+.5),t+2,U(i+.5),b-2,226)>=28)strokes.push(i+.5);
    }
    if(!strokes.length||strokes.at(-1)!-strokes[0]>2)return q;
    const depth=(strokes[0]+strokes.at(-1)!)*.5;
    if(depth<w||![t,b].every(y=>[-1,0,1].some(d=>hits(U(5),y+d,U(depth-1),y+d,246)>27)))return q;
    // Start at the glazing end so the pair of loose cushions stays
    // beside the window in both left- and right-handed rooms.
    const next=[P(back,b),P(back,t),P(U(depth),t),P(U(depth),b)];
    if(!clear(q,next))return q;
    backs.push(next[0]);
    return next;
  });
  // A balcony divider can be thicker than the room partition on
  // the same axis. Fit its visible finish only between glass and rail.
  // Leave the structural trace, both neighbouring bays and doors intact.
  const sides:NonNullable<VolumeLevel['guestWallView']>=[];
  const rails=(n.rails??[]).map(span).filter(z=>z.h<.3);
  function divider(q:Point[],next:Point[],dir:number){
    const {x,t,b}=box(next),u=X(next[0]);
    const near=walls.filter(z=>z.w<.3&&z.t<t&&z.b>b&&dir*(z.x-u)>0&&dir*(z.x-u)<14);
    if(near.length!==1)return;
    const wall=near[0],edge=wall.x-dir*(wall.s.widthPct?wall.s.widthPct*10:half);
    const start=glass.find(g=>g.l<x&&g.r>x&&g.y<t&&g.y>t-12)??
      walls.find(g=>g.h<.3&&g.l<x&&g.r>x&&g.y<t&&g.y>t-12&&
        glass.some(a=>abs(a.y-g.y)<.5&&min(abs(a.l-g.r),abs(a.r-g.l))<1));
    const end=rails.find(g=>g.l<x&&g.r>x&&g.y>b&&g.y<b+10);
    if(!start||!end||wall.t>start.y||wall.b<end.y)return;
    const from=start.y+half,to=end.y;
    if(from>=t||to<=b||hits(wall.x,from+3,wall.x,to-1,165)<28)return;
    const gap=dir*(edge-u);
    if(gap<3||gap>11)return;
    for(let i=1;i<gap-1;i++){
      const face=u+dir*i;
      if(![face,face+dir].every(a=>hits(a,from+3,a,to-1,155)>=29))continue;
      const panel=[P(edge,from),P(face,from),P(face,to),P(edge,to)];
      if(!clear(q,panel))return;
      const mid=(face+edge)/2;
      sides.push({a:P(mid,from),b:P(mid,to),widthPct:abs(face-edge)/20});
      return;
    }
  }
  const loungers=n.loungers?.map(q=>{
    if(q.length!==4)return q;
    const {t,b,h,w,x}=box(q),rear=X(q[0]),front=X(q[1]),dir=Math.sign(rear-front);
    if(w<10||w>30||h<2*w||h>2.65*w||abs(X(q[3])-rear)>.2||abs(X(q[2])-front)>.2||
       abs(Y(q[0])-b)>.2||abs(Y(q[1])-b)>.2||abs(Y(q[2])-t)>.2||abs(Y(q[3])-t)>.2||
       !glass.some(g=>g.l-w*1.5<x&&g.r+w*1.5>x&&g.y<t&&g.y>t-h*.5))return q;
    // The detected rectangle is the inner pad. Follow all three rails
    // of its U-shaped frame, leaving the space behind the bench clear.
    for(let i=2;i<=w*.36;i++){
      const d=i+.5,u=rear+dir*d;
      if(hits(rear+dir*(d-1),t+1,rear+dir*(d-1),b-1)>8||hits(u,t+1,u,b-1)<28||
        ![t-d,b+d].every(y=>hits(front+dir*2,y,u,y,241)>27)||
        ![t-d+1,b+d-1].every(y=>hits(front+dir*2,y,rear,y,241)<10))continue;
      const next=[P(u,b+d),P(front,b+d),P(front,t-d),P(u,t-d)];
      if(walls.some(z=>z.w<.3&&z.t<b+d&&z.b>t-d&&dir*(z.x-u)>=0&&
        dir*(z.x-u)<(z.s.widthPct?z.s.widthPct*10:half)+.4))return q;
      if(!clear(q,next))return q;
      divider(q,next,dir);
      return next;
    }
    return q;
  });
  return {...n,sofas,loungers,...(sides.length?{guestWallView:[...n.guestWallView,...sides]}:{}),
    ...(backs.length?{threePanelBacks:backs}:{})};
}
