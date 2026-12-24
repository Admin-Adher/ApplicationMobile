import type { Point } from './plan-intelligence';
import { contour,crosses,type SheetPixels } from './plan-extract-raster';
import { scanAxes, frame, smooth, walls, fillSpans } from './plan-enclosures';

export type Candidate={poly:Point[],x:number,y:number,u:number,v:number,area:number,score:number,votes:number};
function support(poly:Point[],gray:Uint8Array,w:number,h:number){
  const reach=Math.max(4,Math.round(Math.max(w,h)*.004));
  let hits=0,double=0,n=0;
  for(let i=0;i<poly.length;i++) {
    const a=poly[i],b=poly[(i+1)%poly.length];
    const x0=Math.round(a.x*w/100),y0=Math.round(a.y*h/100);
    const dx=Math.round((b.x-a.x)*w/100),dy=Math.round((b.y-a.y)*h/100);
    const l=Math.abs(dx)+Math.abs(dy),u=Math.sign(dx),v=Math.sign(dy),d=v-u*w;
    for(let j=0;j<l;j+=2){
      const offset=x0+(u<0||v<0?-1:0)+j*u+(y0+(v<0||u>0?-1:0)+j*v)*w;
      let first=-1,last=-1;
      for(let t=0;t<=reach;t++)if(gray[offset+t*d]<202){
        if(first<0)first=t;
        last=t;
      }
      n++;
      if(first>=0&&first<=2){hits++;if(last-first>=2)double++;}
    }
  }
  return (hits+double)/(n*2);
}
// Collapse near-identical footprints. Keep competing subdivisions
// available for the quality model rather than fusing adjacent rooms.
function merge(pool:Candidate[],r:Candidate){
  for(const a of pool){
    const w=Math.min(a.u,r.u)-Math.max(a.x,r.x),h=Math.min(a.v,r.v)-Math.max(a.y,r.y);
    if(w<=0||h<=0)continue;
    const common=w*h,both=(r.u-r.x)*(r.v-r.y)+(a.u-a.x)*(a.v-a.y)-common;
    if(common<.82*both || Math.min(a.area,r.area)<.8*Math.max(a.area,r.area))continue;
    if(r.score>a.score)Object.assign(a,r,{votes:a.votes});
    a.votes++;
    return;
  }
  pool.push(r);
}

export function additionalEnclosures(sheet:SheetPixels):Candidate[]{
  const {width:w,height:h,pixels}=sheet,extent=Math.max(w,h);
  if(!Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<32 ||
      w*h>4_000_000||extent>8192||pixels.length!==w*h)return [];
  const queue=new Int32Array(65536),input=new Uint8Array(w*h);
  for(let i=0;i<input.length;i++){
    const px=pixels[i];
    input[i]=((px&255)+((px>>>8)&255)+((px>>>16)&255))/3;
  }
  const step=Math.max(4,Math.round(extent*.005)),pool:Candidate[]=[];
  let budget=1800;
  // Keep the search finite on complex graphics, even if a large
  // schedule produces thousands of rectangles. These polygons are raw
  // candidates; the caller must score them before presenting suggestions.
  outer: for(const rad of scanAxes(input,w,h,true)){
    const {gray,align,project}=frame(input,w,h,rad,false);
    // Ink cutoff, minimum run and gap as fractions of page extent,
    // support mode (0 paired or heavy, 1 smoothed, 2 long single line).
    // Only the three strongest filters are repeated on oblique axes.
    const configs=[
      [190,.012,.030,0], [140,.005,.017,1], [165,.005,.013,0],
      [140,.016,.030,2], [222,.025,.030,2], [136,.004,.030,1],
    ];
    let blurred:Uint8Array|undefined;
    for(const [cut,stroke,gap,mode] of rad?configs.slice(0,3):configs){
      const values=mode===1?(blurred??=smooth(gray,w,h)):gray;
      const mask=walls(sheet,values,[],align,false,cut,stroke,gap,mode===2);
      for(let y=step;y<h;y+=step)for(let x=step;x<w;x+=step){
        const seed=y*w+x;
        if(mask[seed]!==0)continue;
        const {first,n,closed,a,b,area}=fillSpans(mask,w,seed,queue);
        if(closed && area<w*h*.18 && area>=w*h*.00012 && area>=a*b*.43 &&
           Math.min(a,b)>Math.max(extent*.008,Math.max(a,b)*.18)){
          if(--budget<0)break outer;
          const poly=contour(sheet,mask,first);
          if(poly && poly.length<=32 && !crosses(poly,poly)){
            const zone=poly.map(project);
            const xs=zone.map(p=>p.x),ys=zone.map(p=>p.y);
            const x=Math.min(...xs),y=Math.min(...ys),u=Math.max(...xs),v=Math.max(...ys);
            const score=support(poly,gray,w,h);
            if(x>2&&y>2&&u<98&&v<98&&score>.42)
              merge(pool,{poly:zone,x,y,u,v,area,score,votes:1});
          }
        }
        for(let i=0;i<n;i+=2)mask.fill(3,queue[i],queue[i+1]);
      }
    }
  }
  const rank=(a:Candidate)=>a.score+.05*Math.min(a.votes,4)+.04*Math.log(a.area);
  return pool.sort((a,b)=>rank(b)-rank(a)).slice(0,200);
}
