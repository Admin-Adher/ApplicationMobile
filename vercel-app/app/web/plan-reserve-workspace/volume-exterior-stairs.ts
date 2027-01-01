import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanAnalysis, Point } from '../../../../lib/copilot/plan-intelligence';

const offset=(p:Point,a:number,t:number,d=0)=>({x:p.x+t*Math.cos(a)+d*Math.sin(a),y:p.y+t*Math.sin(a)-d*Math.cos(a)});
const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const deg=Math.PI/180;
export function outsideRuns(sheet:SheetPixels,lines:PlanAnalysis['lines'],rings:Point[][]){
  const {width:w,height:h,pixels}=sheet;
  if(rings.length<3||rings.length>96||rings.reduce((n,r)=>n+r.length,0)>2600)return;
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<160)return;
  if(!Array.isArray(lines)||lines.length>12000||Math.max(w,h)>2400||pixels.length!==w*h)return;
  const labels=lines.flatMap(l=>{
    if(!Array.isArray(l)||!(l[0]>0&&l[0]<100&&l[1]>0&&l[1]<100)||typeof l[2]!=='string'||l[2].length>10)return [];
    const key=l[2].trim().toUpperCase();
    const down=/^(B|BAJA|DOWN|DESCENTE)$/.test(key);
    if(!down&&!/^(S|SUBE|UP|MONT[EÉ]E)$/.test(key))return [];
    return [{x:l[0]*w/100,y:l[1]*h/100,down}];
  });
  const drops=labels.filter(l=>l.down),rises=labels.filter(l=>!l.down);
  if(drops.length<2||drops.length>6||drops.length!==rises.length)return;
  if(rings.some(r=>r.length<3||r.some(p=>!(p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100))))return;
  function gray(x:number,y:number){
    if(x<0||y<0||x>=w||y>=h)return 255;
    const c=pixels[Math.floor(y)*w+Math.floor(x)];
    return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  }
  // A text mark only seeds a search. Fit both flanks of the run and its
  // centre line in the original image, independently of the sheet axes.
  function probe(origin:Point,angle:number,reach:number){
    const u=Math.cos(angle),v=Math.sin(angle);
    const at=(d:number,t:number)=>gray(origin.x+t*u+d*v,origin.y+t*v-d*u);
    const scores:number[]=[];
    for(let i=-24;i<=24;i++){
      let total=0;
      for(let t=8;t<36;t+=2)total+=Math.max(0,200-at(i,t));
      scores.push(total/14);
    }
    let peak=0,center=0,half=0;
    for(let c=-reach;c<=reach;c++)for(let r=9;r<=16;r++){
      const left=scores[c-r+24],right=scores[c+r+24];
      const quality=left+right+Math.min(left,right)+.75*scores[c+24];
      if(quality>peak){peak=quality;center=c;half=r;}
    }
    return {peak,angle,half,origin:offset(origin,angle,0,center)};
  }
  // A break zigzag can look like another riser. Keep only the solid
  // sequence on the partial flight. A bottom edge may be a lighter line.
  function scan(p:Point,angle:number,half:number,phase:"start"|"partial"|"end"){
    const u=Math.cos(angle),v=Math.sin(angle);
    const at=(d:number,t:number)=>gray(p.x+t*u+d*v,p.y+t*v-d*u);
    const tone=(t:number)=>{
      let sum=0;
      for(let j=2;j<=8;j++)sum+=at(j,t)+at(-j,t);
      return sum/14;
    };
    const rows:number[]=[];
    const limit=phase==='partial'?92:156;
    const profile=Array.from({length:limit+16},(_,i)=>tone(i-13));
    for(let t=-11;t<limit;t++){
      const n=t+13;
      if(profile[n]>(phase==="end"?178:phase==="partial"&&t>=18?134:164)||profile[n]>profile[n-1]||profile[n]>=profile[n+1]||Math.max(profile[n-2],profile[n+2])<174)continue;
      if(rows.length&&t-rows[rows.length-1]<4)continue;
      rows.push(t);
    }
    let winner:undefined|{steps:number;pitch:number;start:number;end:number};
    for(let i=0;i<rows.length&&Math.abs(rows[i])<=11;i++){
      for(let j=i+6;j<rows.length;j++){
        const steps=j-i,pitch=(rows[j]-rows[i])/steps;
        if(pitch<4.2||pitch>8.5||pitch/half<.32||pitch/half>.8||
          rows.slice(i,j+1).some((t,n)=>Math.abs(t-rows[i]-n*pitch)>1.25))continue;
        if(!winner||steps>winner.steps)winner={steps,pitch,start:rows[i],end:rows[j]};
      }
    }
    if(!winner)return;
    const {start,end,steps,pitch}=winner;
    let sides=0,middle=0,whites=0;
    for(let t=start;t<=end;t++){
      if([-half,half].every(d=>Math.min(at(d-1,t),at(d,t),at(d+1,t))<148))sides++;
      if(Math.min(at(-1,t),at(0,t),at(1,t))<150)middle++;
    }
    for(let i=0;i<steps;i++)if(tone(start+(i+.5)*pitch)>168)whites++;
    if(sides<(end-start)*.85||whites<steps*.75||middle<(end-start)*(phase==='end'?.32:.56))return;
    if(phase==='end'&&(tone(end+3)<195||tone(end+pitch)<173))return;
    if(phase!=='end'&&Math.abs(start)>pitch*1.65)return;
    return {top:offset(p,angle,start),bottom:offset(p,angle,end),angle,half,steps,pitch,score:steps*20+sides+middle+whites};
  }
  function start(p:Point&{down:boolean}){
    const props=[];
    for(let a=0;a<360;a+=2)props.push(probe(p,a*deg,7));
    const hits=props.sort((a,b)=>b.peak-a.peak).slice(0,24).flatMap(({origin,angle,half,peak})=>{
      const hit=scan(origin,angle,half,p.down?"start":"partial");
      return hit?[{...hit,score:hit.score+peak}]:[];
    }).sort((a,b)=>b.score-a.score);

    const best=hits[0];
    if(!best||hits.some(h=>h.score>=best.score*.90&&Math.cos(h.angle-best.angle)<.9))return;
    return best;
  }
  function next(first:NonNullable<ReturnType<typeof start>>){
    const props=[];
    for(let turn=-60;turn<=60;turn+=2)if(Math.abs(turn)>=14){
      const angle=first.angle+turn*deg;
      const origin=offset(offset(first.bottom,first.angle,first.half*1.25),angle,first.half*1.25);
      props.push(probe(origin,angle,5));
    }
    const hits=props.sort((a,b)=>b.peak-a.peak).slice(0,15).flatMap(({origin,angle,half,peak})=>{
      const hit=scan(origin,angle,half,"end");
      return hit?[{...hit,score:hit.score+peak}]:[];
    }).sort((a,b)=>b.score-a.score);

    const best=hits[0];
    if(!best||hits.some(h=>h.score>=best.score*.90&&Math.cos(h.angle-best.angle)<.9))return;
    return best;
  }

  type Part=NonNullable<ReturnType<typeof start>>;
  // Examine the symbol *past* the last complete tread, in flight coordinates.
  // A diagonal break has two separated arms and a central reversal. One
  // flank carries a clipped riser, while the other has no continuing steps.
  // A plain diagonal, a cropped scan or a run of full risers stays uncertain.
  function printedBreak({bottom,angle,half,pitch}:Part){
    const sample=(t:number,d:number)=>{
      const p=offset(bottom,angle,t*pitch,d*half);
      return gray(p.x,p.y);
    };
    if([3,-1].some(t=>[-1,1].some(d=>{
      const p=offset(bottom,angle,t*pitch,d*half);
      return p.x<1||p.x>=w-1||p.y<1||p.y>=h-1;
    })))return false;
    const dark=(t:number,d:number)=>Math.min(...[-.12,0,.12].map(a=>sample(t+a,d)))<164;
    for(const direction of [1,-1]){
      const hits=(xs:number[],test:(d:number)=>boolean)=>xs.filter(d=>test(direction*d)).length;
      const arm=[.33,.42,.51,.6,.69,.78];
      const core=[.055,.085,.115,.145];
      const diagonal=(d:number)=>dark(1+direction*d,d);
      if(hits(arm,diagonal)<5||hits(arm.map(x=>-x),diagonal)<5)continue;
      if(hits(arm,d=>dark(1,d))<5||hits(arm,d=>dark(1,-d))>1)continue;
      if(hits(core,d=>dark(.57,d))<2||hits(core,d=>dark(1.36,-d))<2)continue;
      if(hits(arm,d=>sample(1.5,-d)>195)<5||hits(arm,d=>sample(2.5,d)>195)<5)continue;
      return true;
    }
    return false;
  }
  // Look for both printed edges of a walkway joining different slab
  // rings. Retain the actual stair angle and leave every slab unchanged.
  const outline=rings.map(r=>r.map(p=>({x:p.x*w/100,y:p.y*h/100})));
  function gallery(first:Part,up:Part){
    const c=first.top,H=first.half;
    const points=[];
    for(let i=-54;i<=54;i+=2){
      const angle=first.angle-Math.PI/2+i*deg;
      const u=Math.cos(angle),v=Math.sin(angle);
      const local=(p:Point)=>({x:(p.x-c.x)*u+(p.y-c.y)*v,y:(p.y-c.y)*u-(p.x-c.x)*v});
      const side=local(up.top);
      if(Math.abs(side.x)>10*H||Math.abs(side.y)>10*H)continue;
      const paths=outline.map(r=>r.map(local));
      const limits=(y:number)=>{
        let l=-Infinity,r=Infinity,left=-1,right=-1,inside=false;
        for(let k=0;k<paths.length;k++){
          let a=paths[k][paths[k].length-1];
          for(const b of paths[k]){
            if((a.y>y)!==(b.y>y)){
              const x=a.x+(b.x-a.x)*(y-a.y)/(b.y-a.y);
              if(x<0){
                inside=!inside;
                if(x>l){l=x;left=k;}
              }else if(x<r){r=x;right=k;}
            }
            a=b;
          }
        }
        if(!inside&&l<-H&&r>H&&r-l<22*H&&r-l>5*H&&left!==right)return {l,r,left,right};
      };
      const mid=limits(-H*2.7);
      if(!mid||side.x<mid.l||side.x>mid.r)continue;
      // Score each complete line within the span. Never extend a
      // direction line or a single rail into an overpass.
      const ink=(x:number,y:number)=>gray(c.x+x*u-y*v,c.y+x*v+y*u);
      const edge=(from:number,to:number)=>{
        let best=0,t=0;
        for(let y=from;y<=to;y++){
          let hits=0;
          for(let n=0;n<48;n++){
            const x=mid.l+(mid.r-mid.l)*(n+.5)/48;
            const m=Math.min(ink(x,y-1),ink(x,y),ink(x,y+1));
            if(m<170)hits+=1+Math.max(0,160-m)/320;
          }
          if(hits>best){best=hits;t=y;}
        }
        return {y:t,hits:best};
      };
      const near=edge(-Math.round(H*1.6),-1),far=edge(-H*9,-3*H);
      const s=near.hits+far.hits;
      if(near.hits>=39&&far.hits>=39&&near.y-far.y>2.7*H)points.push({angle,side,mid,near,far,s,limits});
    }
    const match=points.sort((a,b)=>b.s-a.s)[0];
    if(!match)return;
    const {angle,near,far,mid,limits,side}=match;
    const a=limits(near.y),b=limits(far.y);
    if(!a||!b||[a,b].some(t=>t.left!==mid.left||t.right!==mid.right))return;
    for(let n=1;n<9;n++){
      const section=limits(near.y+(far.y-near.y)*n/9);
      if(!section||section.left!==mid.left||section.right!==mid.right||
        Math.abs(section.l-a.l-(b.l-a.l)*n/9)>H||Math.abs(section.r-a.r-(b.r-a.r)*n/9)>H)return;
    }
    const edge=(x:number,y:number)=>offset(c,angle,x,-y);
    const ramp=(run:Part,x:number,y:number)=>{
      const relative=run.angle-angle;
      const d=Math.sin(relative)>0?near.y:far.y;
      const height=(y-d)/Math.sin(relative);
      if(!(height>0&&height<4*H))return;
      const point=(k:number)=>edge(x-(height-k*Math.cos(relative)/Math.sin(relative))*Math.cos(relative)+k*Math.sin(relative),d);
      const left=offset(run.top,run.angle,0,-run.half),right=offset(run.top,run.angle,0,run.half);
      return [point(-run.half),point(run.half),right,left];
    };
    const entry=ramp(first,0,0),exit=ramp(up,side.x,side.y);
    if(!entry||!exit)return;
    return {entry,exit,bridge:[edge(a.l,near.y),edge(a.r,near.y),edge(b.r,far.y),edge(b.l,far.y)],links:[mid.left,mid.right]};
  }
  const normalized=(q:Point[])=>q.map(p=>({x:p.x*100/w,y:p.y*100/h}));
  const corners=(run:Part)=>normalized([offset(run.top,run.angle,0,-run.half),
    offset(run.top,run.angle,0,run.half),offset(run.bottom,run.angle,0,run.half),offset(run.bottom,run.angle,0,-run.half)]);
  function pair(p:typeof drops[number]){
    const q=rises.slice().sort((a,b)=>dist(p,a)-dist(p,b))[0];
    const f=start(p),rise=start(q);
    if(!rise)return;
    // At higher contrast the clipped riser and the zigzag can merge
    // into an apparent extra tread. Retest from the previous full edge.
    const shorter={...rise,steps:rise.steps-1,bottom:offset(rise.bottom,rise.angle,-rise.pitch)};
    const s=rise.steps>6&&!printedBreak(rise)&&printedBreak(shorter)?shorter:rise;
    if(!f||!s||dist(p,q)<3*f.half||dist(p,q)>12*f.half)return;
    const lower=next(f);
    if(!lower||[lower,s].some(r=>Math.abs(r.pitch-f.pitch)>.085*f.pitch||Math.abs(r.half-f.half)>f.half*.25)||
       f.steps+lower.steps>36||s.steps>=Math.min(f.steps,lower.steps))return;
    const span=dist(f.bottom,lower.top);
    if(span<1.6*f.half||span>3.5*f.half)return;
    const landing=gallery(f,s);
    if(!landing)return;
    const upper=corners(f),tail=corners(lower);
    return {q,links:landing.links,bridge:normalized(landing.bridge),whole:{poly:upper,steps:f.steps+lower.steps,
      tail,lowerSteps:lower.steps,entry:normalized(landing.entry)},
      partial:{poly:corners(s),cut:printedBreak(s),steps:s.steps,entry:normalized(landing.exit)}};
  }
  // Opposing notation must identify independent wells with compatible
  // floor-to-floor counts. Never fill in treads above a break line.
  if(drops.some((p,i)=>drops.some((q,j)=>i!==j&&dist(p,q)<80)))return;
  const found:NonNullable<ReturnType<typeof pair>>[]=[];
  for(const p of drops){
    const hit=pair(p);
    if(!hit||found.some(prev=>prev.q===hit.q||prev.whole.steps!==hit.whole.steps||
       prev.partial.steps!==hit.partial.steps||hit.links.every(k=>prev.links.includes(k))))return;
    found.push(hit);
  }
  // Require a connected set of independent links between adjacent wings.
  const reached=new Set(found[0].links);
  for(let i=0;i<found.length;i++)for(const {links} of found){
    if(links.some(k=>reached.has(k)))for(const k of links)reached.add(k);
  }
  if(reached.size!==found.length+1)return;
  return found.map(({whole,partial,bridge})=>({whole,partial,bridge}));
}
