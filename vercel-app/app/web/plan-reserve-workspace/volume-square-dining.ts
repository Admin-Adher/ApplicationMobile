import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { contours } from './volume-seat-dining';

type Shapes=ReturnType<typeof contours>;
type Ink=(x:number,y:number)=>boolean;

// Compact four-place settings and two square tops pushed together.
// A chair contour can open at raster resolution. Even in that case its
// back, both side strokes and the empty seat must be independently visible.
export function squareDining(ink:Ink,point:(x:number,y:number)=>Point,onSlab:(p:Point)=>boolean,shapes:Shapes){
  const tables:Point[][]=[],chairs:Point[][]=[],done:Point[]=[];
  const seats=shapes.filter(p=>p.side>=5&&p.side<=15&&p.fill>.42&&Math.max(p.w,p.h)<1.6*Math.min(p.w,p.h));
  if(seats.length<2||seats.length>1200)return {tables,chairs};
  let budget=18000,checks=100;
  const seat=(x:number,y:number,pitch:number)=>{
    let lo=0,hi=seats.length;
    while(lo<hi){
      const m=(lo+hi)>>1;
      if(seats[m].x<x-.13*pitch)lo=m+1;else hi=m;
    }
    for(let i=lo;i<seats.length&&seats[i].x<=x+.13*pitch;i++){
      const p=seats[i];
      if(p.side>=pitch*.3&&p.side<=pitch*.54&&Math.hypot(p.x-x,p.y-y)<.13*pitch)return true;
    }
    return false;
  };
  function group(x:number,y:number,u:number,v:number,pitch:number,paired:boolean){
    if(done.some(p=>Math.hypot(x-p.x,y-p.y)<pitch*1.6))return;
    const at=(s:number,t:number)=>({x:x+pitch*(s*u-t*v),y:y+pitch*(s*v+t*u)});
    const mark=(s:number,t:number)=>{
      const p=at(s,t);
      return ink(Math.floor(p.x),Math.floor(p.y));
    };
    const pt=(s:number,t:number)=>{
      const p=at(s,t);
      return point(p.x,p.y);
    };
    if(!onSlab(pt(0,0)))return;
    const half=paired?1:.5;
    const top=[pt(-half,-.5),pt(half,-.5),pt(half,.5),pt(-half,.5)];
    const set:Point[][]=[];
    function edge(s:number,t:number,ds:number,dt:number){
      let count=0;
      for(let k=0;k<24;k++){
        const d=(k-11.5)/12;
        if([0,-.7,.7,-1.4,1.4].some(q=>mark(s+ds*d+(dt?q/pitch:0),t+dt*d+(ds?q/pitch:0))))count++;
      }
      return count;
    }
    const sides=[edge(half,0,0,.49),edge(-half,0,0,.49),edge(0,.5,half,0),edge(0,-.5,half,0)];
    if(Math.min(...sides)<18||sides.reduce((n,k)=>n+k,0)<84||paired&&edge(0,0,0,.49)<21)return;
    // A round table with four places also has two pairs of opposite
    // chairs. Require the actual outer corners, beyond its circular rim.
    for(const i of [-1,1])for(const j of [-1,1]){
      if(![0,-1,1].some(ds=>[0,-1,1].some(dt=>mark(i*half+ds/pitch,j*.5+dt/pitch))))return;
    }
    let clear=0;
    for(const sign of paired?[-1,1]:[0])for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++)
      if(!mark(sign*.5+.2*i,.2*j))clear++;
    if(clear<(paired?14:6))return;
    function chair(s:number,t:number,ds:number,dt:number){
      const probe=(a:number,b:number)=>mark(s+a*ds-b*dt,t+a*dt+b*ds);
      let left=0,right=0,back=0,white=0;
      for(let i=0;i<12;i++){
        const d=.07+i*.03;
        if([.17,.21,.25,.29,.33].some(t=>probe(d,t)))left++;
        if([.17,.21,.25,.29,.33].some(t=>probe(d,-t)))right++;
        if([.37,.42,.47,.52,.57,.62].some(t=>probe(t,(i-5.5)*.032)))back++;
        if(!probe(.12+(i%4)*.06,(Math.floor(i/4)-1)*.09))white++;
      }
      if(Math.min(left,right)<8||back<9||white<7||left+right+back<29)return false;
      const corner=(a:number,b:number)=>pt(s+a*ds-b*dt,t+a*dt+b*ds);
      set.push([corner(.5,-.24),corner(0,-.24),corner(0,.24),corner(.5,.24)]);
      return true;
    }
    for(const sign of [-1,1]){
      if(!paired){
        if(!chair(.5*sign,0,sign,0)||!chair(0,.5*sign,0,sign))return;
        continue;
      }
      const row=[-.5,.5].map(s=>at(s,.75*sign)).filter(p=>seat(p.x,p.y,pitch));
      if(row.length===2){
        if(!chair(-.5,.5*sign,0,sign)||!chair(.5,.5*sign,0,sign))return;
      }else if(row.length||![.9,.95,1,1.05].some(t=>edge(0,t*sign,1.28,0)>=23))return;
    }
    if(set.length<2||chairs.length+set.length>120)return;
    if(![top,...set].every(q=>q.every(onSlab)&&onSlab({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2})))return;
    if(![-.8,-.4,0,.4,.8].every(s=>[-.3,0,.3].every(t=>onSlab(pt(s*half,t)))))return;
    tables.push(top);chairs.push(...set);done.push({x,y});
  }
  // Opposite chairs define the two axes. Check the orthogonal pair and
  // then the printed top itself, even when a leader bisects the surface.
  for(let i=0;i<seats.length;i++)for(let j=i+1;j<seats.length;j++){
    const a=seats[i],b=seats[j],dx=b.x-a.x,dy=b.y-a.y;
    if(dx>5*a.side)break;
    const length=Math.hypot(dx,dy),pitch=length/1.44;
    if(pitch<14||pitch>30||[a,b].some(p=>Math.abs(p.side/pitch-.41)>.095))continue;
    if(--budget<0)return {tables,chairs};
    const x=(a.x+b.x)/2,y=(a.y+b.y)/2;
    if(!seat(x-dy/2,y+dx/2,pitch)&&!seat(x+dy/2,y-dx/2,pitch))continue;
    if(--checks<0)break;
    group(x,y,dx/length,dy/length,pitch,false);
  }
  // Two closed, equally sized square panels sharing one side. The seats
  // on a side may be absent only at a continuous printed backing.
  const tops=shapes.filter(p=>p.fill>.88&&p.side>=12&&p.side<=27&&Math.abs(p.w-p.h)<p.side*.15);
  for(let i=0;i<tops.length;i++)for(let j=i+1;j<tops.length;j++){
    const a=tops[i],b=tops[j],dx=b.x-a.x,dy=b.y-a.y;
    if(dx>1.3*a.side)break;
    const d=Math.hypot(dx,dy);
    if(Math.min(Math.abs(dx),Math.abs(dy))>.075*d||[a,b].some(p=>Math.abs(p.side/d-.91)>.085))continue;
    if(--budget<0)return {tables,chairs};
    if(!seat(a.x-.75*dy,a.y+.75*dx,d)&&!seat(a.x+.75*dy,a.y-.75*dx,d))continue;
    if(--checks<0)return {tables,chairs};
    group((a.x+b.x)/2,(a.y+b.y)/2,dx/d,dy/d,d,true);
  }
  return {tables,chairs};
}
