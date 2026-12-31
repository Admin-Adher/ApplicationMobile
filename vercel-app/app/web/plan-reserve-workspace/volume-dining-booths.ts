import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';
import { contours } from './volume-seat-dining';

type Ink=(x:number,y:number)=>boolean;
type Bounds={left:number;top:number;right:number;bottom:number};
type Patch=ReturnType<typeof contours>[number];

// A clipped disc with two seats faces the two returns of an upholstered
// corner. Neither a hatch nor an isolated strip is evidence of seating.
export function diningBooths(bounds:Bounds,ink:Ink,
  point:(x:number,y:number)=>Point,onSlab:(p:Point)=>boolean,shapes=contours(bounds,ink)){
  const sofas:Point[][]=[],tables:Point[][]=[],chairs:Point[][]=[],boothFronts:WallTrace[]=[];
  const out={sofas,tables,chairs,boothFronts};
  if(shapes.length>3000)return out;
  const compact=shapes.filter(p=>p.fill>.46&&Math.max(p.w,p.h)<1.8*Math.min(p.w,p.h));
  const candidates=compact.filter(p=>p.side>16&&p.side<40&&p.fill>.72&&p.fill<.93&&Math.max(p.w,p.h)<1.24*Math.min(p.w,p.h));
  // A thin axis may split the otherwise round table. Require adjacent
  // enclosed halves of equal span and a continuous separator.
  const halves=shapes.filter(p=>p.fill>.65&&p.side>11&&p.side<30&&Math.max(p.w,p.h)>1.48*Math.min(p.w,p.h));
  if(halves.length<360)for(let i=0;i<halves.length;i++)for(let j=i+1;j<halves.length;j++){
    const a=halves[i],b=halves[j];
    if(Math.abs(a.x-b.x)>50)break;
    const turned=a.h>a.w;
    const across=(p:Patch)=>turned?p.y:p.x,span=(p:Patch)=>turned?p.h:p.w;
    const along=(p:Patch)=>turned?p.x:p.y,depth=(p:Patch)=>turned?p.w:p.h;
    const gap=Math.abs(along(a)-along(b))-(depth(a)+depth(b))/2;
    if(gap<0||gap>3||Math.abs(span(a)-span(b))>2||Math.abs(across(a)-across(b))>1.5)continue;
    const w=Math.max(span(a),span(b)),h=gap+depth(a)+depth(b),area=a.area+b.area,fill=area/(w*h);
    if(w<.85*h||w>1.15*h||fill<.68||fill>.93)continue;
    const lo=along(a)<along(b)?a:b;
    const base=along(lo)+depth(lo)/2,mid=(across(a)+across(b))/2;
    let hits=0;
    for(let n=0;n<20;n++){
      const v=Math.floor(mid+(n-9.5)*w/20);
      if([0,1,2].some(k=>turned?ink(Math.floor(base)+k,v):ink(v,Math.floor(base)+k)))hits++;
    }
    if(hits<16)continue;
    candidates.push({x:(a.x+b.x)/2,y:(a.y+b.y)/2,w,h,area,side:Math.sqrt(area),fill});
    if(candidates.length>180)return out;
  }
  if(candidates.length>180)return out;
  type Band={front:number;back:number;length:number};
  const groups:{x:number;y:number;s:number;a:number;b:number;left:Band;top:Band;first:Patch;second:Patch}[]=[];
  for(const c of candidates){
    const {x,y,side:s}=c;
    const adjacent=compact.filter(p=>p.side>.26*s&&p.side<.57*s&&Math.abs(p.x-x)<s&&Math.abs(p.y-y)<s);
    if(adjacent.length<2||adjacent.length>12)continue;
    for(const a of [-1,1])for(const b of [-1,1]){
      const near=(v:number,z:number)=>adjacent.find(p=>Math.hypot((p.x-x)/s-v,(p.y-y)/s-z)<.23);
      const first=near(a*.79,0),second=near(0,b*.79);
      if(!first||!second||Math.max(first.side,second.side)>1.3*Math.min(first.side,second.side))continue;
      const at=(u:number,v:number)=>ink(Math.floor(x+a*u),Math.floor(y+b*v));
      function edge(vertical:boolean){
        const read=(i:number,j:number)=>vertical?at(-i,j):at(j,-i);
        const ratio=(i:number)=>{
          let hits=0;
          for(let k=0;k<24;k++)if(read(i,(k-10)*s/24))hits++;
          return hits;
        };
        let front=0,back=0;
        for(let i=Math.ceil(s*.39);i<s*.72;i++)if(ratio(i)>=21){front=i;break;}
        if(!front)return;
        for(let i=front+Math.ceil(s*.33);i<=front+s*.64;i++)if(ratio(i)>=21){back=i;break;}
        if(!back)return;
        const thick=back-front;
        let hatch=0,rows=0,diag=0,reverse=0,hits=0;
        for(let j=Math.floor(-.4*s);j<=.52*s;j++){
          let count=0;
          for(let i=front+3;i<=back-2;i++){
            if(!read(i,j))continue;
            count++;hits++;
            if(read(i+1,j+1))diag++;
            if(read(i+1,j-1))reverse++;
          }
          if(count>=1&&count<=thick*.65)hatch++;
          rows++;
        }
        if(hatch<.85*rows||!hits||Math.max(diag,reverse)<.70*hits||Math.abs(diag-reverse)<.15*hits)return;
        // Stop at the first open end, even if a neighbour has a similar hatch.
        let length=0;
        for(let j=Math.floor(.45*s);j<5.4*s;j++){
          let count=0;
          for(let i=front+3;i<=back-2;i++)if(read(i,j))count++;
          if((!read(front,j)&&!read(front+1,j))||(!read(back,j)&&!read(back+1,j))||count===0){
            if(j-length>2)break;
            continue;
          }
          length=j;
        }
        if(length<.60*s)return;
        return {front,back,length,slash:diag>reverse};
      }
      const left=edge(true),top=edge(false);
      if(!left||!top||left.slash!==top.slash)continue;
      // The visible quarter of the circular rim must agree with the
      // clear interior and a small, independent centre mark.
      let core=0,mark=0,arc=0;
      for(let k=0;k<21;k++){
        const angle=Math.PI*k/40,u=Math.cos(angle),v=Math.sin(angle);
        if([.52,.56,.6,.64,.68,.72].some(t=>at(s*t*u,s*t*v)))arc++;
        if(!at(s*.37*u,s*.37*v))core++;
      }
      let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
      for(let j=Math.floor(-.24*s);j<.24*s;j++)for(let i=Math.floor(-.24*s);i<.24*s;i++){
        if(!at(i,j))continue;
        minX=Math.min(minX,i);maxX=Math.max(maxX,i);
        minY=Math.min(minY,j);maxY=Math.max(maxY,j);
        mark++;
      }
      // A dividing axis alone cannot stand in for the centre mark.
      if(Math.min(maxX-minX,maxY-minY)<.11*s)continue;
      if(core<17||arc<18||mark<.22*s||mark>2*s)continue;
      if(Math.abs((left.back-left.front)-(top.back-top.front))>.13*s)continue;
      if(!groups.some(g=>Math.hypot(g.x-x,g.y-y)<s))groups.push({x,y,s,a,b,left,top,first,second});
    }
  }
  const supported=(q:Point[])=>{
    const [a,b,,d]=q;
    return [0,.25,.5,.75,1].every(u=>[0,.5,1].every(v=>onSlab({
      x:a.x+u*(b.x-a.x)+v*(d.x-a.x), y:a.y+u*(b.y-a.y)+v*(d.y-a.y),
    })));
  };
  for(const g of groups){
    const {x,y,s,a,b,left,top,first,second}=g;
    // Confirm a matching setting at the same scale before interpreting
    // either hatched return as seating.
    if(!groups.some(h=>g!==h&&Math.abs(h.s-s)<s*.16&&Math.hypot(h.x-x,h.y-y)<10*s))continue;
    const pt=(u:number,v:number)=>point(x+a*u,y+b*v);
    // Opposed settings may share one unbroken strip. End both halves
    // at its midpoint, never draw two seats through one another.
    const length=(vertical:boolean)=>{
      const band=vertical?left:top;
      const opposite=groups.find(h=>{
        if(g===h||Math.abs(h.s-s)>.16*s)return false;
        const other=vertical?h.left:h.top;
        const align=vertical?h.x-h.a*other.front-x+a*band.front:h.y-h.b*other.front-y+b*band.front;
        const dist=vertical?(h.y-y)*b:(h.x-x)*a;
        return (vertical?h.b===-b&&h.a===a:h.a===-a&&h.b===b)&&Math.abs(align)<1.5&&
          dist>2*s&&Math.min(other.length,band.length)>=dist;
      });
      if(opposite)return (vertical?(opposite.y-y)*b:(opposite.x-x)*a)/2;
      return band.length>5*s?0:band.length-1;
    };
    const vert=length(true),horiz=length(false);
    if(!vert||!horiz)continue;
    const lx=-left.front,ty=-top.front,bx=-left.back,by=-top.back;
    const main=[pt(bx,by),pt(bx,vert),pt(lx,vert),pt(lx,by)];
    const side=[main[3],pt(horiz,by),pt(horiz,ty),pt(lx,ty)];
    const r=(left.front+top.front)/2;
    const table=[pt(lx,ty),pt(lx+2*r,ty),pt(lx+2*r,ty+2*r),pt(lx,ty+2*r)];
    const seat=(p:Patch)=>{
      const dx=p.x-x,dy=p.y-y,d=Math.hypot(dx,dy),u=dx/d,v=dy/d;
      const corner=(a:number,b:number)=>point(p.x+a*u-b*v,p.y+a*v+b*u);
      const half=Math.max(p.w,p.h)*.49;
      return [corner(half,-half),corner(-half,-half),corner(-half,half),corner(half,half)];
    };
    const pair=[seat(first),seat(second)];
    if(![main,side,table,...pair].every(supported))continue;
    sofas.push(main,side);tables.push(table);chairs.push(...pair);
    boothFronts.push({a:side[3],b:main[2]},{a:side[3],b:side[2]});
    if(tables.length>=20)break;
  }
  return out;
}

