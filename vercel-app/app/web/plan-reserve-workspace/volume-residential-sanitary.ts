import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

type Hole=Point & {w:number;h:number;area:number};
type Item=NonNullable<VolumeLevel['fittings']>[number];
type Sample=(u:number,v:number)=>number;
const average=(a:number[])=>a.reduce((n,x)=>n+x,0)/a.length;
const run=(start:number,n:number,f:(t:number)=>number)=>Array.from({length:n},(_,i)=>f(i+start));

// The small-scale symbol has a blank lid only a few pixels wide. Flood
// paper, not ink. A section line can bisect the lid into two aligned parts.
function cavities(grey:Uint8Array,w:number,h:number){
  const marks=new Uint8Array(grey.length),queue=new Int32Array(grey.length);
  const holes:Hole[]=[],parts:Hole[]=[];
  for(let i=0;i<grey.length;i++)if(grey[i]<190)marks[i]=1;
  for(let i=0;i<marks.length;i++){
    if(marks[i])continue;
    let n=1,l=w,r=0,t=h,b=0;
    marks[i]=1;queue[0]=i;
    for(let j=0;j<n;j++){
      const index=queue[j],u=index%w,v=Math.floor(index/w);
      l=Math.min(l,u);r=Math.max(r,u);t=Math.min(t,v);b=Math.max(b,v);
      if(u>0&&!marks[index-1]){marks[index-1]=1;queue[n++]=index-1;}
      if(u+1<w&&!marks[index+1]){marks[index+1]=1;queue[n++]=index+1;}
      if(v>0&&!marks[index-w]){marks[index-w]=1;queue[n++]=index-w;}
      if(v+1<h&&!marks[index+w]){marks[index+w]=1;queue[n++]=index+w;}
    }
    const a=r-l+1,d=b-t+1;
    if(!l||!t||r===w-1||b===h-1||n<13||n>65||n<.68*a*d||Math.max(a,d)>10)continue;
    const q={x:(l+r)/2,y:(t+b)/2,w:a,h:d,area:n};
    if(Math.min(a,d)>=5&&Math.max(a,d)>=7&&n>=32)holes.push(q);
    if(Math.min(a,d)>=3&&Math.min(a,d)<=4&&Math.max(a,d)>=5&&Math.max(a,d)<=7)parts.push(q);
    if(holes.length+parts.length>700)return [];
  }
  for(const a of parts)for(const b of parts){
    const dx=b.x-a.x,dy=b.y-a.y;
    if(a.w<5&&b.w<5&&Math.abs(dy)<1&&dx>3&&dx<6||
      a.h<5&&b.h<5&&Math.abs(dx)<1&&dy>3&&dy<6)
      holes.push({x:(a.x+b.x)/2,y:(a.y+b.y)/2,w:Math.abs(dx)+(a.w+b.w)/2,h:Math.abs(dy)+(a.h+b.h)/2,area:a.area+b.area});
  }
  return holes.length<=512?holes:[];
}

// Local x points from the hinge to the rounded nose. Check the mounting
// wall, rear seam, closed sides and nose separately, with paper beyond.
function lid(at:Sample){
  const back=Math.min(...run(-11,5,u=>average(run(-8,17,v=>at(u,v)))));
  if(back>130)return false;
  const seam=average(run(-4,9,v=>Math.min(...run(-6,3,u=>at(u,v)))));
  const side=average([-1,1].flatMap(sign=>run(-4,6,u=>Math.min(...run(3,3,v=>at(u,v*sign))))));
  const tip=average(run(-2,5,v=>Math.min(...run(4,3,u=>at(u,v)))));
  const clear=average([-1,1].flatMap(sign=>run(-4,9,u=>at(u,7*sign))));
  return seam<130&&side<150&&tip<145&&clear>178&&average(run(-2,5,v=>at(8,v)))>170;
}

