import { contour, crosses, flood, wallMask, type SheetPixels } from './plan-extract-raster';
import type { Point } from './plan-intelligence';

// A sheet may contain several blocks at different rotations. Use repeated
// local text directions to find at most two additional orthogonal frames.
function directions(labels: { u: number; v: number }[]) {
  const counts = new Map<number,number>();
  for (const {u,v} of labels) {
    const angle = Math.atan2(v,u) * 180 / Math.PI;
    const bin = Math.round((angle - 90 * Math.round(angle / 90)) * 4);
    if (Math.abs(bin) >= 4) counts.set(bin, (counts.get(bin) || 0) + 1);
  }
  const axes = [0];
  for (const [bin,n] of [...counts].sort((a,b) => b[1]-a[1])) {
    if (n < 4 || axes.length === 3) break;
    const angle = bin * Math.PI / 720;
    if (axes.every(a => Math.abs(a - angle) > .016)) axes.push(angle);
  }
  return axes;
}

// Work in the same canvas extent. A region clipped during rotation is
// rejected by the edge check in flood. Never turn its bounding box into
// a room. Coordinates are projected back into the original rotated PDF.
function aligned(sheet: SheetPixels, rad: number) {
  const {width:w, height:h} = sheet;
  if (!rad) return {raster:sheet, project:(p:Point) => p};
  const u=Math.cos(rad), v=Math.sin(rad);
  const x0=w/2-u*w/2+v*h/2, y0=h/2-v*w/2-u*h/2;
  const pixels=new Uint32Array(w*h);
  for (let j=0;j<h;j++) {
    let x=x0+(u-v)/2-v*j, y=y0+(u+v)/2+u*j;
    for (let i=0;i<w;i++,x+=u,y+=v)
      pixels[j*w+i]=x>=0 && y>=0 && x<w && y<h ? sheet.pixels[Math.floor(y)*w+Math.floor(x)] : 0xffffffff;
  }
  const project=(p:Point) => {
    const x=p.x*w/100,y=p.y*h/100;
    return {x:Math.round((x0+u*x-v*y)*100000/w)/1000, y:Math.round((y0+v*x+u*y)*100000/h)/1000};
  };
  return {raster:{width:w,height:h,pixels},project};
}

// Local suggestions only. No reservation data enters the PDF renderer.
// A filled shape must be enclosed, compact and substantially larger than
// text frames. Pins, reviews and identified rooms are checked separately.
export function candidateZones(sheet: SheetPixels, labels: {u:number;v:number}[]) {
  const {width:w,height:h,pixels}=sheet, size=Math.max(w,h);
  const zones:Point[][]=[];
  if (Math.min(w,h)<32 || w*h>4_000_000 || pixels.length!==w*h) return zones;
  const queue=new Int32Array(Math.ceil(w*h*.12));
  const step=Math.max(4,Math.floor(size*.008));
  for (const rad of directions(labels)) {
    const {raster,project}=aligned(sheet,rad);
    const mask=wallMask(raster,190,Math.max(8,step),Math.round(size*.012));
    for(let y=step;y<h;y+=step) for(let x=step;x<w;x+=step) {
      const seed=y*w+x;
      if(mask[seed]!==0) continue;
      const {first,end,closed,a,b}=flood(mask,w,h,queue,seed);
      if (closed && end>=w*h*.0005 && end>=a*b*.64 &&
          Math.min(a,b)>Math.max(step*1.35,Math.max(a,b)*.2)) {
        const points=contour(raster,mask,first);
        if (points && points.length<=32 && !crosses(points,points)) {
          const poly=points.map(project);
          if (poly.every(p=>p.x>0 && p.x<100 && p.y>0 && p.y<100)) zones.push(poly);
          if (zones.length>=160) return zones;
        }
      }
      for(let i=0;i<end;i++) mask[queue[i]]=3;
    }
  }
  return zones;
}
