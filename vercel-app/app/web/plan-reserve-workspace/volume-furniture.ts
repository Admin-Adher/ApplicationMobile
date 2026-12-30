import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanFeature, Point } from '../../../../lib/copilot/plan-intelligence';
import { insideRoom } from './volume-geometry';
import { fitBedFrames, type BedContext } from './volume-bed-frames';
import { dashedMattress } from './volume-bed-dashes';

type Patch=Point & { area:number; xx:number; xy:number; yy:number };

// Look for enclosed, bright rectangular interiors. Keep second moments so
// that pillow alignment is measured in raster space even on rotated sheets.
function patches(ink:Uint8Array,w:number,h:number,polygons:Point[][],seen:Uint8Array,queue:Int32Array) {
  // Restrict the flood to observed geometry. An artificial crop boundary
  // is never counted as a drawn mattress or pillow edge.
  seen.fill(2);
  let work=0;
  for(const polygon of polygons) {
    const xs=polygon.map(p=>p.x*w/100),ys=polygon.map(p=>p.y*h/100);
    const l=Math.max(1,Math.floor(Math.min(...xs))-3),r=Math.min(w-1,Math.ceil(Math.max(...xs))+3);
    const t=Math.max(1,Math.floor(Math.min(...ys))-3),b=Math.min(h-1,Math.ceil(Math.max(...ys))+3);
    work+=(r-l)*(b-t);
    if(work>ink.length*5)return [];
    for(let y=t;y<b;y++) seen.set(ink.subarray(y*w+l,y*w+r),y*w+l);
  }
  const patches:Patch[]=[];
  const max=Math.min(4900,Math.max(w,h)**2*.0012);
  function visit(k:number) {
    if (!seen[k]) {seen[k]=1;queue[tail++]=k;}
    else if(seen[k]===2) border=true;
  }
  let tail=0,border=false;
  for(let k=0;k<seen.length;k++){
    // Each closed patch has a top-left seed with ink immediately above
    // and to the left. Do not flood the blank sheet just to find it.
    if(seen[k] || !ink[k-w] || !ink[k-1])continue;
    tail=0;visit(k);
    border=false;
    for(let i=0;i<tail;i++){
      const n=queue[i];
      visit(n-1);visit(n+1);visit(n-w);visit(n+w);
    }
    if(border||tail<24||tail>max)continue;
    let x=0,y=0,xx=0,xy=0,yy=0;
    for(let i=0;i<tail;i++){
      const u=queue[i]%w,v=Math.floor(queue[i]/w);
      x+=u;y+=v;xx+=u*u;xy+=u*v;yy+=v*v;
    }
    x/=tail;y/=tail;
    xx=xx/tail-x*x;xy=xy/tail-x*y;yy=yy/tail-y*y;
    const spread=Math.hypot(xx-yy,2*xy);
    const aspect=(xx+yy+spread)/Math.max(.01,xx+yy-spread);
    if(aspect<1.6 || aspect>8)continue;
    // A filled rectangle has area = 12 * sqrt(det(covariance)).
    if(12*Math.sqrt(xx*yy-xy*xy)>tail*1.12)continue;
    patches.push({x:x+.5,y:y+.5,xx,xy,yy,area:tail});
    if(patches.length>1600)return [];
  }
  return patches;
}

// A mattress is not just a rectangle. Require two independently enclosed
// pillows, matching side lines and foot, an oblique blanket fold beside the
// pillows and a clear central fabric panel. No semantic labels or templates.
export function traceBeds(raster:SheetPixels,rooms:PlanFeature[],footprints?:Point[][]):Point[][];
export function traceBeds(raster:SheetPixels,rooms:PlanFeature[],footprints:Point[][],context:BedContext):ReturnType<typeof fitBedFrames>;
export function traceBeds(raster:SheetPixels,rooms:PlanFeature[],footprints:Point[][]=[],context?:BedContext) {
  const frames:Point[][]|undefined=context?[]:undefined;
  const beds=detectBeds(raster,rooms,footprints,frames);
  return context&&frames?fitBedFrames(beds,frames,context):beds;
}