function fixtures(at:Sample,point:(u:number,v:number)=>Point):Item[]{
  const out:Item[]=[];
  // Ink crossing most of a span indicates a boundary, unlike a leader
  // touching one corner. Return the first supported face along the ray.
  function edge(sample:Sample,a:number,b:number,l:number,r:number,limit=140){
    const step=l<r?1:-1;
    for(let d=l;d!==r+step;d+=step){
      const line=run(a,b-a+1,t=>sample(t,d));
      if(average(line)<limit&&line.filter(v=>v<limit+35).length>.61*line.length)return d;
    }
  }
  for(const sign of [-1,1]){
    const p=(u:number,v:number)=>at(u,sign*v);
    const q=(v:number,u:number)=>p(u,v);
    const pt=(u:number,v:number)=>point(u,sign*v);
    const ring=(l:number,t:number,r:number,b:number,side=false)=>side?
      [pt(l,t),pt(l,b),pt(r,b),pt(r,t)]:[pt(l,t),pt(r,t),pt(r,b),pt(l,b)];
    const shower=(l:number,t:number,r:number,b:number,x:number,horizontal=false)=>{
      const floor=ring(l,t,r,b,horizontal);
      // The return may extend in either direction from the plumbing wall.
      // Keep the entire riser footprint inside the shower on a mirrored pair.
      const inset=(a:number,b:number)=>a+Math.sign(b-a)*Math.min(11,Math.abs(b-a));
      const clamp=(a:number,b:number)=>Math.max(Math.min(a,b)+5,Math.min(x,Math.max(a,b)-5));
      if(Math.min(Math.abs(t-b),Math.abs(l-r))<10)return;
      const centre=horizontal?clamp(t,b):clamp(l,r);
      const mount=horizontal?ring(l,centre-5,inset(l,r),centre+5,true):ring(centre-5,t,centre+5,inset(t,b));
      out.push({kind:'shower',room:'',ring:mount,showerFloor:floor});
    };
    // Small isolated drain mark surrounded by clear paper, never a long
    // dimension or a door arc. The mark must be inside an enclosed bay.
    const drain=(u:number,v:number)=>{
      let best=0;
      for(let x=u-4;x<=u+4;x++)for(let y=v-3;y<=v+3;y++){
        const inner=average(run(-1,3,i=>average(run(-1,3,j=>p(x+i,y+j)))));
        if(inner>224)continue;
        const outer=run(0,12,i=>p(x+Math.round(4*Math.cos(i*Math.PI/6)),y+Math.round(4*Math.sin(i*Math.PI/6))));
        if(outer.filter(g=>g>225).length>=9)best=Math.max(best,average(outer)-inner);
      }
      return Math.round(best);
    };
    const front=edge(p,-4,19,8,17),partition=edge(p,-4,19,41,61);
    const back=edge(p,-1,15,19,31),left=edge(q,4,16,-6,-15),right=edge(q,4,16,16,31);
    // Vanity drawn against the end wall of the WC.
    if(!front&&back&&left&&right&&right-left>=22&&right-left<=38){
      const face=edge(p,left+3,right-3,back-9,back-13,221);
      const sky=average(run(left+3,right-left-5,x=>p(x,back-12)));
      const hatched=average(run(left+3,right-left-5,x=>average(run(back-8,7,y=>p(x,y)))));
      if(face&&hatched>200&&hatched<239&&(sky>222||hatched>212&&sky>180&&back>=24))
        out.push({kind:'vanitySingle',room:'',ring:ring(left+1,back-1,right-1,face)});
    }
    if(!front||!partition)continue;
    const rear=partition-front>40?edge(q,front+4,partition-4,-10,-16):edge(q,front+4,partition-4,-6,-16,125);
    const far=edge(q,front+4,partition-4,17,40);
    // Aligned wet rooms with a vanity between the pan and the shower.
    if(rear&&far&&partition-front>=28){
      const wall=edge(q,partition+6,partition+15,21,39)??edge(q,partition+6,partition+15,15,20);
      const end=edge(p,0,20,partition+17,partition+28,211);
      const mark=drain(rear+10,partition+12);
      const face=edge(q,front+4,partition-4,rear+7,rear+15,230);
      const tone=average(run(rear+2,9,x=>average(run(front+4,partition-front-7,y=>p(x,y)))));
      const air=average(run(rear+15,6,x=>average(run(front+4,partition-front-7,y=>p(x,y)))));
      if(wall&&end&&face!==undefined&&tone>119&&tone<235&&air>205){
        const wide=partition-front>42;
        let tub=false;
        if(wide){
          const outer=edge(p,0,21,end+18,end+25);
          const inner=average(run(3,14,u=>p(u,end+11)));
          const rim=average(run(3,14,u=>Math.min(...run(end+3,5,v=>p(u,v)))));
          const farRim=average(run(3,14,u=>Math.min(...run(end+14,4,v=>p(u,v)))));
          if(outer&&inner>215&&rim<215&&farRim<215){
            tub=true;
            out.push({kind:'bathTub',room:'',ring:ring(rear+3,outer-1,rear+43,end+1)});
          }
        }
        if(mark>=42&&air>235||tub){
          out.push({kind:tub?'vanityDouble':'vanitySingle',room:'',ring:ring(rear+.5,front+2,rear+12,partition-1,true)});
          shower(rear+1,partition+3,Math.max(wall,far)-1,end-1,rear+10);
        }
      }
    }
    // Side-by-side cubicles. A second partition at the rear of the
    // toilet separates the two compartments; a single line is not enough.
    const inner=edge(q,-6,5,-12,-23),outer=edge(q,-6,5,-34,-48);
    if(inner&&outer&&inner-outer>=19&&inner-outer<=34){
      const a=edge(p,outer+4,inner-4,-8,-18),b=edge(p,outer+4,inner-4,8,19);
      const mark=drain(inner-10,0);
      const l=edge(q,front+4,partition-4,-28,-48),r=edge(q,front+4,partition-4,15,30);
      const face=edge(p,-12,9,partition-9,partition-14,220);
      if(a&&b&&mark>=40){
        shower(inner-1,a+1,outer+1,b-1,0,true);
        if(l&&r&&face&&r-l>39&&r-l<66)
          out.push({kind:'vanitySingle',room:'',ring:ring(l+1,partition-1,r-1,face)});
      }
    }
    if(front<=15&&partition-front>29&&partition-front<43){
      const l=edge(q,front+6,partition-3,-4,-12),r=edge(q,front+6,partition-3,12,23);
      if(l&&r&&r-l<26){
        const mark=drain((l+r)>>1,partition-10);
        if(mark>=42)shower(l+1,front+2,r-1,partition-1,partition-10,true);
      }
    }
  }
  return out;
}
function inside(q:Point,r:Point[]){
  let hit=false;
  for(let i=0,j=r.length-1;i<r.length;j=i++){
    const a=r[i],b=r[j];
    if((a.y>q.y)!==(b.y>q.y)&&q.x<(b.x-a.x)*(q.y-a.y)/(b.y-a.y)+a.x)hit=!hit;
  }
  return hit;
}

