import type { Point } from './plan-intelligence';
import type { Fixture, Wall } from './plan-fixtures';
import { contour, crosses, inside, type SheetPixels } from './plan-extract-raster';

type Pass = 'vector' | 'dark' | 'smooth' | 'faint';
type View = {width:number;height:number;transform:number[]};

function directions(lines:Wall[]){
 const count=new Map<number,number>();
 for(const {a,b} of lines){
   const angle=Math.atan2(b.y-a.y,b.x-a.x)*180/Math.PI;
   const bin=Math.round((angle-90*Math.round(angle/90))*4);
   const length=Math.hypot(b.x-a.x,b.y-a.y);
   if(Math.abs(bin)<4||length<.5)continue;
   count.set(bin,(count.get(bin)||0)+Math.min(length,8));
 }
 const axes=[0];
 for(const [bin,n]of [...count].sort((a,b)=>b[1]-a[1])){
   if(n<50||axes.length>=3)break;
   const rad=bin*Math.PI/720;
   if(axes.every(r=>Math.abs(r-rad)>.03))axes.push(rad);
 }
 return axes;
}

// Coherent wall edges make peaks in a projection profile. Sample both
// directions, so a sheet with no text, arcs or vectors can still be aligned.
// The score is the sum of squared bin populations, updated incrementally.
export function scanAxes(gray:Uint8Array,w:number,h:number,oblique=false) {
  const x:number[]=[],y:number[]=[];
  const step=Math.max(2,Math.round(Math.max(w,h)/(oblique?330:250)));
  function sloped(k:number,dx:number,dy:number){
    const edge=(i:number)=>gray[i-dx]>160 && gray[i]<145 && gray[i+dx]<190;
    if(edge(k+8*dy)&&edge(k-8*dy))return false;
    for(const delta of [-8*dy,8*dy]){
      let hit=false;
      for(let j=-8;j<=8;j++)if(edge(k+delta+j*dx)){hit=true;break;}
      if(!hit)return false;
    }
    return true;
  }
  for(let j=0;j<h;j+=step)for(let i=1;i+1<w;i++){
    const k=j*w+i;
    if(gray[k-1]>190 && gray[k]<120 && gray[k+1]<180 && (!oblique || (i>9&&j>9&&i+10<w&&j+10<h&&sloped(k,1,w)))){x.push(i);y.push(j);}
    if(x.length>14000)return [0];
  }
  for(let i=0;i<w;i+=step)for(let j=1;j+1<h;j++){
    const k=j*w+i;
    if(gray[k-w]>190 && gray[k]<120 && gray[k+w]<180 && (!oblique || (i>9&&j>9&&i+10<w&&j+10<h&&sloped(k,w,1)))){x.push(-j);y.push(i);}
    if(x.length>14000)return [0];
  }
  const axes=[0];
  if(x.length<90)return axes;
  const bins=new Uint16Array(2*(w+h)+1),scores:number[]=[];
  for(let b=-180;b<=180;b++) {
    const u=Math.cos(b*Math.PI/720),v=Math.sin(b*Math.PI/720);
    let score=0; bins.fill(0);
    for(let i=0;i<x.length;i++){
      const index=Math.round(u*x[i]+v*y[i])+w+h;
      score+=1+2*bins[index]++;
    }
    scores.push(score);
  }
  const peaks:number[]=[];
  for(let i=7;i+7<scores.length;i++) {
    if(Math.abs(i-180)<5 || scores[i]<scores[i-1] || scores[i]<scores[i+1])continue;
    // A peak close to horizontal would otherwise be compared with the
    // horizontal title block/grid itself. Sample the outside flank instead.
    const flank=Math.abs(i-180)<12?2*scores[i+7*Math.sign(i-180)]:scores[i-7]+scores[i+7];
    if(scores[i]>(oblique ? .56 : .58)*flank && scores[i]>(oblique?2.1:2.5)*x.length)peaks.push(i);
  }
  for(const i of peaks.sort((a,b)=>scores[b]-scores[a])){
    const rad=(i-180)*Math.PI/720;
    if(axes.every(r=>Math.abs(r-rad)>.03))axes.push(rad);
    if(axes.length===(oblique?5:3))break;
  }
  return axes;
}

