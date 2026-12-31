import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { contours } from './volume-seat-dining';

type Shape=ReturnType<typeof contours>[number];

// Compact dining layouts in enlarged plans. A separate closed seat is
// required at each place. Small locator diagrams cannot resolve the
// outlines of the chairs and the dashed place settings independently.
export function staffDining(ink:(x:number,y:number)=>boolean,point:(x:number,y:number)=>Point,
  onSlab:(p:Point)=>boolean,shapes:Shape[]){
  const tables:Point[][]=[],chairs:Point[][]=[];
  const compact=shapes.filter(p=>Math.min(p.w,p.h)>=14&&Math.max(p.w,p.h)<=1.32*Math.min(p.w,p.h));
  const tops=compact.filter(p=>Math.min(p.w,p.h)>=27&&Math.abs(p.h-p.w)<=.08*p.w);
  if(tops.length>160||compact.length>900)return {tables,chairs};
  function ring(c:Shape,r:number){
    let hits=0;
    for(let i=0;i<48;i++){
      const a=i*Math.PI/24;
      if([0,-1,1].some(k=>ink(Math.floor(c.x+(r+k)*Math.cos(a)),Math.floor(c.y+(r+k)*Math.sin(a)))))hits++;
    }
    return hits;
  }
  function keep(table:Point[],seats:Point[][]){
    const supported=(q:Point[])=>q.every(onSlab)&&onSlab({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2});
    if(tables.length>=12||!supported(table)||!seats.every(supported))return;
    tables.push(table);
    chairs.push(...seats);
  }
  for(const p of tops){
    const d=(p.w+p.h)/2;
    const at=(u:number,v:number)=>point(p.x+d*u,p.y+d*v);
    // A room label can fill the middle of a round table. Rely on its
    // perimeter and the four diagonal chair contours outside the circle.
    if(p.fill>.35&&p.fill<.78){
      const seats=compact.filter(q=>q.fill>.4&&q.fill<.65&&Math.abs(q.side/d-.31)<.05&&
        Math.abs(Math.abs(q.x-p.x)/d-.43)<.055&&Math.abs(Math.abs(q.y-p.y)/d-.43)<.055);
      if(seats.length!==4||new Set(seats.map(q=>(q.x<p.x?1:0)+(q.y<p.y?2:0))).size!==4||
        ring(p,d/2+.5)<43)continue;
      const group=seats.map(q=>{
        const gap=Math.hypot(p.x-q.x,p.y-q.y),u=(p.x-q.x)/gap,v=(p.y-q.y)/gap;
        const pt=(s:number,t:number)=>point(q.x+s*u-t*v,q.y+s*v+t*u);
        const back=-q.side/2,front=gap-d/2,r=q.side/2;
        return [pt(back,-r),pt(front,-r),pt(front,r),pt(back,r)];
      });
      keep([at(-.5,-.5),at(.5,-.5),at(.5,.5),at(-.5,.5)],group);
      continue;
    }
    if(p.fill<.78||p.fill>.96)continue;
    for(const vertical of [true,false]){
      const along=(q:Shape)=>vertical?q.y-p.y:q.x-p.x;
      const across=(q:Shape)=>vertical?q.x-p.x:q.y-p.y;
      const length=(q:Shape)=>vertical?q.h:q.w;
      const width=(q:Shape)=>vertical?q.w:q.h;
      // Three abutting square tops, each with a place setting at the
      // center. Draw their continuous outer boundary as one long top.
      const row=tops.filter(q=>q.fill>=.78&&q.fill<=.96&&Math.abs(q.w-p.w)<=2&&Math.abs(q.h-p.h)<=2&&
        Math.abs(across(q))<1.6&&Math.abs(along(q))<2.2*d).sort((a,b)=>along(a)-along(b));
      if(row.length!==3||row[1]!==p||row.some((q,i)=>Math.abs(along(q)-(i-1)*(length(p)+1))>2))continue;
      const group:Point[][]=[];
      for(const q of row){
        if(ring(q,.35*d)<26)break;
        for(const sign of [-1,1]){
          const pair=compact.filter(c=>c.fill>.73&&Math.abs(along(c)-along(q))<.10*d&&
            Math.abs(across(c)*sign/d-.88)<.08&&Math.abs(width(c)/d-.61)<.075&&Math.abs(length(c)/d-.54)<.075);
          if(pair.length!==1)break;
          const c=pair[0],back=across(c)+sign*width(c)/2,front=sign*width(p)/2;
          const start=along(c)-length(c)/2,end=start+length(c);
          const pt=(s:number,t:number)=>vertical?point(p.x+s,p.y+t):point(p.x+t,p.y+s);
          group.push([pt(back,start),pt(front,start),pt(front,end),pt(back,end)]);
        }
      }
      if(group.length!==6)continue;
      const pt=(s:number,t:number)=>vertical?point(p.x+t,p.y+s):point(p.x+s,p.y+t);
      const start=along(row[0])-length(row[0])/2,end=along(row[2])+length(row[2])/2,r=width(p)/2;
      keep([pt(start,-r),pt(end,-r),pt(end,r),pt(start,r)],group);
      break;
    }
  }
  // On smaller round sets the printed back rails can divide a cushion
  // into two small patches. At least five seats must still have
  // independent closed interiors. Verify all six outlines in the image.
  for(const p of tops){
    const r=(p.w+p.h)/4+.6;
    if(r>26||p.fill<.47||p.fill>.81)continue;
    let around=shapes.filter(q=>q.side>.24*r&&q.side<.49*r&&q.fill>.32&&
      Math.abs(Math.hypot(q.x-p.x,q.y-p.y)/r-1.23)<.12);
    if(around.length===7){
      const size=around.map(q=>q.area).sort((a,b)=>a-b)[3];
      const pieces=around.filter(q=>q.area<size*.55);
      if(pieces.length!==2||Math.hypot(pieces[0].x-pieces[1].x,pieces[0].y-pieces[1].y)>.45*r)continue;
      around=around.filter(q=>!pieces.includes(q));
    }
    if(around.length<5||around.length>6)continue;
    const angles=around.map(q=>Math.atan2(q.y-p.y,q.x-p.x)*6);
    const start=Math.atan2(angles.reduce((s,t)=>s+Math.sin(t),0),angles.reduce((s,t)=>s+Math.cos(t),0))/6;
    const used=new Set<Shape>();
    const seats:Point[][]=[];
    if(ring(p,r)<39)continue;
    for(let i=0;i<6;i++){
      const a=start+i*Math.PI/3,u=Math.cos(a),v=Math.sin(a);
      const x=(s:number,t:number)=>p.x+r*(s*u-t*v),y=(s:number,t:number)=>p.y+r*(s*v+t*u);
      const seat=around.find(q=>Math.hypot(q.x-x(1.23,0),q.y-y(1.23,0))<.13*r);
      if(seat)used.add(seat);
      const mark=(s:number,t:number)=>ink(Math.floor(x(s,t)),Math.floor(y(s,t)));
      let back=0,left=0,right=0,clear=0;
      for(let j=0;j<12;j++){
        const f=(j+.5)/12;
        if([1.44,1.49,1.54,1.59].some(k=>mark(k,.5*(f-.5))))back++;
        if([.245,.30,.355].some(k=>mark(1.06+.4*f,k)))left++;
        if([.245,.30,.355].some(k=>mark(1.06+.4*f,-k)))right++;
        if(!mark(1.17+.083*(j%4),.15*(Math.floor(j/4)-1)))clear++;
      }
      if(Math.min(back,left,right)<10||clear<2)break;
      if(!seat){
        // A line crossing a seat may split its clear area into very
        // small pieces. Reject both a solid mark and an empty outline.
        let white=0;
        for(let l=0;l<9;l++)for(let k=-5;k<=5;k++){
          if(!mark(1.055+l*.046,k*.045))white++;
        }
        if(white<22||white>82)break;
      }
      const at=(s:number,t:number)=>point(x(s,t),y(s,t));
      seats.push([at(1.5,-.295),at(1,-.295),at(1,.295),at(1.5,.295)]);
    }
    if(seats.length<6||used.size!==around.length)continue;
    keep([point(p.x-r,p.y-r),point(p.x+r,p.y-r),point(p.x+r,p.y+r),point(p.x-r,p.y+r)],seats);
  }
  return {tables,chairs};
}