function detectBeds(raster:SheetPixels,rooms:PlanFeature[],footprints:Point[][],frames?:Point[][]):Point[][] {
  const {pixels,width:w,height:h}=raster;
  const polygons=rooms.filter(room=>room.kind==='room'&&!room.axis && room.polygon && room.polygon.length>=3 &&
    room.polygon.length<=512 && room.polygon.every(p=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100))
    .map(room=>room.polygon!);
  if(!polygons.length || polygons.length>600 || !Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<32||h<32||
    w*h>4_000_000||w*h!==pixels.length)return [];
  // On skewed drawings some fully enclosed slabs lack a usable room.
  // Search inside their bounds, but never let a box stand in for the slab.
  const rings=footprints.length<=64 && footprints.reduce((n,r)=>n+r.length,0)<=4096 &&
    footprints.every(r=>r.length>=3&&r.every(p=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100)) ? footprints : [];
  const areas=rings.length?rings:polygons;
  const ink=new Uint8Array(pixels.length),tone=new Uint8Array(pixels.length);
  const seen=new Uint8Array(pixels.length),queue=new Int32Array(pixels.length);
  for(let i=0;i<ink.length;i++){
    const c=pixels[i];
    tone[i]=Math.round(((c&255)+(c>>>8&255)+(c>>>16&255))/3);
    ink[i]=Number(tone[i]<=226);
  }
  const accepted:Point[][]=[];
  const budget={remaining:2200,frames:64,dashed:240};
  const scan=(mask:Uint8Array)=>matchBeds(patches(mask,w,h,areas,seen,queue),
    w,h,ink,tone,polygons,rings,accepted,budget,frames);
  scan(ink);
  // A black dashed axis can split two pale pillows. Allow an independent
  // second segmentation across thin dark strokes flanked by clear paper.
  // Validate the fold, four mattress edges and interior on the original ink.
  const cleaned=ink.slice();
  let changed=false;
  for(let y=3;y<h-3;y++)for(let i=y*w+3;i<(y+1)*w-3;i++) {
    if(seen[i]===2)continue;
    if(!ink[i]){
      // Repair a single skipped sample only on a sustained straight edge.
      if(ink[i-2]&&ink[i-1]&&ink[i+1]&&ink[i+2] ||
        ink[i-2*w]&&ink[i-w]&&ink[i+w]&&ink[i+2*w]){
        cleaned[i]=1;
        changed=true;
      }
      continue;
    }
    if(tone[i]>120)continue;
    for(const step of [1,w]){
      const along=step===w?1:w;
      if(tone[i-along]>135 && tone[i+along]>135)continue;
      let a=i-step,b=i+step;
      if(tone[a]<=120)a-=step;
      if(tone[b]<=120)b+=step;
      if(ink[a])a-=step;
      if(ink[b])b+=step;
      if(b-a<=4*step&&!ink[a]&&!ink[b]){
        changed=true;
        for(let j=a+step;j<b;j+=step)cleaned[j]=0;
        break;
      }
    }
  }
  if(changed&&budget.remaining>0)scan(cleaned);
  return accepted;
}