// A small binomial kernel keeps continuous dark partitions and reduces
// the weight of single-pixel dimension marks. The evidence check still
// requires visible ink in the untouched image.
export function smooth(src:Uint8Array,w:number,h:number){
  const out=src.slice();
  for(let y=1;y+1<h;y++)for(let i=y*w+1;i<(y+1)*w-1;i++){
    const sides=src[i-1]+src[i+1]+src[i-w]+src[i+w];
    const corners=src[i-w-1]+src[i-w+1]+src[i+w-1]+src[i+w+1];
    out[i]=(4*src[i]+2*sides+corners)>>4;
  }
  return out;
}

export function frame(input:Uint8Array,w:number,h:number,rad:number,vector:boolean) {
  const u=Math.cos(rad),v=Math.sin(rad),x0=w/2-u*w/2+v*h/2,y0=h/2-v*w/2-u*h/2;
  const gray=rad&&!vector?new Uint8Array(w*h):input;
  if(rad&&!vector)for(let j=0;j<h;j++) {
    let x=x0+(u-v)/2-v*j, y=y0+(u+v)/2+u*j;
    for(let i=0;i<w;i++,x+=u,y+=v) {
      gray[j*w+i]=x>=0 && y>=0 && x<w && y<h?input[(y|0)*w+(x|0)]:255;
    }
  }

  const project=(p:Point)=>{
    const x=p.x*w/100,y=p.y*h/100;
    return {x:Math.round((x0+u*x-v*y)*100000/w)/1000,y:Math.round((y0+v*x+u*y)*100000/h)/1000};
  };
  const align=(p:Point)=>{
    const x=p.x*w/100-x0,y=p.y*h/100-y0;
    return {x:u*x+v*y,y:-v*x+u*y};
  };
  return {gray,align,project};
}

export function walls(sheet:SheetPixels,gray:Uint8Array,fixtures:Fixture[],align:(p:Point)=>Point,vector:boolean,cut:number,minRun=.005,join=.013,plain=false){
  const {width:w,height:h}=sheet,extent=Math.max(w,h);
  const mask=new Uint8Array(w*h);
  const stroke=Math.max(6,Math.round(extent*minRun)),width=Math.max(4,Math.round(extent*.004));
  const gap=Math.max(3,Math.round(extent*join));
  function runs(rows:number,cols:number,dy:number,dx:number) {
    for(let row=0;row<rows;row++){
      const offset=row*dy;
      let previous=0,start=0;
      // Every qualifying run must contain the sample at start+stroke-1
      // or begin strictly after it. Skip a whole light block in one step.
      while(start+stroke<=cols){
        const probe=start+stroke-1;
        start=probe+1;
        if(gray[offset+probe*dx]>=cut)continue;
        let left=probe,right=probe+1;
        while(left>probe-stroke+1 && gray[offset+(left-1)*dx]<cut)left--;
        while(right<cols && gray[offset+right*dx]<cut)right++;
        start=right+1;
        const length=right-left;
        if(length<stroke)continue;
        let supported=plain || (vector && gray[offset+((left+right)>>1)*dx]<100);
        if(!supported){
          let strong=0;
          for(let i=left;i<right;i++){
            const k=offset+i*dx;
            if(gray[k]<145 && ((row>0&&gray[k-dy]<170)||(row+1<rows&&gray[k+dy]<170))
                && ++strong>=length*.5){supported=true;break;}
          }
        }
        if(!supported)for(let d=-Math.min(width,row);d<=Math.min(width,rows-1-row);d++){
          if(Math.abs(d)<2)continue;
          let count=0;
          for(let i=left;i<right;i++)if(gray[offset+i*dx+d*dy]<cut-7)count++;
          if(count>=length*.56){supported=true;break;}
        }
        if(!supported)continue;
        const from=previous && left-previous<=gap?previous:Math.max(0,left-1);
        for(let i=from;i<Math.min(cols,right+1);i++)mask[offset+i*dx]=1;
        previous=right;
      }
    }
  }
  runs(h,w,w,1);
  runs(w,h,1,w);
  for(const {hinge,edge} of fixtures){
    if(!hinge||!edge)continue;
    const a=align(hinge),b=align(edge);
    const dx=Math.abs(a.x-b.x),dy=Math.abs(a.y-b.y);
    if(Math.min(dx,dy)>1.5 || Math.max(dx,dy)>extent*.1)continue;
    for(let y=Math.max(0,Math.floor(Math.min(a.y,b.y))-2);y<Math.min(h,Math.ceil(Math.max(a.y,b.y))+2);y++){
      for(let x=Math.max(0,Math.floor(Math.min(a.x,b.x))-2);x<Math.min(w,Math.ceil(Math.max(a.x,b.x))+2);x++)mask[y*w+x]=1;
    }
  }
  return mask;
}

