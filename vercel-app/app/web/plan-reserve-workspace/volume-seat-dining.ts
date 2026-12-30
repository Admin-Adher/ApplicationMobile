import type { Point } from '../../../../lib/copilot/plan-intelligence';

type Bounds={left:number;top:number;right:number;bottom:number};
type Region=Bounds & {area:number;parent?:Region};
type Ink=(x:number,y:number)=>boolean;

// Join overlapping white runs on successive scanlines. Large empty areas
// cost one run per row instead of requiring a second full raster and queue.
function contours({left,top,right,bottom}:Bounds,ink:Ink){
  type Run={from:number;to:number;region:Region};
  const regions:Region[]=[];
  let previous:Run[]=[],budget=160000;
  for(let y=top;y<bottom;y++){
    const row:Run[]=[];
    let i=0;
    for(let x=left;x<right;){
      if(ink(x,y)){x++;continue;}
      if(--budget<0)return [];
      const from=x++;
      while(x<right&&!ink(x,y))x++;
      while(i<previous.length&&previous[i].to<=from)i++;
      let region:Region|undefined;
      for(let j=i;j<previous.length&&previous[j].from<x;j++){
        let other=previous[j].region;
        while(other.parent)other=other.parent;
        if(!region){region=other;continue;}
        if(region===other)continue;
        if(other.area>region.area)[region,other]=[other,region];
        other.parent=region;
        region.area+=other.area;
        region.left=Math.min(region.left,other.left);
        region.right=Math.max(region.right,other.right);
        region.top=Math.min(region.top,other.top);
      }
      if(!region){
        region={left:from,right:x,top:y,bottom:y+1,area:0};
        regions.push(region);
      }
      region.area+=x-from;
      region.left=Math.min(region.left,from);
      region.right=Math.max(region.right,x);
      region.bottom=y+1;
      row.push({from,to:x,region});
    }
    previous=row;
  }
  const shapes=[];
  for(const c of regions){
    if(c.parent||c.left===left||c.right===right||c.top===top||c.bottom===bottom)continue;
    const w=c.right-c.left,h=c.bottom-c.top,area=c.area;
    if(area<18||Math.min(w,h)<3||Math.max(w,h)>83||Math.max(w,h)>4*Math.min(w,h))continue;
    shapes.push({x:c.left+w/2,y:c.top+h/2,w,h,area,side:Math.sqrt(area),fill:area/(w*h)});
    if(shapes.length>3000)return [];
  }
  return shapes.sort((a,b)=>a.x-b.x);
}

type Shape=ReturnType<typeof contours>[number];
const compact=({w,h}:Shape)=>Math.max(w,h)<=1.5*Math.min(w,h);

// A dashed axis may bisect one or two chairs. Require two independently
// closed fragments with matching edges and a thin visible stroke between
// them. The reunited contour must still pass every radial and scale check.
function divided(a:Shape,b:Shape,ink:Ink):Shape|undefined{
  const area=a.area+b.area;
  if(Math.min(a.area,b.area)<.18*area)return;
  for(const horizontal of [true,false]){
    const across=(c:Shape)=>horizontal?c.x:c.y,along=(c:Shape)=>horizontal?c.y:c.x;
    const span=(c:Shape)=>horizontal?c.w:c.h,depth=(c:Shape)=>horizontal?c.h:c.w;
    const [first,last]=along(a)<along(b)?[a,b]:[b,a];
    const end=along(first)+depth(first)/2,start=along(last)-depth(last)/2;
    const width=Math.max(span(a),span(b));
    if(start-end< -1||start-end>2||Math.min(span(a),span(b))<.6*width||
      Math.abs(across(a)-across(b))>.18*width)continue;
    const l=Math.min(across(a)-span(a)/2,across(b)-span(b)/2);
    const r=Math.max(across(a)+span(a)/2,across(b)+span(b)/2);
    let supported=false;
    for(let k=Math.min(end,start)-1;k<=Math.max(end,start);k++){
      let hits=0;
      for(let j=l;j<r;j++)if(horizontal?ink(j,k):ink(k,j))hits++;
      if(hits>=.65*width)supported=true;
    }
    if(!supported)continue;
    const height=depth(a)+depth(b)+start-end;
    const mid=(l+r)/2,center=end-depth(first)+height/2;
    return {x:horizontal?mid:center,y:horizontal?center:mid,w:horizontal?r-l:height,
      h:horizontal?height:r-l,area,side:Math.sqrt(area),fill:area/((r-l)*height)};
  }
}

