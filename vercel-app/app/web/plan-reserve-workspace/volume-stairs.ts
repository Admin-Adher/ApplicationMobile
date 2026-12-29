import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';

type Flight = {poly:Point[]; pitch:number; start:number; end:number; center:number; vertical:boolean; landing:boolean};

// Fit a progression to observed edges, allowing an occasional occluded
// tread. Its endpoints must themselves be printed. Never extend the run.
function regular(rows:number[],width:number) {
  let best:{start:number;end:number;pitch:number;score:number}|undefined;
  for (let i=0;i<rows.length-8;i++) for (let j=i+8;j<rows.length && j<=i+28;j++) {
    const start=rows[i],end=rows[j];
    if (end-start<1.6*width || end-start>9*width) continue;
    for(let n=j-i;n<=j-i+3;n++) {
      const pitch=(end-start)/n;
      if (pitch<4 || pitch<width*.12 || pitch>width*.43) continue;
      let hits=0,skip=0,k=i;
      for (let step=0;step<=n;step++) {
        const y=start+step*pitch,tolerance=Math.min(1.45,.19*pitch);
        while(k<j && rows[k]<y-tolerance) k++;
        if (Math.abs(rows[k]-y)<=tolerance) {hits++;skip=0;}
        else if (++skip>1) break;
      }
      if (hits<10 || hits<(n+1)*.84) continue;
      const score=hits-(n+1-hits)*.5;
      if (!best || score>best.score) best={start,end,pitch,score};
    }
  }
  return best;
}

