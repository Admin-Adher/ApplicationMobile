import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanAnalysis, Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';

// poly[0]→poly[1] and poly[3]→poly[2] are the first and last printed
// edges in paper order. The interval count is independent of projection.
// Ascent always points from the low to the high end. On an arrival the
// high end is on this floor and the flight comes from the one below.
export type StairFlight = {poly:Point[]; steps:number; ascent?:1|-1; arrival?:true; inferred?:true};
type LowerEnd={side:1|-1;row:number;clipped:boolean};
type Flight = StairFlight & {pitch:number; start:number; end:number; center:number; vertical:boolean; landing:boolean; flankWall:boolean; printed:boolean;lower?:LowerEnd};

// A direction word on its own can also label a single doorstep. Require a
// unique sequence of at least ten ascending, evenly spaced numbers and a
// matching direction label at the low-numbered end. These are candidates
// only. The raster, attachment and structural checks below are mandatory.
function numberedRuns(lines:PlanAnalysis['lines'],vertical:boolean,cols:number,rows:number) {
  const runs:{x:number;start:number;end:number;pitch:number;steps:number;ascent:1|-1}[]=[];
  if(!Array.isArray(lines)||lines.length>12000)return runs;
  const marks=lines.flatMap(line=>{
    if(!Array.isArray(line))return [];
    const [u,v,label]=line;
    if(!(u>=0&&u<=100&&v>=0&&v<=100)||typeof label!=='string'||label.length>12)return [];
    const text=label.trim().toUpperCase();
    if(!/^(?:0?[1-9]|[12]\d|3[0-2]|UP|SUBE|MONT[EÉ]E?)$/.test(text))return [];
    return [{x:(vertical?u:v)*cols/100,y:(vertical?v:u)*rows/100,n:Number(text)}];
  });
  if(marks.length>1000)return runs;
  const arrows=marks.filter(t=>!t.n),origins=marks.filter(t=>t.n===1);
  if(!arrows.length||arrows.length>64||origins.length>64)return runs;
  const byNumber=Array.from({length:33},(_,n)=>marks.filter(t=>t.n===n));
  const ends=marks.filter(t=>t.n>=10).sort((a,b)=>b.n-a.n);
  for(const first of origins)for(const last of ends){
    const pitch=Math.abs(last.y-first.y)/(last.n-1),ascent=last.y>first.y?1:-1;
    if(pitch<3.6||pitch>Math.max(14,.012*cols)||Math.abs(last.x-first.x)>.6*pitch)continue;
    if(arrows.filter(t=>Math.abs(t.x-first.x)<pitch*4 && (first.y-t.y)*ascent>0 &&
      (first.y-t.y)*ascent<2.8*pitch).length!==1)continue;
    let ok=true;
    for(let n=2;n<last.n;n++){
      const y=first.y+ascent*(n-1)*pitch;
      if(byNumber[n].filter(t=>Math.abs(t.x-first.x)<.65*pitch&&Math.abs(t.y-y)<.23*pitch).length!==1){
        ok=false;break;
      }
    }
    if(!ok)continue;
    const start=Math.min(first.y,last.y)-pitch*.5,end=Math.max(first.y,last.y)+pitch*.5;
    if(start<2||end>=rows-2)continue;
    runs.push({x:first.x,start,end,pitch,steps:last.n,ascent});
    break;
  }
  return runs.sort((a,b)=>b.steps-a.steps);
}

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