// Record horizontal spans rather than individual pixels. Discard open
// regions and stop tracing on budget exhaustion; never box a partial fill.
export function fillSpans(mask:Uint8Array,w:number,seed:number,runs:Int32Array) {
  let first=seed,n=0,area=0,closed=true,x0=w,x1=0,y0=mask.length,y1=0;
  const span=(k:number)=>{
    const row=k-k%w;
    let left=k,right=k+1;
    while(left>row && !mask[left-1])left--;
    while(right<row+w && !mask[right])right++;
    mask.fill(2,left,right);
    runs[n++]=left;runs[n++]=right;
    area+=right-left;
    first=Math.min(first,left);
    x0=Math.min(x0,left-row);x1=Math.max(x1,right-row);
    y0=Math.min(y0,row);y1=Math.max(y1,row);
    if(left===row||right===row+w||!row||row+w===mask.length)closed=false;
    return right;
  }
  span(seed);
  for(let i=0;i<n;i+=2){
    for(let d=-w;d<=w;d+=2*w){
      let k=runs[i]+d;
      const end=runs[i+1]+d;
      if(k<0||end>mask.length)continue;
      while(k<end){
        if(!mask[k]){
          if(n>=runs.length)return {closed:false,n,first,area,a:0,b:0};
          k=span(k);
        }else{
          if(mask[k]===3)closed=false;
          k++;
        }
      }
    }
  }
  return {first,n,closed,area,a:x1-x0,b:(y1-y0)/w+1};
}


// Require actual ink along the perimeter. Hidden CAD layers or clipped
// paths may contribute vectors but cannot supply an outline on their own.
// Without an interior clue, also require independent wall faces on all sides.
function evidence(sheet:SheetPixels,gray:Uint8Array,project:(p:Point)=>Point,
    poly:Point[],zone:Point[],fixtures:Fixture[],lines:[number,number,string][],area:number,pass:Pass,raw:Uint8Array) {
  const {width:w,height:h,pixels}=sheet,reach=Math.max(4,Math.round(Math.max(w,h)*.004));
  const minX=Math.min(...zone.map(p=>p.x)),maxX=Math.max(...zone.map(p=>p.x));
  const minY=Math.min(...zone.map(p=>p.y)),maxY=Math.max(...zone.map(p=>p.y));
  let letters=0,count=0;
  for(const [x,y,text] of lines){
    if(x<minX||x>maxX||y<minY||y>maxY||!inside({x,y},zone))continue;
    if(/^(?:LEGEND|LEYENDA|LÉGENDE|NOTES?|NOTAS?|REVISION|DESSIN|ÉCHELLE|ESCALA|DATE|PROJECT|PROYECTO|DRAWING|TITRE)\b/i.test(text) ||
       (letters+=text.length)>90 || ++count>10)return;
  }
  const clue=fixtures.some(f=>f.kind==='door'?zone.some((p,i)=>{
    const q=zone[(i+1)%zone.length],dx=(q.x-p.x)*w/100,dy=(q.y-p.y)*h/100;
    const x=(f.x-p.x)*w/100,y=(f.y-p.y)*h/100;
    const a=Math.max(0,Math.min(1,(x*dx+y*dy)/(dx*dx+dy*dy)));
    return Math.hypot(x-a*dx,y-a*dy)<=reach;
  }):inside(f,zone));
  if(!clue && (area>w*h*.07||area<w*h*.0011||minX<2||maxX>98||minY<2||maxY>98))return;
  // Small marks on the page margins are usually drawing keys or stamps.
  if(pass!=='vector' && !clue && area<w*h*.004 && (maxX<11||minX>89||maxY<11||minY>89))return;
  let length=0,rawPairs=0,painted=0,paired=0,heavyPairs=0,doubleSides=0,samples=0,visible=0;
  for(let i=0;i<poly.length;i++) {
    const a=poly[i],b=poly[(i+1)%poly.length];
    const x0=a.x*w/100,y0=a.y*h/100;
    const dx=Math.round((b.x-a.x)*w/100),dy=Math.round((b.y-a.y)*h/100);
    const l=Math.abs(dx)+Math.abs(dy);
    const u=Math.sign(dx),v=Math.sign(dy),d=v-u*w;
    if(!l)return;
    let double=0;
    for(let j=0;j<l;j++){
      const x=Math.floor(x0+(j+.5)*u+v*.5),y=Math.floor(y0+(j+.5)*v-u*.5);
      const offset=x+y*w;
      let first=-1,last=-1,start=-1,stop=-1;
      for(let t=0;t<=reach;t++){
        if(pass==='smooth' && raw[offset+t*d]<205){if(start<0)start=t;stop=t;}
        if(gray[offset+t*d]<205){
          if(first===-1)first=t;
          last=t;
        }
      }
      if(stop-start>=2)rawPairs++;
      length++;
      if(first>=0&&first<=2){
        painted++;
        if(last-first>=2){
          paired++;double++;
          if(pass==='vector' && (gray[offset+first*d]<100||gray[offset+last*d]<100))heavyPairs++;
        }
      }
      if(j%4!==0)continue;
      samples++;
      const p=project({x:x*100/w,y:y*100/h}),at=Math.round(p.y*h/100)*w+Math.round(p.x*w/100);
      for(let r=-1;r<=1;r++){
        let ink=false;
        for(let c=-1;c<=1;c++){
          const pixel=pixels[at+r*w+c];
          if(pixel!==undefined && (pixel&255)+((pixel>>>8)&255)+((pixel>>>16)&255)<645)ink=true;
        }
        if(ink){visible++;break;}
      }
    }
    if(l>=reach && double>l*.4)doubleSides|=1<<(u>0?0:v>0?1:u<0?2:3);
  }
  if(visible<samples*.62 || painted<length*.70)return;
  if(clue)return 3;
  // Smoothing can make a single dark rule look like a pair. Check
  // independent support in the unsmoothed image along half the boundary.
  if(pass==='smooth' && rawPairs<length*.5)return;
  // Small shapes in the raw scan can be furniture or hatchwork.
  const threshold=pass==='dark' && area<w*h*.004 ? .89 : .85;
  if(doubleSides===15 && paired>=length*threshold){
    // Repeated bays can resemble schedule cells. Preserve a highly
    // visible double outline with both heavy and fine stroke pairs.
    if(visible>=samples*.9 && heavyPairs>=paired*.25 && heavyPairs<=paired*.75)return 2;
    return 1;
  }
}