// A round table can be identified without a room label or nearby glazing
// when the drawing itself supplies a complete ring of matching seats.
export function diningSets(bounds:Bounds,ink:Ink,
  point:(x:number,y:number)=>Point,onSlab:(p:Point)=>boolean){
  const tables:Point[][]=[],chairs:Point[][]=[];
  const shapes=contours(bounds,ink);
  const measured:{x:number;y:number;r:number;side:number}[]=[];
  const used=new Set<Shape>();
  let start=0;
  for(const disc of shapes){
    const {x,y,w,h,fill}=disc,r=(w+h)/4+.6;
    if(r<10||r>40||Math.max(w,h)>1.12*Math.min(w,h)||fill<.4||fill>.85||used.has(disc))continue;
    // Keep comparisons local, allowing for an extra strip behind each cushion.
    while(shapes[start].x<x-80)start++;
    const nearby:Shape[]=[];
    for(let i=start;i<shapes.length&&shapes[i].x<=x+2*r;i++){
      if(shapes[i].x>=x-2*r&&Math.abs(shapes[i].y-y)<=2*r)nearby.push(shapes[i]);
      if(nearby.length>64)break;
    }
    if(nearby.length>64)continue;
    const ring:{c:Shape;gap:number;theta:number;u:number;v:number}[]=[];
    function addSeat(c:Shape){
      if(!compact(c)||c.fill<.43||c.side<.36*r||c.side>.78*r)return;
      const dx=c.x-x,dy=c.y-y,gap=Math.hypot(dx,dy);
      if(gap<1.08*r||gap>1.46*r||Math.abs((gap-r)/c.side-.5)>.29)return;
      ring.push({c,gap,theta:Math.atan2(dy,dx),u:dx/gap,v:dy/gap});
    }
    for(const c of nearby)addSeat(c);
    if(fill>=.68&&[4,5,7].includes(ring.length)&&ring.filter(({c})=>c.fill<.69).length>=3){
      const size=Math.max(...ring.map(s=>s.c.area));
      const fragments=nearby.filter(c=>c.area>=.14*size&&c.area<.75*size&&!ring.some(s=>s.c===c));
      if(fragments.length<=12)for(let i=0;i<fragments.length;i++)for(let j=0;j<i;j++){
        const merged=divided(fragments[i],fragments[j],ink);
        if(merged&&merged.area>.72*size&&merged.area<=1.18*size)addSeat(merged);
      }
    }
    const count=ring.length;
    if(![4,6,8].includes(count)||ring.some(({c})=>used.has(c)))continue;
    ring.sort((a,b)=>a.theta-b.theta);
    const step=2*Math.PI/count;
    if(ring.some(({theta},i)=>Math.abs(theta-ring[0].theta-i*step)>.14))continue;
    const sides=ring.map(s=>s.c.side),gaps=ring.map(s=>s.gap);
    if(Math.max(...sides)>1.26*Math.min(...sides)||Math.max(...gaps)>1.16*Math.min(...gaps))continue;
    // Four cardinal marks can also be grid bubbles. Demand a separate
    // backrest behind every seat. For larger sets, rotated cushions must
    // be distinguishable from small circles around a wheel.
    if(count===4){
      if(!ring.every(({c,u,v})=>nearby.some(b=>b.area>.11*c.area&&b.area<.42*c.area&&
        Math.hypot(b.x-c.x-.7*u*c.side,b.y-c.y-.7*v*c.side)<.2*c.side)))continue;
    }else if(fill<.68||ring.filter(({c})=>c.fill<.69).length<3)continue;
    let hits=0;
    for(let i=0;i<48;i++){
      const angle=Math.PI*i/24;
      if([-1,0,1].some(k=>ink(Math.floor(x+(r+k)*Math.cos(angle)),
        Math.floor(y+(r+k)*Math.sin(angle)))))hits++;
    }
    if(hits<39)continue;
    const table=[point(x-r,y-r),point(x+r,y-r),point(x+r,y+r),point(x-r,y+r)];
    const group=ring.map(({c,u,v})=>{
      const half=c.side/2;
      const corner=(a:number,b:number)=>point(c.x-a*u+b*v,c.y-a*v-b*u);
      return [corner(-half,-half),corner(half,-half),corner(half,half),corner(-half,half)];
    });
    if(!onSlab(point(x,y))||!table.every(onSlab)||!group.every((q,i)=>
      q.every(onSlab)&&onSlab(point(ring[i].c.x,ring[i].c.y))))continue;
    if(chairs.length+count>120)break;
    const side=count===8&&ring.every(s=>shapes.includes(s.c))?sides.sort((a,b)=>a-b)[4]:0;
    measured.push({x,y,r,side});
    tables.push(table);
    chairs.push(...group);
    used.add(disc);
    for(const {c} of ring)used.add(c);
  }

  // Drawing annotations sometimes split a circular top and several seats.
  // Learn the scale from independent, complete sets on this sheet. Require
  // a new centre and fresh ink evidence for the entire group at that scale.
  const refs=measured.filter(m=>m.side>0);
  if(refs.length<2)return {tables,chairs};
  const radius=refs.map(m=>m.r),widths=refs.map(m=>m.side);
  if(Math.max(...radius)>1.08*Math.min(...radius)||Math.max(...widths)>1.14*Math.min(...widths))
    return {tables,chairs};
  const median=(values:number[])=>values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
  const r=median(radius),side=median(widths),gap=r+side/2;
  const loose=shapes.filter(p=>!used.has(p)&&compact(p)&&p.fill>.46&&p.side>.8*side&&p.side<1.17*side);
  if(loose.length>600)return {tables,chairs};

  // A pair of opposite, closed seat contours determines both the centre
  // and rotation. More than one pair can vote for the same setting.
  const proposals=[];
  let budget=240;
  for(let i=0;i<loose.length;i++)for(let j=i+1;j<loose.length;j++){
    const a=loose[i],b=loose[j],dx=b.x-a.x,dy=b.y-a.y;
    if(dx>2*gap+.4*side)break;
    if(Math.abs(Math.hypot(dx,dy)-2*gap)>.4*side)continue;
    const x=(a.x+b.x)/2,y=(a.y+b.y)/2;
    if(measured.some(t=>Math.hypot(t.x-x,t.y-y)<1.5*(t.r+r)))continue;
    if(--budget<0)return {tables,chairs};
    const angle=Math.atan2(dy,dx);
    const seats=Array.from({length:8},(_,k)=>{
      const theta=angle+k*Math.PI/4,u=Math.cos(theta),v=Math.sin(theta);
      const cx=x+gap*u,cy=y+gap*v;
      const patch=loose.find(p=>Math.hypot(p.x-cx,p.y-cy)<.24*side);
      const half=(patch?.side??side)/2;
      const corner=(s:number,t:number)=>point(cx-u*s+v*t,cy-v*s-u*t);
      return {patch,u,v,center:point(cx,cy),
        quad:[corner(-half,-half),corner(half,-half),corner(half,half),corner(-half,half)]};
    });
    if(seats.filter(s=>s.patch).length<4)continue;
    let rim=0;
    for(let k=0;k<64;k++){
      const theta=k*Math.PI/32;
      if([-1,0,1].some(d=>ink(Math.floor(x+(r+d)*Math.cos(theta)),Math.floor(y+(r+d)*Math.sin(theta)))))rim++;
    }
    if(rim<52)continue;
    // Restrict recovery to a printed stroke over a mostly clear top.
    // Reject blank centres, dense hatching and filled circular symbols.
    let marks=0,total=0;
    const inset=Math.floor(r*.72);
    for(let s=-inset;s<=inset;s++)for(let t=-inset;t<=inset;t++){
      if(s*s+t*t>inset*inset)continue;
      total++;
      if(ink(Math.floor(x+s),Math.floor(y+t)))marks++;
    }
    if(marks<inset||marks>.4*total)continue;
    let score=rim;
    // A seat intersected by a label must still have a clear interior,
    // a rounded back and both side strokes. Never complete an empty place.
    for(const {u,v} of seats){
      const at=(s:number,t:number)=>ink(Math.floor(x+s*u-t*v),Math.floor(y+s*v+t*u));
      const half=side*.6;
      let arc=0,left=0,right=0,clear=0;
      for(let k=0;k<20;k++){
        const theta=Math.PI*((k+.5)/20-.5);
        if([-1,0,1].some(d=>at(gap+(half+d)*Math.cos(theta),(half+d)*Math.sin(theta))))arc++;
      }
      for(let k=0;k<8;k++){
        const s=r+(gap-r)*k/7;
        if([-1,0,1].some(d=>at(s,half+d)))left++;
        if([-1,0,1].some(d=>at(s,-half+d)))right++;
      }
      for(let s=-2;s<=2;s++)for(let t=-2;t<=2;t++)
        if(!at(gap+half*s/4,half*t/4))clear++;
      if(arc<16||left<5||right<5||clear<12||arc+left+right<30){score=0;break;}
      score+=arc+left+right;
    }
    if(!score)continue;
    const box=[point(x-r,y-r),point(x+r,y-r),point(x+r,y+r),point(x-r,y+r)];
    if(!onSlab(point(x,y))||!box.every(onSlab)||!seats.every(s=>s.quad.every(onSlab)&&onSlab(s.center)))continue;
    proposals.push({score,x,y,box,seats});
  }
  for(const item of proposals.sort((a,b)=>b.score-a.score)){
    if(chairs.length+8>120||measured.some(t=>Math.hypot(item.x-t.x,item.y-t.y)<1.5*(t.r+r)))continue;
    measured.push({x:item.x,y:item.y,r,side});
    tables.push(item.box);
    chairs.push(...item.seats.map(s=>s.quad));
  }
  return {tables,chairs};
}
