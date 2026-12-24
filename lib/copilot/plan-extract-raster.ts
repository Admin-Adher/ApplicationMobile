import type { PlanFeature, Point } from './plan-intelligence';

export type SheetPixels = {width:number;height:number;pixels:Uint32Array};
export type Anchor = {feature:PlanFeature; w:number; h:number; u:number; v:number; leader?:{from:Point;to:Point;elbow?:Point}};

const percent = (n:number,extent:number) => Math.round(n*100000/extent)/1000;
const point = (r:SheetPixels,x:number,y:number) => ({x:percent(x,r.width),y:percent(y,r.height)});
const intensity = (p:number) => (p&255)+((p>>>8)&255)+((p>>>16)&255);
const ink = (p:number) => intensity(p) < 3*155;

// Only bridge bounded, collinear breaks between sustained strokes. For a
// wider opening require a second wall face, interrupted at the same place.
// Testing the original pixels avoids chaining synthetic links into a wall.
export function wallMask({width:w,height:h,pixels}:SheetPixels, threshold=155,
  min=Math.max(10,Math.round(Math.max(w,h)*.014)), gap=0, rooms:Anchor[]=[]) {
  const mask=new Uint8Array(w*h), limit=3*threshold;
  function runs(rows:number,cols:number,dy:number,dx:number) {
    // A verified PDF callout can pass through several walls. Ignore only
    // the stroke parallel to the leader, preserving orthogonal crossings,
    // the original raster, and the measurements of other feature types.
    const skip=new Map<number,Uint8Array>();
    function omitLeg(from:Point,to:Point) {
      const x=dx===1?'x':'y', y=dx===1?'y':'x';
      const row=to[y]*rows/100;
      if(Math.abs(row-from[y]*rows/100)>1)return;
      const low=Math.floor(Math.min(from[x],to[x])*cols/100)-2;
      const high=Math.ceil(Math.max(from[x],to[x])*cols/100)+2;
      for(let j=Math.floor(row)-1;j<=Math.floor(row)+1;j++) {
        const excluded=skip.get(j)??new Uint8Array(cols);
        excluded.fill(1,Math.max(0,low),Math.min(cols,high));
        skip.set(j,excluded);
      }
    }
    for(const {leader} of rooms) {
      if(!leader) continue;
      const {from,to,elbow}=leader;
      if(elbow)omitLeg(from,elbow);
      omitLeg(elbow??from,to);
    }
    const thickness=Math.min(12,Math.max(4,Math.round(gap*.5)));
    function paired(row:number,left:number,right:number) {
      for(let d=-thickness;d<=thickness;d++) {
        if(!d || row+d<0 || row+d>=rows) continue;
        const k=(row+d)*dy;
        if(intensity(pixels[k+((left+right)>>1)*dx])<limit) continue;
        let i=1;
        for(;i<=min;i++) {
          if(intensity(pixels[k+(left-i)*dx])>=limit ||
             intensity(pixels[k+(right+i-1)*dx])>=limit) break;
        }
        if(i>min) return true;
      }
      return false;
    }
    // A partition may end just before a transverse wall. Only finish
    // this return if the jamb has two long faces joined by a solid cap
    // and there are two explicit leader targets on opposite sides.
    const reach=Math.max(14,Math.round(Math.max(w,h)*.022));
    const targets=rooms.flatMap(({leader})=>leader?[{
      row:leader.to[dx===1?'y':'x']*rows/100,
      col:leader.to[dx===1?'x':'y']*cols/100,
    }]:[]);
    function closeReturn(row:number,tip:number,step:number,length:number) {
      if(targets.length<2 || length<reach*.8 || row<min || row>=rows-min ||
         tip<3 || tip>=cols-3) return;
      const base=row*dy+tip*dx;
      const dark=(along:number,side:number)=>ink(pixels[base+along*step*dx+side*dy]);
      if(!dark(0,3) || dark(1,0) || dark(3,0)) return;
      const face=Math.round(reach*.7);
      let capped=false;
      for(let d=1;d<=Math.min(12,rows-row-1) && dark(0,d);d++) {
        if(d<3 || dark(-face,Math.floor(d/2))) continue;
        let n=0;
        while(n<face && dark(-n,d)) n++;
        if(n===face) {capped=true;break;}
      }
      if(!capped) return;
      let both=0;
      for(const p of targets) {
        if(Math.abs(p.row-row)<=reach*4 && Math.abs(p.col-tip)<=reach) both|=p.row>row?1:2;
        if(both===3) break;
      }
      if(both!==3) return;
      const max=Math.min(reach,length,step>0?cols-tip-1:tip);
      for(let t=4;t<=max;t++) {
        if(!dark(t,0)) continue;
        let j=1;
        while(j<=min && dark(t,-j) && dark(t,j)) j++;
        if(j<=min) continue;
        for(let i=1;i<t;i++) mask[base+i*step*dx]=1;
        break;
      }
    }
    // A hard break in the next min pixels rules out every run starting
    // before it. With gap repair enabled, grey pixels are not hard breaks.
    const hard=gap?Math.max(limit,600):limit;
    const skipRun=Number.isInteger(min)&&min>1;
    for(let row=0;row<rows;row++) {
      let start=0,last=0,previous=0;
      const offset=row*dy, excluded=skip.get(row);
      for(let col=0;col<=cols;col++) {
        if(col<cols && !excluded?.[col]) {
          const value=intensity(pixels[offset+col*dx]);
          if(value<limit) continue;
          // A single antialiased pixel can interrupt a fine partition.
          if(gap && value<3*200 && col-start>=3 && col+1<cols &&
             intensity(pixels[offset+(col+1)*dx])<limit) continue;
        }
        const length=col-start;
        if(length>=min) {
          const span=start-last;
          const bridge=gap && previous && span<=2*gap &&
            ((span<=gap && span<=Math.min(previous,length)) || paired(row,last,start));
          for(let t=bridge?last:Math.max(0,start-1);t<Math.min(cols,col+1);t++) mask[offset+t*dx]=1;
          closeReturn(row,start,-1,length);
          closeReturn(row,col-1,1,length);
          last=col;
          previous=length;
        }
        start=col+1;
        while(skipRun&&start+min<=cols && intensity(pixels[offset+(start+min-1)*dx])>=hard)start+=min;
        col=start-1;
      }
    }
  }
  runs(h,w,w,1);
  runs(w,h,1,w);
  return mask;
}

