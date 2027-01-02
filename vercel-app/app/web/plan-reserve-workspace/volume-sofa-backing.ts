import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import {defaultCeiling,metersAtScale} from './volume-heights';

type Frame={P:(x:number,y:number)=>Point;local:(p:Point)=>Point;inside:(p:Point)=>boolean;
  ink:(x:number,y:number)=>boolean;faint?:(x:number,y:number)=>boolean;scale:number};
const {abs,min,max}=Math;

// The first edge of the symbol is the back. Mirror the local horizontal
// axis when necessary, keeping the original front edge.
export function fitSofaBack(n:VolumeLevel,{local,P,inside,ink,faint,scale}:Frame):VolumeLevel{
  const walls=n.guestWallView,sofas=n.sofas;
  const breadth=n.metersPerWidth??metersAtScale(n.width,n.printScale);
  if(!faint||!walls||!sofas?.length||!(scale>0)||!breadth||!Number.isFinite(breadth)||
     breadth<=0||n.rooms.some(r=>r.confirmed))return n;
  const group=sofas.filter(q=>q.length===4&&q.every(p=>inside(local(p))));
  if(group.length!==1)return n;
  const couch=group[0],[a,b,c,d]=couch.map(local);
  const sign=Math.sign(a.x-d.x);
  const rear=sign*(a.x+b.x)/2,front=sign*(c.x+d.x)/2,w=rear-front;
  const t=min(a.y,b.y),bottom=max(a.y,b.y),h=bottom-t;
  if(w<=20||h<=w*1.35||h>=w*2.15||abs(a.x-b.x)>.4||abs(c.x-d.x)>.4||
     abs(a.y-d.y)>.4||abs(b.y-c.y)>.4)return n;
  const bounds=(points:Point[])=>{
    const xy=points.map(local),xs=xy.map(p=>sign*p.x),ys=xy.map(p=>p.y);
    return {l:min(...xs),r:max(...xs),top:min(...ys),end:max(...ys)};
  };
  const line=(s:{a:Point;b:Point})=>bounds([s.a,s.b]);
  const backs=walls.map(s=>({...line(s),s})).filter(z=>z.r-z.l<.4&&z.top<t&&z.end>bottom&&
    z.l>rear&&z.r<rear+w*.3);
  if(backs.length!==1)return n;
  const wall=backs[0],width=wall.s.widthPct??(defaultCeiling*.065*100/breadth);
  const face=(wall.l+wall.r)/2-width/(2*scale),gap=face-rear;
  if(!(width>0&&width<1&&gap>1&&gap<w*.16&&inside({x:sign*face,y:t})&&
       inside({x:sign*face,y:bottom})))return n;
  const overlaps=(z:ReturnType<typeof bounds>)=>z.top<bottom&&z.end>t;
  const conflict=[...n.openings??[],...n.doors??[],...n.passages??[],...n.sliders??[],
    ...n.suiteAccess??[],...n.slidingAccess??[],...n.panelTracks??[],...n.sideAccess??[],
    ...walls.filter(s=>s!==wall.s)].map(line).some(z=>overlaps(z)&&z.l<=wall.r+1&&z.r>=rear-1);
  if(conflict||[...n.nightstands??[],...n.consoles??[],...n.wardrobes??[],...n.bayCabinets??[],
    ...n.sideTables??[],...n.armchairs??[],...n.beds??[]].map(bounds).some(z=>
      overlaps(z)&&z.l<face&&z.r>rear))return n;

  // Require the wall and both end strokes, a clear seat, and the two
  // printed seams. A backing alone is insufficient to move a free sofa.
  const hits=(vertical:boolean,k:number,from:number,to:number,dark=false)=>{
    let count=0;
    for(let i=0;i<32;i++){
      const u=from+(to-from)*(i+.5)/32;
      if((dark?ink:faint)(sign*(vertical?k:u),vertical?u:k))count++;
    }
    return count;
  };
  const crosses=(y:number)=>[-.5,0,.5].some(offset=>hits(false,y+offset,front+2,face-1)>27);
  const seam=(y:number)=>[-.75,0,.75].some(offset=>hits(false,y+offset,rear-w*.25,rear)>26&&
    hits(false,y+offset,rear-w*.25,rear,true)>6);
  if(hits(true,face,t+1,bottom-1,true)<29||!crosses(t)||!crosses(bottom)||
     hits(true,front-1,t+2,bottom-2)<27||!seam(t+h*.35)||!seam(t+h*.65)||
     hits(true,(rear+front)/2,t+1,bottom-1,true)>=20)return n;
  // Keep the decorative pair at the same end relative to the
  // backrest, even if the detector traversed the outline in reverse.
  const start=P(sign*face,a.y),end=P(sign*face,b.y);
  const fitted=sign*(b.y-a.y)>0?[end,start,couch[3],couch[2]]:[start,end,couch[2],couch[3]];
  return {...n,sofas:sofas.map(q=>q===couch?fitted:q),threePanelBacks:[...n.threePanelBacks??[],fitted[0]]};
}
