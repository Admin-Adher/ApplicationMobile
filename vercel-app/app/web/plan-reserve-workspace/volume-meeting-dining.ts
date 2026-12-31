import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { contours } from './volume-seat-dining';

type Ink=(x:number,y:number)=>boolean;

// Conference furniture has no end chairs. Each bank of four faces the
// opposite bank across one printed panel. Two consecutive panels must
// have an actual transverse divider, not just a long row of marks.
export function meetingDining(ink:Ink,point:(x:number,y:number)=>Point,
  onSlab:(p:Point)=>boolean,shapes:ReturnType<typeof contours>){
  const tables:Point[][]=[],chairs:Point[][]=[];
  const seats=shapes.filter(p=>Math.min(p.w,p.h)>=8&&Math.max(p.w,p.h)<=23&&
    p.fill>=.48&&Math.max(p.w,p.h)<1.4*Math.min(p.w,p.h));
  if(seats.length<8||seats.length>700)return {tables,chairs};
  type Seat=typeof seats[number];
  const used=new Set<Seat>();
  let budget=6000,checks=32;
  for(const vertical of [false,true]){
    const s=(p:Seat)=>vertical?p.y:p.x,t=(p:Seat)=>vertical?p.x:p.y;
    const length=(p:Seat)=>vertical?p.h:p.w,depth=(p:Seat)=>vertical?p.w:p.h;
    const all=seats.filter(p=>length(p)>=depth(p)).sort((a,b)=>s(a)-s(b));
    for(const n of [8,4])for(let i=0;i<all.length;i++)for(let j=i+1;j<all.length;j++){
      const a=all[i],b=all[j],pitch=(s(b)-s(a))/(n-1);
      if(pitch>36)break;
      if(pitch<16||used.has(a)||used.has(b)||Math.abs(t(a)-t(b))>pitch*.055||
        Math.abs(length(a)/pitch-.59)>.07||Math.abs(length(b)/pitch-.59)>.07)continue;
      if(--budget<0)return {tables,chairs};
      let start=i;
      while(start>0&&s(all[start-1])>s(a)-1.2*pitch)start--;
      const first:Seat[]=[],last:Seat[]=[];
      for(let k=start;k<all.length&&s(all[k])<s(b)+1.2*pitch;k++){
        const p=all[k],offset=(t(p)-t(a))/pitch;
        if(Math.min(Math.abs(offset),Math.abs(offset-2.28))>.11||used.has(p)||
          Math.abs(length(p)/pitch-.59)>.07||Math.abs(depth(p)/pitch-.51)>.07)continue;
        (offset<1?first:last).push(p);
      }
      if(![first,last].every(r=>r.length===n&&r.every((p,k)=>Math.abs(s(p)-s(a)-k*pitch)<pitch*.08&&
        Math.abs(t(p)-t(r[0]))<pitch*.06)))continue;
      const group=[...first,...last];
      if(group.filter(p=>p.fill<.82).length>1)continue;
      if(--checks<0)return {tables,chairs};
      const x=(s(a)+s(b))/2,y=group.reduce((sum,p)=>sum+t(p),0)/group.length;
      const at=(u:number,v:number)=>{
        const i=x+u*pitch,j=y+v*pitch;
        return vertical?{x:j,y:i}:{x:i,y:j};
      };
      const mark=(u:number,v:number)=>{const p=at(u,v);return ink(Math.floor(p.x),Math.floor(p.y));};
      const pt=(u:number,v:number)=>{const p=at(u,v);return point(p.x,p.y);};
      const span=n/2;
      function edge(u:number,v:number,du:number,dv:number){
        let hits=0;
        for(let k=0;k<48;k++){
          const f=(k-23.5)/24;
          if([0,-1,1,-1.7,1.7].some(d=>mark(u+du*f+(dv?d/pitch:0),v+dv*f+(du?d/pitch:0))))hits++;
        }
        return hits>=45;
      }
      if(!edge(0,-.77,span,0)||!edge(0,.77,span,0)||!edge(-span,0,0,.74)||
        !edge(span,0,0,.74)||n===8&&!edge(0,0,0,.74))continue;
      const panels:Point[][]=[],places:Point[][]=[];
      for(let k=-span;k<span;k+=4)
        panels.push([pt(k,-.77),pt(k+4,-.77),pt(k+4,.77),pt(k,.77)]);
      for(const p of group){
        const mid=(s(p)-x)/pitch,sign=Math.sign(t(p)-y);
        let back=0,clear=0;
        for(let k=0;k<12;k++){
          const d=(k-5.5)*.045;
          if([1.51,1.55,1.59,1.63].some(v=>mark(mid+d,sign*v)))back++;
          if(!mark(mid+d,sign*.43))clear++;
        }
        if(back<9||clear<9)break;
        const corner=(u:number,v:number)=>pt(mid+u,sign*v);
        places.push([corner(-.31,1.58),corner(-.31,.84),corner(.31,.84),corner(.31,1.58)]);
      }
      if(places.length!==2*n||chairs.length+places.length>64||
        ![...panels,...places].every(q=>q.every(onSlab)&&onSlab({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2})))continue;
      if(!group.every(p=>onSlab(point(p.x,p.y))&&onSlab(pt((s(p)-x)/pitch,0))))continue;
      tables.push(...panels);chairs.push(...places);
      for(const p of group)used.add(p);
    }
  }
  return {tables,chairs};
}