// A dimension line touching a wall can leave a one-pixel-deep slit
// across an otherwise closed region. Retrace short return turns at the
// shallower endpoint to avoid counting the line twice in the perimeter.
function simplify(vertices:Point[]) {
  const size=()=>vertices.length;
  for(let i=0;i<size() && size()>=4;i++) {
    const n=size(), a=vertices[(i+n-1)%n],b=vertices[i],c=vertices[(i+1)%n],d=vertices[(i+2)%n];
    const horizontal=b.y===c.y;
    const before=horizontal?b.y-a.y:b.x-a.x, after=horizontal?d.y-c.y:d.x-c.x;
    if(before*after>=0 || Math.abs(c.x-b.x)+Math.abs(c.y-b.y)>3) continue;
    // Rotate the list so the two vertices to remove are contiguous.
    vertices.push(...vertices.splice(0,i));
    if(Math.abs(before)>Math.abs(after)) {
      if(horizontal) b.y=d.y; else b.x=d.x;
      vertices.splice(1,2);
    } else {
      if(horizontal) c.y=a.y; else c.x=a.x;
      vertices.pop();
      vertices.shift();
    }
    i=-1;
  }
  return vertices.filter((p,i)=>{
    const a=vertices[(i+size()-1)%size()], b=vertices[(i+1)%size()];
    return !((a.x===p.x && b.x===p.x) || (a.y===p.y && b.y===p.y));
  });
}

