import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

const same=(p:Point,q:Point)=>Math.abs(p.x-q.x)+Math.abs(p.y-q.y)<1e-7;

// Two parallel direction votes can cut across one bent, filled partition.
// Only replace them between a perpendicular wall and a known door jamb.
// The kink and both legs must be visible in the original neutral fill.
export function bentReturn(sheet:SheetPixels,level:VolumeLevel,gaps:WallTrace[]){
  const walls=level.structuralWalls??[],doors=level.doors??[];
  if(!doors.length||!gaps.length||gaps.length>12||walls.length<5)return;
  const {width:w,height:h,pixels}=sheet;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  for(const gap of gaps)for(const sign of [1,-1]){
    const a=px(sign>0?gap.a:gap.b),b=px(sign>0?gap.b:gap.a);
    const length=Math.hypot(b.x-a.x,b.y-a.y);
    if(length<40||length>Math.max(w,h)*.1||Math.min(Math.abs(a.x-b.x),Math.abs(a.y-b.y))>1e-5)continue;
    const u=(b.x-a.x)/length,v=(b.y-a.y)/length;
    const along=(p:Point)=>(px(p).x-a.x)*u+(px(p).y-a.y)*v;
    const across=(p:Point)=>((px(p).y-a.y)*u-(px(p).x-a.x)*v)*sign;
    const at=(s:number,t:number)=>({x:(a.x+s*u-t*v*sign)*100/w,y:(a.y+s*v+t*u*sign)*100/h});
    const lines=walls.map(wall=>{
      const [p,q]=along(wall.a)<along(wall.b)?[wall.a,wall.b]:[wall.b,wall.a];
      const start=along(p),end=along(q),x=across(p),y=across(q);
      return {wall,p,q,start,end,x,y,slope:(y-x)/(end-start||1)};
    });
    const first=lines.filter(l=>Math.abs(l.start)<4&&l.x>0&&l.x<6&&l.end>length*1.4&&
      l.end<length*3.5&&l.slope>.06&&l.slope<.24);
    if(first.length!==1)continue;
    const head=first[0];
    const cross=walls.filter(l=>[l.a,l.b].some(p=>same(p,head.p))&&
      Math.abs(along(l.a)-along(l.b))<1e-5&&Math.max(across(l.a),across(l.b))>=length*.6);
    const rest=lines.filter(l=>l.start>length&&head.end-l.start>length*.35&&
      l.end>head.end+12&&Math.abs(head.slope-l.slope)<.01&&
      Math.abs(l.x-head.x-(l.start-head.start)*head.slope)<4);
    if(cross.length!==1||rest.length!==1)continue;
    const tail=rest[0];
    // The spurious vote overshoots a jamb into an independently traced
    // opening. Never move either end of the door or shorten its jamb.
    const posts=lines.filter(l=>Math.abs(l.y-l.x)<.5&&l.start>head.end&&
      l.end-l.start>=10&&l.end<tail.end-4&&l.start<=length*4&&l.x>10&&l.x<48&&
      Math.abs(tail.x+(l.start-tail.start)*tail.slope-l.x)<4&&doors.some(d=>{
        const far=same(d.a,l.q)?d.b:same(d.b,l.q)?d.a:undefined;
        return far&&Math.abs(across(far)-l.y)<.5&&along(far)>tail.end&&
          lines.some(k=>same(k.p,far)&&Math.abs(k.y-k.x)<.5);
      }));
    if(posts.length!==1)continue;
    const post=posts[0];
    const tone=(s:number,t:number)=>{
      const x=Math.floor(a.x+s*u-t*v*sign),y=Math.floor(a.y+s*v+t*u*sign);
      if(x<0||y<0||x>=w||y>=h)return 255;
      const c=pixels[y*w+x],r=c&255,g=c>>>8&255,b=c>>>16&255;
      return Math.max(r,g,b)-Math.min(r,g,b)>36?255:(r+g+b)/3;
    };
    // Trace transverse sections. Thin strokes, open tracks and colour
    // overlays are not evidence of a filled wall. Reject competing bands.
    const marks:{s:number;t:number}[]=[];
    for(let s=Math.ceil(head.start)+4.5;s<post.start-4;s++){
      const row=Array.from({length:Math.ceil(post.x)+9},(_,i)=>tone(s,i+.5));
      const centers:number[]=[];
      for(let i=0;i<row.length-5;i++)if(row[i]<90){
        for(let j=i+5;j<=i+9&&j<row.length;j++)if(row[j]<90&&
          row.slice(i+2,j-1).every(t=>t>=92&&t<=165)&&row[i+1]<178&&row[j-1]<178)
          centers.push((i+j+1)/2);
      }
      if(centers.length&&Math.max(...centers)-Math.min(...centers)<=1)
        marks.push({s,t:(Math.max(...centers)+Math.min(...centers))/2});
    }
    const early=marks.filter(m=>m.s<length*.55).map(m=>m.t).sort((a,b)=>a-b);
    if(marks.length<(post.start-head.start-10)*.9||early.length<length*.3)continue;
    const axis=early[Math.floor(early.length/2)];
    if(axis>6||axis<head.x-1e-5||axis-head.x>3)continue;
    // Fit a single change of direction, keeping the jamb fixed. Require
    // support along both legs, including where the straight vote departs.
    let bend=0,error=Infinity;
    for(let s=Math.ceil(length*.55);s<=length;s++){
      const slope=(post.x-axis)/(post.start-s);
      const sum=marks.reduce((v,m)=>v+(m.t-axis-Math.max(0,m.s-s)*slope)**2,0);
      if(sum<error){error=sum;bend=s;}
    }
    if(error>marks.length||head.x+(bend-head.start)*head.slope-axis<2)continue;
    const offset=(s:number)=>axis+Math.max(0,s-bend)*(post.x-axis)/(post.start-bend);
    if(marks.some(m=>Math.abs(offset(m.s)-m.t)>2.5))continue;
    let solid=true;
    for(let s=head.start;s<post.start;s+=.5)if(tone(s,offset(s))>189){solid=false;break;}
    if(!solid)continue;
    const corner=at(head.start,axis),joint=at(bend,axis);
    const anchor=cross[0];
    const bar=same(anchor.a,head.p)?{a:corner,b:anchor.b}:{a:anchor.a,b:corner};
    const straight={a:corner,b:joint},angled={a:joint,b:post.p};
    const adjusted=walls.map(l=>l===head.wall?straight:l===tail.wall?angled:l===anchor?bar:l);
    return {gap,adjusted,changed:[straight,angled],corner:head.p,bar,post:post.wall};
  }
}
