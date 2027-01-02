import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import type {fitSofaBack} from './volume-sofa-backing';

const {abs,min,max}=Math;
type Frame=Parameters<typeof fitSofaBack>[1];

// A terrace seat may have been picked up by its inner pad. Match the
// three faint strokes of the surrounding frame in the rotated deck.
export function terraceFrame(n:VolumeLevel,{P,local,inside,faint,ink}:Frame):VolumeLevel{
  if(!faint||!n.loungers?.length||!n.decks?.length||!n.coffeeTables?.length||
    n.rooms.some(r=>r.confirmed)||n.loungers.length>100)return n;
  const here=(q:Point[])=>q.length===4&&q.every(p=>inside(local(p)));
  const group=n.loungers.filter(here);
  if(group.length!==1)return n;
  const seat=group[0],[a,b,c,d]=seat.map(local),s=Math.sign(a.x-b.x);
  const x=s*a.x,u=s*b.x,t=min(a.y,d.y),v=max(a.y,d.y),w=x-u,h=v-t;
  if(w<14||w>30||h<2*w||h>2.65*w||abs(a.x-d.x)>.3||abs(b.x-c.x)>.3||
     abs(a.y-b.y)>.3||abs(c.y-d.y)>.3)return n;
  const bounds=(q:Point[])=>{
    const ps=q.map(local),xs=ps.map(p=>s*p.x),ys=ps.map(p=>p.y);
    return {l:min(...xs),r:max(...xs),top:min(...ys),end:max(...ys)};
  };
  if(!n.coffeeTables.filter(here).map(bounds).some(z=>z.r<u-2&&z.r>u-w&&z.top>t&&z.end<v))return n;
  function edge(vertical:boolean,k:number,lo:number,hi:number,dir:number){
    const hits=(offset:number,dark=false)=>{
      let score=0;
      for(let j=0;j<32;j++){
        const p=lo+(hi-lo)*(j+.5)/32,r=k+dir*offset;
        if((dark?ink:faint!)(s*(vertical?r:p),vertical?p:r))score++;
      }
      return score;
    };
    if(max(hits(0),hits(.75))<25)return;
    let start=0,end=0,clear=false;
    for(let i=1.5;i<w*.37;i+=.25){
      const count=hits(i);
      if(!start&&count<19)clear=true;
      if(!clear||i<w*.135)continue;
      if(count>=26){
        if(hits(i,true)>20)continue;
        if(!start)start=i;
        end=i;
      }else if(start)break;
    }
    if(start&&end-start<=3.25)return (start+end)/2;
  }
  const back=edge(true,x,t+2,v-2,1),top=edge(false,t,u+2,x+2,-1),bottom=edge(false,v,u+2,x+2,1);
  if(!back||!top||!bottom||max(back,top,bottom)-min(back,top,bottom)>2)return n;
  const l=t-top,r=v+bottom,rear=x+back;
  if(!n.decks.map(bounds).some(z=>z.top<l&&z.end>r&&z.l<u&&z.r>rear))return n;
  const conflict=(z:ReturnType<typeof bounds>)=>z.r>u&&z.l<rear+.5&&z.top<r&&z.end>l;
  if([...n.guestWallView??[],...n.sliders??[],...n.doors??[],...n.rails??[],...n.posts??[],
      ...n.openings??[],...n.passages??[]].some(z=>conflict(bounds([z.a,z.b])))||
    [...n.tables??[],...n.chairs??[],...n.stairs??[],...n.armchairs??[],...n.coffeeTables]
      .some(q=>conflict(bounds(q))))return n;
  const first=a.y<d.y?l:r,last=a.y<d.y?r:l;
  const fitted=[P(s*rear,first),P(b.x,first),P(c.x,last),P(s*rear,last)];
  return fitted.every(p=>inside(local(p)))?{...n,loungers:n.loungers.map(q=>q===seat?fitted:q)}:n;
}