export function traceStairFlights(raster:SheetPixels,walls:WallTrace[],footprints:Point[][],
  lines:PlanAnalysis['lines']=[]):StairFlight[] {
  const {width:w,height:h,pixels}=raster, extent=Math.max(w,h);
  if (!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<50||extent>2400||
      w*h>4_000_000||w*h!==pixels.length||walls.length>480||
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
    // Build the projected groups in paper order while scanning the
    // raster contiguously. Skip only rows and columns with no marks.
    const marks=new Uint8Array(gray.length);
    for(let i=2*dy;i<gray.length-2*dy;i++){
      if(gray[i]<224&&gray[i-2*dy]>230&&gray[i+2*dy]>230){
        if(vertical)marks[i]=1;
        else{
          const y=i%w;
          if(y>=2&&y<w-2)marks[y*h+Math.floor(i/w)]=1;
        }
      }
    }
    let a=-1,b=-1,row=-1;
    function finish(){
      if(a<0||b-a<min||b-a>max||b+4>=cols)return true;
      const g=groups.find(g=>Math.abs(g.a-a)<=3&&Math.abs(g.b-b)<=3);
      if(!g)groups.push({a,b,count:1,last:row});
      else if(row-g.last>2){g.last=row;g.count++;}
      return groups.length<=1500;
    }
    for(let i=marks.indexOf(1);i>=0;i=marks.indexOf(1,i+1)){
      const y=Math.floor(i/cols),x=i-y*cols;
      if(row!==y||x-b>4){
        if(!finish())return false;
        row=y;a=x;
      }
      b=x;
    }
    if(!finish())return false;
    type Numbering=ReturnType<typeof numberedRuns>[number];
    const candidates:{a:number;b:number;numbering?:Numbering}[]=[];
    for(const numbering of numberedRuns(lines,vertical,cols,rows)){
      const {x,start,end,pitch}=numbering;
      if(candidates.some(c=>Math.abs(c.numbering!.x-x)<pitch && c.numbering!.start<end &&
        c.numbering!.end>start))continue;
      // Digits may occupy a third of the width, leaving only fragmented
      // strokes. Locate both rails from the printed column, independently.
      function side(sign:number){
        for(let i=1;i<7.5*pitch;i++){
          const col=Math.round(x)+i*sign;
          if(col<0||col>=cols)return;
          let hits=0;
          for(let y=Math.ceil(start+pitch);y<end-pitch;y++)if(gray[y*dy+col*dx]<222)hits++;
          if(hits>(end-start-2*pitch)*.84)return col;
        }
      }
      const a=side(-1),b=side(1);
      if(a!==undefined&&b!==undefined&&b-a>=2.7*pitch&&b-a<=7.5*pitch)candidates.push({a,b,numbering});
    }
    candidates.push(...groups.filter(g=>g.count>=6));
    if (candidates.length>120) return false;
    for (const {a,b,numbering} of candidates) {
      const span=b-a+1, edges:number[]=[];
      if(numbering){
        // Check for a thin transverse stroke between successive labels,
        // tolerant of JPEG antialiasing but not a solid band or a mesh.
        const {pitch,start,steps}=numbering;
        for(let i=0;i<=steps;i++){
          const nominal=start+i*pitch;
          let best=0,edge=-1;
          for(let y=Math.max(2,Math.ceil(nominal-.28*pitch));y<=Math.min(rows-3,nominal+.28*pitch);y++){
            let score=0;
            for(let x=a+1;x<b;x++){
              const k=y*dy+x*dx;
              if(gray[k]<235 && gray[k]+14<Math.min(gray[k-2*dy],gray[k+2*dy]))score++;
            }
            if(score>best){best=score;edge=y;}
          }
          if(best>=span*.40)edges.push(edge);
        }
        if(edges.length<Math.max(10,steps*.72))continue;
      }else for(let y=2;y<rows-2;y++) {
        let ink=0,clear=0;
        for(let x=a;x<=b;x++) {
          const k=y*dy+x*dx;
          if (gray[k]<225) ink++;
          if (gray[k-2*dy]>227 && gray[k+2*dy]>227) clear++;
        }
        if (ink>span*.55 && clear>span*.4 && (!edges.length||y-edges[edges.length-1]>2)) edges.push(y);
      }
      if (edges.length>180) continue;
      const run=numbering?{start:edges[0],end:edges[edges.length-1],pitch:numbering.pitch}:regular(edges,span);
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
      const left=numbering?a:flank(a,-1),right=numbering?b:flank(b,1);
      if (left===undefined||right===undefined||right-left<pitch*2.7||right-left>pitch*7.5) continue;
      const x=(p:Point)=>(vertical?p.x:p.y)*cols/100,y=(p:Point)=>(vertical?p.y:p.x)*rows/100;
      const tolerance=Math.max(4,extent*.006);
      let flankWall=false,junction=false;
      for(const wall of walls){
        const u=x(wall.a),v=x(wall.b),s=y(wall.a),t=y(wall.b);
        if(Math.abs(u-v)<2 && Math.min(Math.abs(left-u),Math.abs(right-u))<tolerance &&
          Math.min(end,Math.max(s,t))-Math.max(start,Math.min(s,t))>(end-start)*.42)flankWall=true;
        // A thin jamb can vanish from the heavy wall mask. A perpendicular
        // return must terminate at its outer face, and a second flight
        // directly backed by a wall must then confirm the same pitch.
        if(Math.abs(s-t)<2 && s>start && s<end && Math.abs(u-v)>pitch*3 &&
          (Math.abs(Math.max(u,v)-left)<tolerance || Math.abs(Math.min(u,v)-right)<tolerance))junction=true;
      }
      const center=(left+right)/2;
      const point=(x:number,y:number)=>vertical?{x:x*100/w,y:y*100/h}:{x:y*100/w,y:x*100/h};
      // A stairwell may be an explicit hole in the slab. Require
      // persistent attachment to at least one of its two bordering walls.
      const linked=(y:number)=>[center,left-pitch*1.5,right+pitch*1.5].some(x=>inside(point(x,y)));
      const measured=edges.filter(y=>y>=start && y<=end &&
        (numbering || Math.abs((y-start)/pitch-Math.round((y-start)/pitch))<.2));
      if(measured.length<10)continue;

      // A thin jamb can vanish with the neighbouring room mask. Seek an
      // independent, long outer line separated from the handrail by white
      // paper. A thick border alone, an interior grid or two plain ladders
      // cannot supply that evidence.
      const backing=(at:number,sign:number)=>{
        let separated=false;
        for(let i=1;i<=pitch*2.7;i++){
          const col=at+i*sign;
          if(col<0||col>=cols)break;
          let dark=0,clear=0;
          for(let y=start;y<=end;y++){
            const v=gray[y*dy+col*dx];
            if(v<195)dark++;
            if(v>222)clear++;
          }
          if(separated&&dark>=(end-start+1)*.70)return true;
          if(clear>=(end-start+1)*.48)separated=true;
        }
        return false;
      };
      const mesh=()=>{
        for(let col=left+2;col<right-1;col++){
          let dark=0;
          for(let y=start;y<=end;y++)if(gray[y*dy+col*dx]<205)dark++;
          if(dark>(end-start+1)*.78)return true;
        }
        return false;
      };
      if(!numbering && mesh())continue;
      const outlined=!numbering && (backing(left,-1)||backing(right,1));
      if(!flankWall&&!junction&&!outlined)continue;
      const linkedEdges:number[]=[],near:number[]=[];
      for(const row of measured){
        const attached=linked(row);
        if(attached)linkedEdges.push(row);
        if(outlined && (attached || inside(point(left-pitch*2.6,row)) ||
          inside(point(right+pitch*2.6,row))))near.push(row);
      }
      // Keep externally supported runs only if most measured treads abut
      // this floor. A second flight on the same sheet must corroborate them.
      const printed=near.length>=Math.max(7,measured.length*.55) && linkedEdges.length>=5;
      if(printed){
        start=near[0];
        end=near[near.length-1];
        // At the edge of a stair opening, one last line may fall just
        // outside the slab. It must still be a measured, regular tread.
        if(end-start<8.8*pitch){
          const before=measured[measured.indexOf(start)-1];
          const after=measured[measured.indexOf(end)+1];
          if(before!==undefined && start-before<=1.2*pitch)start=before;
          if(after!==undefined && after-end<=1.2*pitch)end=after;
        }
        if(end-start<8.8*pitch)continue;
      }else{
        if((!flankWall&&!junction) || linkedEdges.length<10)continue;
        // A lone thin flank without an outer line needs continuous support.
        if(!flankWall){
          let first=0,best=0,count=0;
          for(let i=0;i<linkedEdges.length;i++){
            if(i && linkedEdges[i]-linkedEdges[i-1]>pitch*2.35)first=i;
            if(i+1-first>count){count=i+1-first;best=first;}
          }
          if(count<10)continue;
          start=linkedEdges[best];
          end=linkedEdges[best+count-1];
        }else{
          start=linkedEdges[0];
          end=linkedEdges[linkedEdges.length-1];
        }
        if(numbering && end-start<numbering.steps*pitch*.76)continue;
        if(![.05,.25,.5,.75,.95].every(t=>linked(start+t*(end-start))))continue;
      }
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
      const wide=(row:number)=>{
        let hits=0;
        for(let x=left+1;x<right;x++)if(gray[row*dy+x*dx]<230)hits++;
        return hits>=(right-left-1)*.79;
      };
      // Text on the first tread can hide its edge from the contrast
      // scan. Only recover a line at the measured pitch, with a clear
      // tread before it and two rails continuing to the line itself.
      const nextEdge=(from:number,side:number,nominal=from+side*pitch)=>{
        for(const y of [Math.round(nominal),Math.floor(nominal),Math.ceil(nominal)]){
          if(y<1||y>=rows-1||Math.abs(y-nominal)>pitch*.21||!wide(y))continue;
          let rails=0,clear=0;
          for(let row=from+side;row!==y;row+=side){
            if(gray[row*dy+left*dx]<220&&gray[row*dy+right*dx]<220)rails++;
            if(!wide(row))clear++;
          }
          const n=Math.abs(y-from)-1;
          if(rails>=n*.8&&clear>=n*.6)return y;
        }
      };
      if(numbering){
        for(const side of [-1,1]){
          const base=side<0?start:end;
          for(let n=1;n<=2;n++){
            if(end-start>(numbering.steps+.2)*pitch)break;
            const edge=nextEdge(side<0?start:end,side,base+side*n*pitch);
            if(edge===undefined||!linked(edge))break;
            if(side<0)start=edge;else end=edge;
          }
        }
      }
      // A dimension across a projected flight can hide the clear space
      // between treads. Continue only on the same printed dashed profile,
      // with ink and white gaps independently repeated at each position.
      // Never extrapolate across a blank or onto a solid landing.
      if(!numbering&&flankWall&&start===run.start&&end===run.end){
        const paper:number[]=[],ink:number[]=[];
        for(let x=a;x<=b;x++){
          let dark=0,light=0;
          for(const row of measured){
            const value=gray[row*dy+x*dx];
            if(value<225)dark++;
            if(value>230)light++;
          }
          if(dark>=measured.length*.8)ink.push(x);
          if(light>=measured.length*.8)paper.push(x);
        }
        const gaps=paper.filter((x,i)=>paper[i-1]!==x-1&&paper[i+1]===x+1);
        if(gaps.length>=2&&ink.length>=span*.55&&paper.length>=span*.12){
          for(const side of [-1,1]){
            const from=side<0?start:end;
            let last=from,count=0;
            for(let i=1;i<=8;i++){
              const target=from+side*pitch*i;
              const nominal=Math.round(target);
              const edge=[nominal,nominal-1,nominal+1].find(row=>
                row>1&&row<rows-2&&Math.abs(row-target)<pitch*.2&&linked(row)&&
                gray[row*dy+left*dx]<220&&gray[row*dy+right*dx]<220&&
                paper.filter(x=>gray[row*dy+x*dx]>230).length>=paper.length*.7&&
                ink.filter(x=>gray[row*dy+x*dx]<225).length>=ink.length*.8&&
                [.5,.33,.67].some(t=>ink.filter(x=>gray[Math.round(last+(row-last)*t)*dy+x*dx]>225).length>=ink.length*.65));
              if(edge===undefined)break;
              count++;last=edge;
            }
            if(count>=4&&(end-start)/pitch+count<=32){
              if(side<0)start=last;else end=last;
            }
          }
        }
      }
      // An upper plan may show the stair looking down through a well.
      // A landing alone cannot establish that. Check the opposite end
      // for a printed run behind the slab edge or a closed guard across
      // the well, then require independent corroboration below.
      let lower:LowerEnd|undefined;
      if(!numbering&&printed&&flankWall&&Array.isArray(lines)&&lines.length<=12000&&!lines.some(line=>{
        if(!Array.isArray(line))return true;
        const [u,v,label]=line,col=(vertical?u:v)*cols/100,row=(vertical?v:u)*rows/100;
        return col>=left-pitch&&col<=right+pitch&&row>=run.start-3*pitch&&row<=run.end+3*pitch&&
          typeof label==='string'&&/^(?:\d{1,2}|UP|DOWN|SUBE|BAJA|MONT[EÉ]E?|DESCENTE)$/i.test(label.trim());
      })){
        for(const side of [-1,1] as const){
          const low=side<0?start:end,high=side<0?end:start;
          const original=side<0?run.start:run.end,trim=(original-low)*side;
          const clipped=trim>pitch*1.7&&trim<pitch*4.2;
          if(!clipped&&trim!==0)continue;
          const row=clipped?original:nextEdge(low,side);
          if(row===undefined||!inside(point(center,low-side*pitch))||
             inside(point(center,row+side*pitch)))continue;
          if(clipped){
            if(!measured.includes(row)||!wide(row)||inside(point(center,low+side*pitch)))continue;
          }else{
            const stop=walls.some(w=>{
              const s=y(w.a),t=y(w.b),u=x(w.a),v=x(w.b);
              return Math.max(Math.abs(s-row),Math.abs(t-row))<pitch*.55&&Math.abs(s-t)<pitch*.25&&
                Math.min(u,v)<left+pitch*.45&&Math.max(u,v)>right-pitch*.45;
            });
            if(!stop||!wide(row+side)||!wide(row+2*side))continue;
          }
          const length=Math.floor(pitch*2.35);
          let clear=0,bounded=0;
          for(let i=2;i<=length;i++){
            const t=high-i*side;
            if(t<0||t>=rows||!linked(t))continue;
            let paper=0;
            for(let u=left+1;u<right;u++)if(gray[t*dy+u*dx]>225)paper++;
            if(paper>(right-left-1)*.75)clear++;
            for(let j=0;j<=pitch*.55;j++){
              if((left>=j&&gray[t*dy+(left-j)*dx]<150)||(right+j<cols&&gray[t*dy+(right+j)*dx]<150)){
                bounded++;break;
              }
            }
          }
          if(clear<(length-1)*.75||bounded<(length-1)*.8)continue;
          if(lower){lower=undefined;break;}
          lower={side,row,clipped};
        }
      }
      const poly=[point(left,start),point(right,start),point(right,end),point(left,end)];
      flights.push({poly,steps:numbering?.steps??Math.round((end-start)/pitch),ascent:numbering?.ascent,
        center,vertical,start,end,pitch,landing,flankWall,printed,lower});
    }
    return true;
  }
  if (!scan(true)||!scan(false)||flights.length>32) return [];
  const kept=flights.filter(f=>(f.flankWall && (f.ascent || f.landing)) || flights.some(g=>g!==f &&
    (f.flankWall || g.flankWall || (f.printed&&g.printed)) && g.vertical===f.vertical &&
    Math.abs(f.pitch-g.pitch)<f.pitch*.08 && Math.abs(f.center-g.center)>f.pitch*3 &&
    Math.min(f.end,g.end)-Math.max(f.start,g.start)>f.pitch*6));
  // Two opposed wells must agree in pitch and length, with distinct
  // evidence at the two low ends. Leave isolated or ambiguous runs flat.
  type Arrival=Flight & {lower:LowerEnd};
  const isArrival=(f:Flight):f is Arrival=>!!f.lower;
  const candidates=kept.filter(isArrival);
  const count=(f:Arrival)=>Math.round(Math.abs(f.lower.row-(f.lower.side<0?f.end:f.start))/f.pitch);
  const mate=(f:Arrival)=>candidates.filter(g=>g.lower.side!==f.lower.side&&g.lower.clipped!==f.lower.clipped&&
    g.vertical===f.vertical&&Math.abs(f.pitch-g.pitch)<Math.min(f.pitch,g.pitch)*.04&&
    Math.abs(f.center-g.center)>Math.max(f.pitch,g.pitch)*8&&Math.abs(count(f)-count(g))<=1&&
    Math.min(f.end,g.end)-Math.max(f.start,g.start)>Math.max(f.pitch,g.pitch)*8);
  return kept.map(f=>{
    const {poly,steps,ascent}=f;
    if(!isArrival(f))return {poly,steps,ascent};
    const other=mate(f);
    if(other.length!==1||mate(other[0]).length!==1)return {poly,steps,ascent};
    const {lower}=f;
    const row=lower.row*100/(f.vertical?h:w);
    const adjusted=poly.map((p,i)=>(i<2)===(lower.side<0)?f.vertical?{...p,y:row}:{...p,x:row}:p);
    return {poly:adjusted,steps:count(f),ascent:lower.side<0?1:-1,arrival:true,inferred:true};
  });
}