// Walk grid edges clockwise around a filled component. Missing corners,
// narrow return spikes or too many turns make the boundary unreliable.
export function contour(r:SheetPixels,mask:Uint8Array,first:number) {
  const w=r.width, dx=[1,0,-1,0], dy=[0,1,0,-1];
  const right=[0,-1,-w-1,-w], left=[-w,0,-1,-w-1];
  let at=first, dir=0;
  const vertices:Point[]=[];
  for(let step=0;step<16000;step++) {
    const next=at+dx[dir]+dy[dir]*w;
    let turn=-1;
    for(const delta of [1,0,3]) {
      const d=(dir+delta)%4;
      if(mask[next+right[d]]===2 && mask[next+left[d]]!==2) {turn=d;break;}
    }
    if(turn<0) return;
    if(turn!==dir) vertices.push({x:next%w,y:Math.floor(next/w)});
    if(vertices.length>512) return;
    if(next===first && turn===0) {
      const corners=simplify(vertices);
      if(corners.length>=4 && corners.length<=128) return corners.map(p=>point(r,p.x,p.y));
      return;
    }
    at=next;
    dir=turn;
  }
}

export function inside(p:Point,polygon:Point[]) {
  let yes=false;
  for(let i=0,j=polygon.length-1;i<polygon.length;j=i++) {
    const a=polygon[i], b=polygon[j];
    if((a.y>p.y)!==(b.y>p.y) && p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x) yes=!yes;
  }
  return yes;
}

// Polygons from different passes must not intersect. Since all edges are
// axis-aligned, interval overlap on both axes is an exact intersection test.
export function crosses(p:Point[],q:Point[]) {
  for(let i=0;i<p.length;i++) {
    const a=p[i],b=p[(i+1)%p.length];
    for(let j=p===q?i+2:0;j<q.length;j++) {
      if(p===q && i===0 && j===p.length-1) continue;
      const c=q[j],d=q[(j+1)%q.length];
      if(Math.max(a.x,b.x)>=Math.min(c.x,d.x) && Math.max(c.x,d.x)>=Math.min(a.x,b.x) &&
         Math.max(a.y,b.y)>=Math.min(c.y,d.y) && Math.max(c.y,d.y)>=Math.min(a.y,b.y)) return true;
    }
  }
  return false;
}

export function flood(mask:Uint8Array,w:number,h:number,queue:Int32Array,seed:number) {
  const neighbors=[-1,1,-w,w];
  // 0 empty, 1 wall, 2 current component, 3 already visited. A cell can
  // enter the queue only once for the whole page, including open regions.
  let first=seed, end=1, closed=true, x0=w,x1=0,y0=h,y1=0;
  mask[seed]=2;
  queue[0]=seed;
  for(let i=0;i<end;i++) {
    const k=queue[i], x=k%w, y=Math.floor(k/w);
    if(!x || !y || x===w-1 || y===h-1) {closed=false;continue;}
    first=Math.min(first,k);
    x0=Math.min(x,x0);x1=Math.max(x,x1);y0=Math.min(y,y0);y1=Math.max(y,y1);
    for(const delta of neighbors) {
      const n=k+delta;
      if(mask[n]===3 || end>=queue.length) closed=false;
      else if(mask[n]===0) {mask[n]=2;queue[end++]=n;}
    }
  }
  const a=x1-x0+1,b=y1-y0+1;
  return {first,end,closed,a,b};
}

