import { compose, type Operators } from './plan-extract-vector';
import { crosses, inside, type SheetPixels } from './plan-extract-raster';
import type { PlanAnalysis, Point, SlabSector } from './plan-intelligence';

type View = {width:number;height:number;transform:number[]};
type Stroke = {a:Point;b:Point;len:number};
type Box = {l:number;r:number;t:number;b:number};
const distance = (a:Point,b:Point) => Math.hypot(a.x-b.x,a.y-b.y);
const corners = ({l,r,t,b}:Box) => [{x:l,y:t},{x:r,y:t},{x:r,y:b},{x:l,y:b}];
const box = (p:Point[]):Box => ({
  l:Math.min(...p.map(a=>a.x)),r:Math.max(...p.map(a=>a.x)),
  t:Math.min(...p.map(a=>a.y)),b:Math.max(...p.map(a=>a.y)),
});

// Recover dashed fall lines and the two small strokes of a possible drain
// symbol. Require actual painted paths, not the rectangular PDF clip.
function linework(view:View,ops:Operators,unit:number){
  const axes:Stroke[][]=[[],[]],runs:Stroke[]=[];
  // Short chains of axis-aligned strokes can outline a recessed floor
  // with a narrow strip at one edge. Record the strip separately, since
  // the drafter may have stopped a side at its near edge.
  const sides:Stroke[]=[],frames:Box[]=[],strips:Stroke[]=[];
  function edge(line:Stroke){
    const {a,b,len}=line;
    if(frames.length>=128)return;
    const prior=sides[sides.length-1];
    if(prior&&Math.abs(prior.len-len)>len*.38)sides.length=0;
    sides.push(line);
    if(sides.length>4)sides.shift();
    if(sides.length<4)return;
    const first=sides[0];
    if(Math.min(distance(first.a,a),distance(first.a,b),distance(first.b,a),distance(first.b,b))>len*.16)return;
    const rect=box(sides.flatMap(s=>[s.a,s.b]));
    const width=rect.r-rect.l,height=rect.b-rect.t;
    const dim=Math.max(width,height);
    if(Math.min(width,height)<dim*.76 || dim>unit*65)return;
    const rim=corners(rect);
    if(!rim.every((p,i)=>{
      const q=rim[(i+1)%4];
      return sides.some(({a,b})=>Math.min(distance(a,p)+distance(b,q),distance(a,q)+distance(b,p))<dim*.13);
    }))return;
    if(!frames.some(r=>Math.abs(r.l-rect.l)+Math.abs(r.t-rect.t)<unit))frames.push(rect);
  }
  let m=view.transform,visible=true,opaque=true,prior:Stroke|undefined,chain:Stroke|undefined,n=0;
  const stack:{m:number[];visible:boolean;opaque:boolean}[]=[];
  function finish(){
    if(n>=3 && chain)runs.push(chain);
    chain=prior=undefined;n=0;
  }
  for(let i=0;i<ops.fnArray.length;i++){
    const op=ops.fnArray[i],args=ops.argsArray[i];
    if(op===10||op===74||op===76){
      if(stack.length>=256)return;
      stack.push({m,visible,opaque});
      if(op===74&&args[0])m=compose(m,args[0] as number[]);
    }else if(op===11||op===75||op===77){
      const state=stack.pop();
      if(!state)return;
      ({m,visible,opaque}=state);
    }else if(op===12)m=compose(m,args as number[]);
    else if(op===58)visible=args[0]!=='#ffffff';
    else if(op===92)visible=false;
    else if(op===9){
      for(const [key,value] of args[0] as [string,number][])if(key==='CA')opaque=value>0;
    }else if(op===91&&visible&&opaque){
      const [paint,paths]=args as [number,ArrayLike<number>[]];
      if(paint!==20||paths.length!==1)continue;
      const path=paths[0];
      if(!path||path.length!==6||path[0]!==0||path[3]!==1)continue;
      const at=(i:number)=>({x:path[i]*m[0]+path[i+1]*m[2]+m[4],y:path[i]*m[1]+path[i+1]*m[3]+m[5]});
      const a=at(1),b=at(4),len=distance(a,b);
      if(len>=unit*14&&len<=unit*65&&Math.min(Math.abs(a.x-b.x),Math.abs(a.y-b.y))<=unit*.3){
        const line={a,b,len};
        if(strips.length<5000)strips.push(line);
        edge(line);
      }
      if(!(len>unit*.65 && len<unit*14)){finish();continue;}
      const line={a,b,len};
      const dx=b.x-a.x,dy=b.y-a.y;
      if(Math.min(Math.abs(dx),Math.abs(dy))<len*.02)axes[Math.abs(dx)>Math.abs(dy)?0:1].push(line);
      if(axes[0].length+axes[1].length>8000||runs.length>2500)return;
      if(chain&&prior){
        const gap=distance(a,prior.b),axis=chain;
        const off=(p:Point)=>Math.abs((p.x-axis.a.x)*(axis.b.y-axis.a.y)-
          (p.y-axis.a.y)*(axis.b.x-axis.a.x))/axis.len;
        if(gap<len*.12||gap>len*1.1||off(a)>.2*len||off(b)>.22*len||
           dx*(prior.b.x-prior.a.x)+dy*(prior.b.y-prior.a.y)<.96*len*prior.len)finish();
      }
      chain=chain?{a:chain.a,b,len:distance(chain.a,b)}:line;
      prior=line;n++;
    }
  }
  finish();
  return {runs,axes,frames,strips};
}