// Run locally on the displayed raster. A vector path only votes for a
// wall if it is heavy or paired. Scans use the same test on dark runs.
// Raster components are bounded, traced and reprojected, never replaced
// with their bounding rectangles. No drawing or measurements are changed.
export function roomEnclosures(sheet:SheetPixels,view:View,segments:Wall[],
    lines:[number,number,string][],fixtures:Fixture[]=[]):Point[][]{
  const {width:w,height:h,pixels}=sheet,extent=Math.max(w,h);
  if(!Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<32 ||
      w*h>4_000_000||extent>8192||pixels.length!==w*h||
      !(view.width>0&&view.height>0)||segments.length>20000||
      fixtures.length>512||lines.length>3500)return [];
  const queue=new Int32Array(65536),input=new Uint8Array(w*h);
  const vector=segments.length>=12 && segments.length<20000;
  if(!vector)for(let i=0;i<input.length;i++){
    const px=pixels[i];
    input[i]=((px&255)+((px>>>8)&255)+((px>>>16)&255))/3;
  }
  // Allow tight clearances only around detected sanitary fixtures.
  const sanitary=fixtures.filter(f=>f.kind==='wc' || f.kind==='bath');
  const step=Math.max(3,Math.round(extent*.008));
  const zones:{zone:Point[];score:number;x:number;y:number;a:number;b:number;pass:Pass}[]=[];
  const axes=vector?directions(segments.filter(t=>t.weight>.03)):scanAxes(input,w,h);
  let budget=400;
  for(const rad of axes){
    const {gray,align,project}=frame(input,w,h,rad,vector);
    if(vector){
      gray.fill(255);
      for(const {a,b,weight} of segments){
        const p=align({x:a.x,y:a.y*view.width/view.height}),q=align({x:b.x,y:b.y*view.width/view.height});
        const dx=Math.abs(p.x-q.x),dy=Math.abs(p.y-q.y);
        if(Math.min(dx,dy)>1.3||Math.max(dx,dy)<3)continue;
        const value=weight>.03?60:180;
        if(dx>dy){
          const j=Math.floor((p.y+q.y)/2);
          if(!(j>=0&&j<h))continue;
          for(let i=Math.max(0,Math.floor(Math.min(p.x,q.x)));i<Math.min(w,Math.ceil(Math.max(p.x,q.x)));i++)
            gray[j*w+i]=Math.min(gray[j*w+i],value);
        }else{
          const i=Math.floor((p.x+q.x)/2);
          if(!(i>=0&&i<w))continue;
          for(let j=Math.max(0,Math.floor(Math.min(p.y,q.y)));j<Math.min(h,Math.ceil(Math.max(p.y,q.y)));j++)
            gray[j*w+i]=Math.min(gray[j*w+i],value);
        }
      }
    }
    // Bound the cost to two passes on rotated axes. A third, more
    // permissive pass on the native raster recovers faint partitions of
    // larger rooms. It must not turn small dimension boxes into rooms.
    const passes:Pass[]=vector?['vector']:rad?['dark','smooth']:['dark','smooth','faint'];
    for(const pass of passes){
      const values=pass==='smooth'?smooth(gray,w,h):gray;
      const cut=pass==='dark'?170:pass==='smooth'?140:205;
      const mask=walls(sheet,values,fixtures,align,vector,cut);
      for(let y=step;y<h;y+=step)for(let x=step;x<w;x+=step){
        const seed=y*w+x;
        if(mask[seed]!==0)continue;
        const {first,n,closed,a,b,area}=fillSpans(mask,w,seed,queue);
        const compact=area<w*h*.0005 || Math.min(a,b)<=step*1.35;
        if(closed && area<w*h*.2 && area>=w*h*(pass==='faint' ? .004 : .00012) && (!compact || sanitary.length) && area>=a*b*.62 &&
           Math.min(a,b)>Math.max(step*.75,Math.max(a,b)*.2)){
          if(--budget<0)return [];
          const poly=contour(sheet,mask,first);
          if(poly && poly.length<=32 && !crosses(poly,poly)){
            const zone=poly.map(project);
            if((!compact || sanitary.some(f=>area>1.5*(f.size*w/100)**2 && inside(f,zone))) && zone.every(p=>p.x>0&&p.x<100&&p.y>0&&p.y<100)){
              const score=evidence(sheet,values,project,poly,zone,fixtures,lines,area,pass,gray);
              if(score)zones.push({zone,score,pass,x:first%w,y:Math.floor(first/w),a,b});
            }
          }
        }
        for(let i=0;i<n;i+=2)mask.fill(3,queue[i],queue[i+1]);
      }
    }
  }
  // Suppress repeated adjacent cells in schedules and legends. Count them
  // separately per pass so a two-room layout does not appear four times.
  const picks=zones.filter(r=>{
    if(r.score===3)return true;
    const adjacent=zones.filter(t=>t.score<3 && t.pass===r.pass &&
      Math.abs(t.a-r.a)<4 && Math.abs(t.b-r.b)<4 &&
      ((Math.abs(t.x-r.x)<4 && Math.abs(t.y-r.y)<r.b*2.7) ||
       (Math.abs(t.y-r.y)<4 && Math.abs(t.x-r.x)<r.a*2.7)));
    // A row of plain rectangles still looks like a table, even when
    // different pen weights are used for its rows and columns.
    return adjacent.length<3 || (r.score===2 && adjacent.some(t=>t.score===2 && t.zone.length>4));
  }).sort((a,b)=>Number(b.score===3)-Number(a.score===3) || (vector?0:a.a*a.b-b.a*b.b));
  // Prefer separate smaller cells to an overlapping merged region.
  // Never deduplicate vector evidence by a centroid (it may be concave).
  const out:Point[][]=[],centers:Point[]=[];
  for(const {zone} of picks){
    if(!vector){
      const m=zone.reduce((c,p)=>({x:c.x+p.x/zone.length,y:c.y+p.y/zone.length}),{x:0,y:0});
      if(!inside(m,zone)||out.some((q,i)=>inside(m,q)||inside(centers[i],zone)))continue;
      centers.push(m);
    }
    out.push(zone);
    if(out.length>=100)break;
  }
  return out;
}