function roomBoundaries(r:SheetPixels,rooms:Anchor[]) {
  const {width:w,height:h}=r;
  const queue=new Int32Array(Math.ceil(w*h*.18)), size=Math.max(w,h);
  // Preserve the strong original outline first. Retry only missing rooms:
  // finer grey partitions, short dark double walls, and faint long strokes.
  const gap=Math.max(14,Math.round(size*.011));
  const passes=[
    ()=>wallMask(r,155,undefined,0,rooms),
    ()=>wallMask(r,190,Math.max(10,Math.round(size*.008)),gap,rooms),
    ()=>wallMask(r,155,Math.max(10,Math.round(size*.006)),gap,rooms),
    ()=>wallMask(r,220,undefined,0,rooms),
  ];
  for(const build of passes) {
    if(rooms.every(a=>a.feature.polygon)) break;
    const mask=build();
    for(const anchor of rooms) {
      const {feature}=anchor;
      if(feature.polygon) continue;
      const seed=Math.floor(feature.y*h/100)*w+Math.floor(feature.x*w/100);
      if(mask[seed]!==0) continue;
      const {first,end,closed,a,b}=flood(mask,w,h,queue,seed);
      // Ignore tag frames, thin gaps, overlarge sheet frames and ambiguous
      // enclosures. Never use a bounding box in place of a real boundary.
      if(closed && end>=w*h*.00055 && end>=a*b*.58 &&
         Math.min(a,b)>Math.max(anchor.h*4,Math.max(a,b)*.16) &&
         a>Math.abs(anchor.w*anchor.u)*1.12 && b>Math.abs(anchor.w*anchor.v)*1.12) {
        const poly=contour(r,mask,first);
        // Reject highly fragmented outlines (e.g. a hall leaking into
        // multiple furnished offices) even if they pass the area check.
        if(poly && poly.length<=64 && inside(feature,poly) && !rooms.some(o=>o!==anchor && inside(o.feature,poly))) {
          let length=0;
          for(let i=0;i<poly.length;i++) {
            const p=poly[i], q=poly[(i+1)%poly.length];
            length+=(Math.abs(p.x-q.x)*w+Math.abs(p.y-q.y)*h)/100;
          }
          if(length<=2.6*(a+b) && !crosses(poly,poly) &&
             !rooms.some(o=>o.feature.polygon && crosses(poly,o.feature.polygon))) feature.polygon=poly;
        }
      }
      for(let i=0;i<end;i++) mask[queue[i]]=3;
    }
  }
}

// A duct label alone cannot establish geometry. Only trace the shared
// extent of two dark, parallel edges straddling a centred, aligned tag.
// Stop at gaps and turns. Never infer the rest of the run from the label.
function networkAxis(r:SheetPixels,{feature,w,h,u,v}:Anchor) {
  const cx=feature.x*r.width/100, cy=feature.y*r.height/100;
  const sample=(t:number,d:number)=>{
    const x=Math.floor(cx+t*u-d*v), y=Math.floor(cy+t*v+d*u);
    return x>=0 && x<r.width && y>=0 && y<r.height && ink(r.pixels[y*r.width+x]);
  };
  const extent=Math.max(9,Math.ceil(w*.62));
  if(extent>180) return;
  const edge=(sign:number)=>{
    for(let i=Math.max(3,Math.floor(h*.72));i<=Math.min(96,h*6);i++) {
      let count=0;
      for(let t=-extent;t<=extent;t++) if(sample(t,i*sign)) count++;
      if(count>1.86*extent) return i;
    }
  };
  const a=edge(1), b=edge(-1);
  if(!a || !b || Math.abs(a-b)>Math.max(2,.2*Math.max(a,b))) return;
  const end=(sign:number)=>{
    let last=0;
    for(let i=1;i<=Math.max(r.width,r.height) && i-last<=3;i++) {
      const t=i*sign;
      if(sample(t,a) && sample(t,-b)) last=i;
    }
    const d=(a-b)/2;
    return last>=extent ? point(r,cx+u*sign*last-v*d,cy+v*sign*last+u*d) : undefined;
  };
  const p=end(-1),q=end(1);
  if(p && q) feature.polygon=[p,q];
}

export function traceFeatures(raster:SheetPixels,anchors:Anchor[]) {
  const {width,height,pixels}=raster;
  if(width<16 || height<16 || width*height>4_000_000 || pixels.length!==width*height) return;
  const rooms=anchors.filter(a=>a.feature.kind==='room');
  if(rooms.length) roomBoundaries(raster,rooms);
  for(const anchor of anchors) if(anchor.feature.kind==='network') networkAxis(raster,anchor);
}