// The central mark can be on a dashed line or at the end of one arm.
function ends(c:Point,reach:number,runs:Stroke[]){
  const points:Point[]=[];
  for(const {a,b,len} of runs){
    if(len<reach*1.7)continue;
    const dx=b.x-a.x,dy=b.y-a.y;
    const u=((c.x-a.x)*dx+(c.y-a.y)*dy)/(len*len);
    const t=Math.max(0,Math.min(1,u));
    if(Math.hypot(c.x-a.x-t*dx,c.y-a.y-t*dy)>reach*.16)continue;
    for(const p of [a,b])if(distance(c,p)>reach*1.6&&!points.some(q=>distance(p,q)<reach*.18))points.push(p);
    if(points.length>4)return [];
  }
  return points;
}

// Slab levels and drainage falls are technical sectors, never room names.
// They are only displayed as optional contours. No pin can be attached.
export function slabSectors(view:View,ops:Operators|undefined,sheet:SheetPixels,
    lines:PlanAnalysis['lines'],zones:Point[][]):SlabSector[]{
  const out:SlabSector[]=[];
  const {width:w,height:h,pixels}=sheet,unit=Math.max(view.width,view.height)/2000;
  if(!ops||ops.fnArray.length>180000||ops.argsArray.length!==ops.fnArray.length||
    !Number.isFinite(unit)||Math.min(view.width,view.height)<=0||Math.min(w,h)<200||
    w*h>4_000_000||w*h!==pixels.length||lines.length>3500||zones.length>160)return out;
  const levels=lines.filter(([,,s])=>/^(?:N(?:LE|PT)?|EL|FFL|NIV)\.?\s*[+-]?\s*\d+[.,]\d+$/i.test(s.trim()));
  const slopes=lines.filter(([,,s])=>/^\d{1,2}(?:[.,]\d+)?\s*%$/.test(s.trim()));
  if(levels.length<3||slopes.length<2)return out;
  const geometry=linework(view,ops,unit);
  if(!geometry||geometry.runs.length<2)return out;
  const {runs,axes}=geometry;
  const project=(p:Point)=>({x:p.x*100/view.width,y:p.y*100/view.height});
  const mid=(s:Stroke)=>({x:(s.a.x+s.b.x)/2,y:(s.a.y+s.b.y)/2});
  const vertical=axes[1].sort((a,b)=>a.a.x-b.a.x);
  const drains:Box[]=[],outlets:Point[]=[];
  let budget=450000;
  function ink(p:Point){
    const x=Math.floor(p.x*w/view.width),y=Math.floor(p.y*h/view.height);
    if(x<1||x>=w-1||y<1||y>=h-1)return false;
    for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
      const v=pixels[(y+i)*w+x+j];
      if(v>>>24 && (v&255)+(v>>>8&255)+(v>>>16&255)<710)return true;
    }
    return false;
  }
  for(const line of axes[0]){
    const c=mid(line),size=line.len;
    if(size<2*unit||size>10*unit)continue;
    let lo=0,hi=vertical.length;
    while(lo<hi){const j=(lo+hi)>>1;if(vertical[j].a.x<c.x-size*.12)lo=j+1;else hi=j;}
    let paired=false;
    for(let j=lo;j<vertical.length&&vertical[j].a.x<c.x+size*.12;j++){
      if(--budget<0)return [];
      const other=vertical[j];
      if(other.len>size*.6&&other.len<size*1.5&&distance(c,mid(other))<size*.09){paired=true;break;}
    }
    if(!paired||!ink(c))continue;
    if(outlets.length<512)outlets.push(c);
    if((budget-=runs.length)<0)return [];
    const pts=ends(c,size,runs);
    if(pts.length<3)continue;
    const r=box(pts),dx=r.r-r.l,dy=r.b-r.t;
    if(Math.min(dx,dy)<size*2||Math.max(dx,dy)>size*23||Math.max(dx,dy)>Math.min(dx,dy)*4)continue;
    const rect=corners(r);
    const missing=rect.filter(p=>!pts.some(q=>distance(q,p)<size*.22));
    if(missing.length!==(4-pts.length))continue;
    if(missing.length){
      if(distance(missing[0],c)>size*.85)continue;
    }else if(Math.hypot((c.x-(r.l+r.r)/2)/dx,(c.y-(r.t+r.b)/2)/dy)>.12)continue;
    const polygon=rect.map(project);
    if(!slopes.some(([x,y])=>inside({x,y},polygon))&&
      (missing.length||!levels.some(([x,y])=>distance(c,{x:x*view.width/100,y:y*view.height/100})<size*8)))continue;
    // A clipped or hidden layer can still contain complete diagonal
    // paths. Look for their ink and every perimeter in the rendered raster.
    if(!pts.every(p=>{
      let hits=0;
      for(let j=1;j<=10;j++)if(ink({x:c.x+(p.x-c.x)*j/11,y:c.y+(p.y-c.y)*j/11}))hits++;
      return hits>=5;
    }))continue;
    if(!rect.every((p,i)=>{
      const q=rect[(i+1)%4];
      let hits=0;
      for(let j=0;j<20;j++)if(ink({x:p.x+(q.x-p.x)*(j+.5)/20,y:p.y+(q.y-p.y)*(j+.5)/20}))hits++;
      return hits>=12;
    }))continue;
    if(drains.some(o=>Math.min(r.r,o.r)>Math.max(r.l,o.l)&&Math.min(r.b,o.b)>Math.max(r.t,o.t)))continue;
    drains.push(r);
    out.push({...project(c),polygon,kind:'slope'});
    if(out.length>=24)break;
  }
  // An independently bounded level next to a drain may be L-shaped.
  // Keep the measured raster contour only when the drain fits its notch.
  const used=drains.map(corners);
  if(drains.length>=2&&out.length<24)for(const polygon of zones){
    if(polygon.length<6||polygon.length>28)continue;
    const marks=levels.filter(([x,y])=>inside({x,y},polygon));
    if(marks.length!==1||slopes.some(([x,y])=>inside({x,y},polygon)))continue;
    const local=polygon.map(({x,y})=>({x:x*view.width/100,y:y*view.height/100})),r=box(local);
    if(used.some(p=>crosses(p,local)||inside(local[0],p)||inside(p[0],local)))continue;
    if(!drains.some(o=>{
      const w=o.r-o.l,h=o.b-o.t;
      if(Math.min(w,h)<Math.max(w,h)*.8||w>(r.r-r.l)*.72||h>(r.b-r.t)*.72)return false;
      const corner=corners(o).find(p=>local.some(q=>distance(p,q)<Math.min(w,h)*.08));
      return corner&&!inside({x:(o.l+o.r)/2,y:(o.t+o.b)/2},local)&&
        Math.min(r.r,o.r)-Math.max(r.l,o.l)>.6*w&&Math.min(r.b,o.b)-Math.max(r.t,o.t)>.35*h;
    }))continue;
    used.push(local);
    const [x,y]=marks[0];
    out.push({x,y,polygon,kind:'level'});
    if(out.length>=24)break;
  }
  // Accept a repeated, visible level detail only on a verified slab.
  // A cross alone could just be a grid intersection or a dimension mark.
  if(drains.length<2||geometry.frames.length<2)return out;
  const details:{r:Box;sector:SlabSector}[]=[];
  for(const r of geometry.frames){
    const size=Math.max(r.r-r.l,r.b-r.t),rim=corners(r);
    const center={x:(r.l+r.r)/2,y:(r.t+r.b)/2};
    if(r.l<=0||r.t<=0||r.r>=view.width||r.b>=view.height||
       !levels.some(([x,y])=>distance(center,{x:x*view.width/100,y:y*view.height/100})<size*1.85))continue;
    if(used.some(p=>crosses(p,rim)||inside(center,p)||inside(p[0],rim)))continue;
    if(!rim.every((p,i)=>{
      const q=rim[(i+1)%4];
      let hits=0;
      for(let j=0;j<20;j++)if(ink({x:p.x+(q.x-p.x)*(j+.5)/20,y:p.y+(q.y-p.y)*(j+.5)/20}))hits++;
      return hits>=17;
    }))continue;
    if(!rim.some((p,i)=>{
      const q=rim[(i+1)%4],horizontal=i%2===0;
      const half={x:(p.x+q.x)/2,y:(p.y+q.y)/2};
      if(!outlets.some(c=>inside(c,rim)&&distance(c,half)<size*.1))return false;
      return geometry.strips.some(s=>{
        const m=mid(s);
        const inset=horizontal?Math.abs(m.y-half.y):Math.abs(m.x-half.x);
        if(inset<size*.05||inset>size*.15||!inside(m,rim))return false;
        const u=horizontal?{x:p.x,y:m.y}:{x:m.x,y:p.y};
        const v=horizontal?{x:q.x,y:m.y}:{x:m.x,y:q.y};
        if(Math.min(distance(s.a,u)+distance(s.b,v),distance(s.a,v)+distance(s.b,u))>=size*.04)return false;
        let hits=0;
        for(let j=1;j<=9;j++)if(ink({x:u.x+(v.x-u.x)*j/10,y:u.y+(v.y-u.y)*j/10}))hits++;
        return hits>=7;
      });
    }))continue;
    used.push(rim);
    details.push({r,sector:{...project(center),polygon:rim.map(project),kind:'level'}});
  }
  // Reserve at most twelve extra local suggestions after the original pass.
  const limit=out.length+12;
  for(const {r,sector} of details){
    if(out.length>=limit)break;
    if(details.some(({r:s})=>r!==s&&Math.abs((s.r-s.l)/(r.r-r.l)-1)<.1&&
       Math.abs((s.b-s.t)/(r.b-r.t)-1)<.1))out.push(sector);
  }
  return out;
}