export function residentialSanitary(sheet:SheetPixels,level:VolumeLevel):VolumeLevel {
  const {pixels,width:w,height:h}=sheet;
  const {structuralWalls:lines,footprints:rings}=level;
  if(level.purpose||level.cover||!level.beds?.length||level.toilets?.length||level.fittings?.some(f=>f.kind==='wcBowl')||!lines?.length||lines.length>500||
    !rings?.length||rings.length>96||rings.reduce((n,r)=>n+r.length,0)>4096||
    !Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<200||Math.max(w,h)>2400||
    w*h>4e6||pixels.length!==w*h)return level;
  const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  const occupied=[...level.beds,...level.baths??[],...level.basins??[],...level.insetCounters??[],
    ...level.toilets??[],...level.bidets??[],...level.stairs??[],...level.kitchens?.map(q=>q.top)??[],
    ...level.fittings?.flatMap(f=>f.showerFloor?[f.ring,f.showerFloor]:[f.ring])??[]];
  if(occupied.length>500||occupied.some(r=>r.length<3||r.length>10||!r.every(valid))||
    rings.some(r=>r.length<3||!r.every(valid))||lines.some(l=>!valid(l.a)||!valid(l.b)))return level;
  const onSlab=(p:Point)=>rings.reduce((hit,r)=>hit!==inside(p,r),false);
  const grey=new Uint8Array(w*h);
  for(let i=0;i<grey.length;i++){
    const p=pixels[i];
    grey[i]=((p&255)+(p>>>8&255)+(p>>>16&255))/3;
  }
  const additions:Item[]=[];
  const centre=(r:Point[])=>({x:(r[0].x+r[2].x)/2,y:(r[0].y+r[2].y)/2});
  const put=(item:Item)=>{
    const ring=item.showerFloor??item.ring;
    if(!ring.every(onSlab)||!onSlab(centre(ring))||occupied.some(r=>inside(centre(ring),r)||inside(centre(r),ring)))return;
    occupied.push(ring);additions.push(item);
  };
  for(const {x,y} of cavities(grey,w,h)){
    if(!onSlab({x:100*x/w,y:100*y/h}))continue;
    let best=Infinity,theta=0;
    for(const {a,b} of lines){
      const ax=a.x*w/100,ay=a.y*h/100,dx=(b.x-a.x)*w/100,dy=(b.y-a.y)*h/100;
      if(dx*dx+dy*dy<23*23)continue;
      const t=Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy)));
      const dist=Math.hypot(ax+t*dx-x,ay+t*dy-y);
      if(dist<best){theta=Math.atan2(dy,dx);best=dist;}
    }
    if(best>20)continue;
    for(let d=0;d<4;d++){
      const angle=theta+d*Math.PI/2,c=Math.cos(angle),s=Math.sin(angle);
      const at=(u:number,v:number)=>{
        const i=Math.round(x+u*c-v*s),j=Math.round(y+u*s+v*c);
        return i<0||j<0||i>=w||j>=h?255:grey[i+j*w];
      };
      if(!lid(at))continue;
      const point=(u:number,v:number)=>({x:100*(x+.5+u*c-v*s)/w,y:100*(y+.5+u*s+v*c)/h});
      const items=fixtures(at,point);
      if(!items.length)continue;
      put({kind:'wcBowl',room:'',ring:[point(-8,-4.4),point(-8,4.4),point(5,4.4),point(5,-4.4)]});
      for(const item of items)put(item);
      if(additions.length>96)return level;
      break;
    }
  }
  // Require independent repeats. A single tiny candidate on another
  // scale (a chair or an isolated section mark) cannot certify a floor.
  if(additions.filter(f=>f.kind==='wcBowl').length<2||additions.filter(f=>f.kind==='shower').length<2)return level;
  return additions.length+(level.fittings?.length??0)<=320?
    {...level,fittings:[...level.fittings??[],...additions]}:level;
}