// A front edge can be mistaken for a partition. Drop only a fully
// covered trace, leaving all back edges and longer walls intact.
export function withoutBoothFronts(walls:WallTrace[],fronts:WallTrace[]|undefined,width:number,height:number,keep:WallTrace[]=[]){
  if(!fronts?.length||fronts.length>40||walls.length>512||keep.length>512||!(width>0&&height>0))return walls;
  const px=(p:Point)=>({x:p.x*width/100,y:p.y*height/100});
  return walls.filter(wall=>{
    const a=px(wall.a),b=px(wall.b),dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
    if(!(len>=10))return true;
    const local=(p:Point)=>{
      const q=px(p),x=q.x-a.x,y=q.y-a.y;
      return {s:(x*dx+y*dy)/len,t:(y*dx-x*dy)/len};
    };
    const covered=fronts.some(edge=>{
      const c=local(edge.a),d=local(edge.b);
      const pad=Math.min(2.7,len*.08);
      return Math.max(Math.abs(c.t),Math.abs(d.t))<=pad&&Math.min(c.s,d.s)<=pad&&
        Math.max(c.s,d.s)>=len-pad&&Math.abs(c.s-d.s)<len*2.35;
    });
    if(!covered)return true;
    // Keep a structural junction through the front, or a wall running
    // on beyond it. The perpendicular end returns may meet at a corner.
    if(walls.some(other=>{
      if(other===wall)return false;
      const c=local(other.a),d=local(other.b);
      if(Math.min(c.s,d.s)>len+2||Math.max(c.s,d.s)<-2||Math.min(c.t,d.t)>2||Math.max(c.t,d.t)<-2)return false;
      if(Math.max(Math.abs(c.t),Math.abs(d.t))<=2)return true;
      const t=Math.max(0,Math.min(1,c.t/(c.t-d.t)));
      const cross=c.s+t*(d.s-c.s);
      return cross>3&&cross<len-3;
    }))return true;
    return keep.some(edge=>{
      const c=local(edge.a),d=local(edge.b);
      return Math.min(c.s,d.s)<=len+3&&Math.max(c.s,d.s)>=-3&&Math.min(c.t,d.t)<=3&&Math.max(c.t,d.t)>=-3;
    });
  });
}
