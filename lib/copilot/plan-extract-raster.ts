import type { PlanFeature, Point } from './plan-intelligence';

export type SheetPixels = {width:number;height:number;pixels:Uint32Array};
export type Anchor = {feature:PlanFeature; w:number; h:number; u:number; v:number};

const percent = (n:number,extent:number) => Math.round(n*100000/extent)/1000;
const point = (r:SheetPixels,x:number,y:number) => ({x:percent(x,r.width),y:percent(y,r.height)});
const ink = (p:number) => ((p&255)+((p>>>8)&255)+((p>>>16)&255)) < 3*155;

// Keep only sustained dark horizontal and vertical strokes. Short glyphs,
// stipple, thin grey dimensions and dashed grids must not split rooms.
function wallMask({width:w,height:h,pixels}:SheetPixels) {
  const mask=new Uint8Array(w*h), min=Math.max(10,Math.round(Math.max(w,h)*.014));
  function runs(rows:number,cols:number,dy:number,dx:number) {
    for(let row=0;row<rows;row++) {
      let start=0;
      for(let col=0;col<=cols;col++) {
        if(col<cols && ink(pixels[row*dy+col*dx])) continue;
        if(col-start>=min) {
          for(let t=Math.max(0,start-1);t<Math.min(cols,col+1);t++) mask[row*dy+t*dx]=1;
        }
        start=col+1;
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
function contour(r:SheetPixels,mask:Uint8Array,first:number) {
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

function inside(p:Point,polygon:Point[]) {
  let yes=false;
  for(let i=0,j=polygon.length-1;i<polygon.length;j=i++) {
    const a=polygon[i], b=polygon[j];
    if((a.y>p.y)!==(b.y>p.y) && p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x) yes=!yes;
  }
  return yes;
}

function roomBoundaries(r:SheetPixels,rooms:Anchor[]) {
  const {width:w,height:h}=r;
  const mask=wallMask(r), queue=new Int32Array(Math.ceil(w*h*.18));
  const neighbors=[-1,1,-w,w];
  for(const anchor of rooms) {
    const {feature}=anchor;
    const seed=Math.floor(feature.y*h/100)*w+Math.floor(feature.x*w/100);
    if(mask[seed]!==0) continue;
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
    // Ignore tag frames, thin gaps, overlarge sheet frames and ambiguous
    // enclosures. Never use a bounding box in place of a real boundary.
    if(closed && end>=w*h*.00055 && end>=a*b*.58 &&
       Math.min(a,b)>Math.max(anchor.h*4,Math.max(a,b)*.16) &&
       a>Math.abs(anchor.w*anchor.u)*1.12 && b>Math.abs(anchor.w*anchor.v)*1.12) {
      const poly=contour(r,mask,first);
      if(poly && inside(feature,poly) && !rooms.some(o=>o!==anchor && inside(o.feature,poly))) {
        let length=0;
        for(let i=0;i<poly.length;i++) {
          const p=poly[i], q=poly[(i+1)%poly.length];
          length+=(Math.abs(p.x-q.x)*w+Math.abs(p.y-q.y)*h)/100;
        }
        if(length<=2.6*(a+b)) feature.polygon=poly;
      }
    }
    for(let i=0;i<end;i++) mask[queue[i]]=3;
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