export function traceStairs(raster:SheetPixels,walls:WallTrace[],footprints:Point[][]):Point[][] {
  return traceStairFlights(raster,walls,footprints).map(f=>f.poly);
}

// Printed tread edges and the outline of an object beneath a stair can
// masquerade as full-height partitions. Only cut transverse strokes in
// the open run. Preserve the landings, both flanks and the original
// registration lines used for floor alignment.
export function clipStairWalls(walls:WallTrace[],flights:StairFlight[]):WallTrace[] {
  if(!flights.length||flights.length>32||walls.length>512)return walls;
  let result=walls;
  for(const {poly,steps} of flights){
    if(poly.length!==4||!Number.isInteger(steps)||steps<9||steps>32||
      !poly.every(p=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100))continue;
    const [a,b,c,d]=poly;
    const vertical=a.y===b.y;
    const u=(p:Point)=>vertical?p.x:p.y,v=(p:Point)=>vertical?p.y:p.x;
    const left=u(a),right=u(b),start=v(a),end=v(d);
    if(right<=left||end<=start||v(b)!==start||v(c)!==end||u(d)!==left||u(c)!==right)continue;
    const margin=(end-start)/steps*.25;
    const next:WallTrace[]=[];
    for(const wall of result){
      const s=u(wall.a),t=u(wall.b),y=v(wall.a);
      if(Math.abs(y-v(wall.b))>1e-6||y<=start+margin||y>=end-margin||
        Math.min(right,Math.max(s,t))-Math.max(left,Math.min(s,t))<(right-left)*.4){
        next.push(wall);continue;
      }
      const point=(x:number)=>vertical?{x,y}:{x:y,y:x};
      if(s<left||s>right)next.push({a:wall.a,b:point(s<t?left:right)});
      if(t<left||t>right)next.push({a:point(s<t?right:left),b:wall.b});
    }
    if(next.length>512)return walls;
    result=next;
  }
  return result;
}
