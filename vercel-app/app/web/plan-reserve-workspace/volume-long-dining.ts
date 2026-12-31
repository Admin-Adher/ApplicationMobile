import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { contours } from './volume-seat-dining';

type Shapes=ReturnType<typeof contours>;
type Shape=Shapes[number];
type Ink=(x:number,y:number)=>boolean;

// Large shared tables often have no printed place settings. Start from
// two facing rows of enclosed seats, then require a separate back on each
// side, the two end chairs, and the actual four edges of the top.
export function longDining(ink:Ink,point:(x:number,y:number)=>Point,onSlab:(p:Point)=>boolean,shapes:Shapes) {
  const tables:Point[][]=[],chairs:Point[][]=[];
  const seats=shapes.filter(p=>p.fill>=.48&&p.side>=6&&p.side<=23&&Math.max(p.w,p.h)<2.6*Math.min(p.w,p.h));
  if(seats.length<10||seats.length>1000)return {tables,chairs};
  const used=new Set<Shape>();
  let budget=18000,checks=60;
  for(let i=0;i<seats.length;i++){
    const a=seats[i];
    if(used.has(a)||a.fill<.64)continue;
    for(let j=i+1;j<seats.length;j++){
      const b=seats[j],dx=b.x-a.x,dy=b.y-a.y;
      if(dx>20*a.side)break;
      if(used.has(a)||used.has(b)||b.fill<.64||Math.abs(a.side/b.side-1)>.25)continue;
      const length=Math.hypot(dx,dy),u=dx/length,v=dy/length;
      if(length<6*a.side||length>20*a.side)continue;
      if(--budget<0)return {tables,chairs};
      // A genuine end pair determines the spacing. Do not copy a row
      // into a gap or use the printed room name to complete a seat.
      for(let n=5;n<=10;n++){
        const span=(n-1)/2,pitch=length/(n-1);
        if(pitch<13||pitch>36||Math.abs(a.side/pitch-.55)>.1||Math.abs(b.side/pitch-.55)>.1)continue;
        const x=(a.x+b.x)/2,y=(a.y+b.y)/2;
        const at=(s:number,t:number)=>({x:x+pitch*(s*u-t*v),y:y+pitch*(s*v+t*u)});
        const find=(s:number,t:number,end=false)=>{
          const c=at(s,t),source=end?shapes:seats;
          let lo=0,hi=source.length;
          while(lo<hi){
            const m=(lo+hi)>>1;
            if(source[m].x<c.x-.19*pitch)lo=m+1;else hi=m;
          }
          for(let k=lo;k<source.length&&source[k].x<=c.x+.19*pitch;k++){
            const p=source[k];
            if(used.has(p)||p.side<(end?.25:.37)*pitch||p.side>.72*pitch||
              Math.hypot(p.x-c.x,p.y-c.y)>.19*pitch)continue;
            return p;
          }
        };
        const row=(t:number)=>Array.from({length:n},(_,k)=>find(k-span,t));
        const first=row(0);
        if(first.some(p=>!p))continue;
        for(const sign of [-1,1]){
          const opposite=row(sign*2.12);
          if(opposite.some(p=>!p))continue;
          const across=sign*1.06;
          const west=find(-span-1,across,true),east=find(span+1,across,true);
          if(!west||!east||Math.max(west.fill,east.fill)<.58||--checks<0)continue;
          const rowSeats=[...first,...opposite] as Shape[];
          if(rowSeats.filter(p=>p.fill>=.62&&p.side>.43*pitch).length<1.6*n)continue;
          const pos=(s:number,t:number)=>at(s,t+across);
          const hit=(s:number,t:number)=>{
            const p=pos(s,t);
            return ink(Math.floor(p.x),Math.floor(p.y));
          };
          const pt=(s:number,t:number)=>{const p=pos(s,t);return point(p.x,p.y);};
          function edge(vertical:boolean,side:number){
            const half=vertical?span+.73:.81;
            let best=0,offset=0;
            for(const step of [0,-1,1,-2,2]){
              const q=(half+step*.035)*side;
              let score=0;
              for(let k=0;k<48;k++){
                const along=(k-23.5)/24*(vertical?.74:span+.62);
                if([0,-1,1].some(d=>vertical?hit(q+d/pitch,along):hit(along,q+d/pitch)))score++;
              }
              if(score>best){best=score;offset=q;}
            }
            return {best,offset};
          }
          const l=edge(true,-1),r=edge(true,1),t=edge(false,-1),z=edge(false,1);
          if(Math.min(t.best,z.best)<37||Math.min(l.best,r.best)<32)continue;
          const group:Point[][]=[];
          function chair(s:number,d:number,ds:number,dt:number){
            const check=(along:number,side:number)=>hit(s+along*ds-side*dt,d+along*dt+side*ds);
            let back=0,left=0,right=0,clear=0;
            for(let k=0;k<12;k++){
              const side=(k-5.5)*.05,along=.03+.04*k;
              if([.47,.52,.57,.62,.67,.72].some(h=>check(h,side)))back++;
              if([.29,.34,.39,.44].some(h=>check(along,h)))left++;
              if([.29,.34,.39,.44].some(h=>check(along,-h)))right++;
              if(!check(.1+(k%4)*.09,(Math.floor(k/4)-1)*.15))clear++;
            }
            if(back<9||Math.min(left,right)<7||(!ds&&clear<6))return false;
            const corner=(a:number,b:number)=>pt(s+a*ds-b*dt,d+a*dt+b*ds);
            group.push([corner(.68,-.36),corner(0,-.36),corner(0,.36),corner(.68,.36)]);
            return true;
          }
          if(!chair(l.offset,0,-1,0)||!chair(r.offset,0,1,0))continue;
          for(let k=0;k<n;k++){
            const mid=(p:Shape)=>((p.x-x)*u+(p.y-y)*v)/pitch;
            if(!chair(mid(rowSeats[k]),t.offset,0,-1)||!chair(mid(rowSeats[n+k]),z.offset,0,1))break;
          }
          if(group.length!==2*n+2)continue;
          const top=[pt(l.offset,t.offset),pt(r.offset,t.offset),pt(r.offset,z.offset),pt(l.offset,z.offset)];
          if(!top.every(onSlab)||group.some(q=>!q.every(onSlab)))continue;
          let supported=true;
          for(let k=0;k<=2*n;k++)for(const d of [-.6,0,.6]){
            if(!onSlab(pt(l.offset+k*(r.offset-l.offset)/(2*n),d)))supported=false;
          }
          if(!supported||chairs.length+group.length>120)continue;
          tables.push(top);chairs.push(...group);
          for(const seat of [...rowSeats,west,east])used.add(seat);
          break;
        }
        if(used.has(a))break;
      }
    }
  }
  return {tables,chairs};
}