function matchBeds(pool:Patch[],w:number,h:number,ink:Uint8Array,tone:Uint8Array,polygons:Point[][],
  rings:Point[][],accepted:Point[][],budget:{remaining:number;frames:number;dashed:number},frames?:Point[][]){
  const insideSlab=(p:Point)=>rings.reduce((odd,r)=>odd!==insideRoom(p,r),false);
  const pct=(x:number,y:number)=>({x:x*100/w,y:y*100/h});
  const found:{a:Patch;b:Patch;corners:Point[];frame:boolean}[]=[];
  for(let i=0;i<pool.length;i++)for(let j=i+1;j<pool.length;j++){
    const a=pool[i],b=pool[j];
    if(Math.min(a.area,b.area)<.76*Math.max(a.area,b.area))continue;
    const x=b.x-a.x,y=b.y-a.y,d2=x*x+y*y;
    if(d2<64||d2>Math.min(a.area,b.area)*5.6||d2<Math.max(a.area,b.area)*1.76)continue;
    const d=Math.sqrt(d2);
    function aligned(p:Patch) {
      const along=(x*x*p.xx+2*x*y*p.xy+y*y*p.yy)/d2;
      const across=p.xx+p.yy-along;
      const tilt=Math.abs(x*y*(p.yy-p.xx)+(x*x-y*y)*p.xy)/d2;
      return along>1.55*across && tilt<along*.15 && along*12<d2*.93 && along*12>d2*.33;
    }
    if(!aligned(a)||!aligned(b))continue;
    if(--budget.remaining<0)return;
    const cx=(a.x+b.x)/2,cy=(a.y+b.y)/2;
    const center=pct(cx,cy);
    const eligible=polygons.filter(poly=>insideRoom(center,poly));
    // At a larger drawing scale dark mattress borders can be classified as
    // three walls around a hole. Keep this hypothesis separate from beds:
    // it must also pass the wall, ring and surrounding floor checks.
    const depth=eligible.length?1:rings.reduce((n,r)=>n+Number(insideRoom(center,r)),0);
    const frame=depth===2;
    if(depth%2===0&&(!frame||!frames||d<28||d>95||
      Math.min(a.area,b.area)<.90*Math.max(a.area,b.area)||--budget.frames<0))continue;
    for(const dir of [-1,1]){
      const ax=x*dir,ay=y*dir;
      // u advances toward the foot, v goes from left to right at the head.
      const point=(u:number,v:number)=>pct(cx+v*ax-u*ay,cy+v*ay+u*ax);
      const marked=(u:number,v:number)=>{
        const col=Math.floor(cx+v*ax-u*ay),row=Math.floor(cy+v*ay+u*ax);
        return col>=0&&col<w&&row>=0&&row<h ? ink[row*w+col] : 0;
      };
      function line(u:number,v:number,s:number,t:number) {
        const samples=Math.ceil(d*Math.hypot(s-u,t-v));
        let score=0;
        for(let k=0;k<samples;k++){
          const r=(k+.5)/samples;
          const p=u+(s-u)*r,q=v+(t-v)*r;
          const du=-(t-v)*.68/samples,dv=(s-u)*.68/samples;
          if(marked(p,q)||marked(p+du,q+dv)||marked(p-du,q-dv))score++;
        }
        return score/samples;
      }
      function peak(start:number,end:number,support:(n:number)=>number,min:number) {
        let best:number|undefined;
        for(let v=start;v<=end;v+=.7/d) {
          const value=support(v);
          if(value>min){best=v;min=value;}
        }
        return best;
      }
      const dashed=!frame&&rings.length&&d>=12&&d<=42&&budget.dashed-- > 0?dashedMattress(d,line,(u,v)=>{
        const col=Math.floor(cx+v*ax-u*ay),row=Math.floor(cy+v*ay+u*ax);
        return col>=0&&col<w&&row>=0&&row<h&&tone[row*w+col]<118;
      }):undefined;
      const foot=dashed?.foot??peak(frame?1.76:1.95,frame?2.16:3.35,u=>line(u,-.91,u,.91),frame ? .94 : .86);
      if(!foot)continue;
      const left=dashed?.left??peak(.90,1.31,v=>line(.12,-v,foot,-v),.69);
      const right=dashed?.right??peak(.90,1.31,v=>line(.12,v,foot,v),.69);
      if(!left||!right||Math.abs(left-right)>.28)continue;
      const head=dashed?.head??peak(.26,.64,u=>line(-u,-.9,-u,.9),.51);
      if(!head || (foot+head)/(left+right)<.96 || (foot+head)/(left+right)>1.72)continue;
      if(frame&&(Math.abs(left-right)>.08||head>.39||
          line(.12,-left,foot,-left)<.94||line(.12,right,foot,right)<.94||line(-head,-.9,-head,.9)<.86))continue;
      // A room label may overlap the side of a bed. Keep the centre
      // clear if the overall panel contains more than a single grid line.
      let inner=0,core=0;
      for(let u=.99;u<foot-.09;u+=1/d)for(let v=-.80;v<=.80;v+=1/d){
        const hit=marked(u,v);
        inner+=hit;
        if(Math.abs(v)<.39)core+=hit;
      }
      const area=d2*(foot-1.08)*1.6;
      if(inner>.16*area || ((frame||dashed)?core>.10*area:inner>.1*area && core>.03*area))continue;
      let fold=!!dashed;
      for(const side of [-1,1]) {
        if(frame){
          // A shallow oblique fold separates two pillow tops from the
          // blanket. A straight cupboard shelf must not score as a fold.
          for(let near=.19;near<=.31&&!fold;near+=.015)for(let drift=.15;drift<=.29;drift+=.015){
            if(line(near,.77*side,near+drift,-.68*side)>.89 &&
              line(near+.15,.77*side,near+drift+.15,-.68*side)<.15 &&
              line(near,-.68*side,near+drift,.77*side)<.55){fold=true;break;}
          }
          continue;
        }
        for(let near=.27;near<=.52&&!fold;near+=.055) for(let drift=.30;drift<=.60;drift+=.06) {
          if(line(near,.77*side,near+drift,-.68*side)>.81 &&
            line(near+.19,.77*side,near+drift+.19,-.68*side)<.25){fold=true;break;}
        }
      }
      if(!fold)continue;
      const samples=[[0,-.7],[0,.7],[foot-.08,-left+.1],[foot-.08,right-.1],[foot/2,0]];
      if(!frame && ((eligible.length && !eligible.some(poly=>samples.every(([u,v])=>insideRoom(point(u,v),poly)))) ||
        (rings.length && !samples.every(([u,v])=>insideSlab(point(u,v))))))continue;
      const corners=[point(-head,-left),point(-head,right),point(foot,right),point(foot,-left)];
      if(corners.every(p=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100))found.push({a,b,corners,frame});
    }
  }
  for(const hit of found){
    if(found.some(other=>other!==hit && other.frame===hit.frame &&
      (hit.a===other.a||hit.a===other.b||hit.b===other.a||hit.b===other.b)))continue;
    const [a,,c]=hit.corners;
    const center={x:(a.x+c.x)/2,y:(a.y+c.y)/2};
    const target=hit.frame?frames:accepted;
    if(target&&!target.some(r=>insideRoom(center,r)))target.push(hit.corners);
  }
}