export function traceStairs(raster:SheetPixels,walls:WallTrace[],footprints:Point[][]):Point[][] {
  const {width:w,height:h,pixels}=raster, extent=Math.max(w,h);
  if (!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<50||extent>2400||
      w*h>4_000_000||w*h!==pixels.length||!walls.length||walls.length>480||
      !footprints.length||footprints.reduce((n,r)=>n+r.length,0)>4096) return [];
  const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  if (footprints.some(r=>r.length<3||!r.every(valid))||walls.some(r=>!valid(r.a)||!valid(r.b))) return [];
  const gray=new Uint8Array(w*h), flights:Flight[]=[];
  for (let i=0;i<gray.length;i++) {
    const p=pixels[i];
    gray[i]=((p&255)+(p>>>8&255)+(p>>>16&255))/3;
  }
  function inside(p:Point) {
    let hit=false;
    for (const ring of footprints) {
      let a=ring[ring.length-1];
      for (const b of ring) {
        if ((a.y>p.y)!==(b.y>p.y) && p.x<a.x+(b.x-a.x)*(p.y-a.y)/(b.y-a.y)) hit=!hit;
        a=b;
      }
    }
    return hit;
  }
  // Restrict recognition to sheet-aligned flights. Sampling a diagonal
  // hatch in its own frame would give a misleading periodic profile.
  function scan(vertical:boolean) {
    const cols=vertical?w:h, rows=vertical?h:w, dx=vertical?1:w, dy=vertical?w:1;
    const min=Math.max(9,Math.round(extent*.007)),max=Math.max(35,extent*.033);
    const groups:{a:number;b:number;count:number;last:number}[]=[];
    for (let y=2;y<rows-2;y++) {
      let a=-1,b=-1;
      for (let x=0,k=y*dy;x<cols;x++,k+=dx) {
        if (gray[k]<224 && gray[k-2*dy]>230 && gray[k+2*dy]>230) {
          if (a<0) a=x;
          b=x;
          continue;
        }
        if (a<0 || x-b<=3) continue;
        if (b-a>=min && b-a<=max) {
          const g=groups.find(g=>Math.abs(g.a-a)<=3&&Math.abs(g.b-b)<=3);
          if (!g) groups.push({a,b,count:1,last:y});
          else if (y-g.last>2) {g.last=y;g.count++;}
          if (groups.length>1500) return false;
        }
        a=-1;
      }
    }
    const candidates=groups.filter(g=>g.count>=6);
    if (candidates.length>120) return false;
    for (const {a,b} of candidates) {
      const span=b-a+1, edges:number[]=[];
      for(let y=2;y<rows-2;y++) {
        let ink=0,clear=0;
        for(let x=a;x<=b;x++) {
          const k=y*dy+x*dx;
          if (gray[k]<225) ink++;
          if (gray[k-2*dy]>227 && gray[k+2*dy]>227) clear++;
        }
        if (ink>span*.55 && clear>span*.4 && (!edges.length||y-edges[edges.length-1]>2)) edges.push(y);
      }
      if (edges.length>180) continue;
      const run=regular(edges,span);
      if (!run) continue;
      const {pitch}=run;
      let {start,end}=run;
      function flank(x:number,step:number) {
        for(let i=-2;i<Math.max(7,extent*.008);i++) {
          const col=x+step*i;
          if (col<0||col>=cols) return;
          let count=0;
          for(let y=start;y<=end;y++) if (gray[y*dy+col*dx]<205) count++;
          if (count>=(end-start+1)*.86) return col;
        }
      }
      const left=flank(a,-1),right=flank(b,1);
      if (left===undefined||right===undefined||right-left<pitch*2.7||right-left>pitch*7.5) continue;
      if (!walls.some(wall=>{
        const x=(p:Point)=>(vertical?p.x:p.y)*cols/100,y=(p:Point)=>(vertical?p.y:p.x)*rows/100;
        const u=x(wall.a),v=x(wall.b),s=y(wall.a),t=y(wall.b);
        return Math.abs(u-v)<2 && Math.min(Math.abs(left-u),Math.abs(right-u))<Math.max(4,extent*.006) &&
          Math.min(end,Math.max(s,t))-Math.max(start,Math.min(s,t))>(end-start)*.42;
      })) continue;
      const center=(left+right)/2;
      const point=(x:number,y:number)=>vertical?{x:x*100/w,y:y*100/h}:{x:y*100/w,y:x*100/h};
      // A stairwell may be an explicit hole in the slab. Require
      // persistent attachment to at least one of its two bordering walls.
      const linked=(y:number)=>[center,left-pitch*1.5,right+pitch*1.5].some(x=>inside(point(x,y)));
      const linkedEdges=edges.filter(y=>y>=start && y<=end && linked(y) &&
        Math.abs((y-start)/pitch-Math.round((y-start)/pitch))<.2);
      if (linkedEdges.length<10) continue;
      start=linkedEdges[0];
      end=linkedEdges[linkedEdges.length-1];
      if (![.05,.25,.5,.75,.95].every(t=>linked(start+t*(end-start)))) continue;
      if (flights.some(f=>f.vertical===vertical && Math.abs(f.center-center)<pitch*2 &&
        f.start<end && f.end>start)) continue;
      // A landing is a clear continuation bounded by the same two
      // physical flanks. A white margin outside the slab cannot qualify.
      const landing=[-1,1].some(sign=>{
        const length=Math.ceil(pitch*1.7);
        let blank=0;
        for (let i=2;i<=length;i++) {
          const y=(sign<0?start:end)+i*sign;
          if (y<0||y>=rows||!inside(point(center,y))) return false;
          if (gray[y*dy+left*dx]>205||gray[y*dy+right*dx]>205) continue;
          let clear=0;
          for(let x=left+1;x<right;x++) if(gray[y*dy+x*dx]>228) clear++;
          if (clear>(right-left)*.74) blank++;
        }
        return blank>=length*.74;
      });
      const poly=[point(left,start),point(right,start),point(right,end),point(left,end)];
      flights.push({poly,center,vertical,start,end,pitch,landing});
    }
    return true;
  }
  if (!scan(true)||!scan(false)||flights.length>32) return [];
  return flights.filter(f=>f.landing || flights.some(g=>g!==f && g.vertical===f.vertical &&
    Math.abs(f.pitch-g.pitch)<f.pitch*.08 && Math.abs(f.center-g.center)>f.pitch*3 &&
    Math.min(f.end,g.end)-Math.max(f.start,g.start)>f.pitch*6)).map(f=>f.poly);
}
