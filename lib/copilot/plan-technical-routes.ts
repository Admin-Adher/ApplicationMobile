import type { PlanFeature,Point } from './plan-intelligence';
import type { SheetPixels } from './plan-extract-raster';
import { compose,type Operators } from './plan-extract-vector';

type View={width:number;height:number;transform:number[]};
type Rail={vertical:boolean;at:number;lo:number;hi:number;pen:number};
type Run={a:Rail;b:Rail;lo:number;hi:number};
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const axis=(p:Point,vertical:boolean)=>vertical?p.y:p.x;
const point=(vertical:boolean,t:number,d:number)=>vertical?{x:d,y:t}:{x:t,y:d};
const center=(r:Run)=>(r.a.at+r.b.at)/2;

// Read only actual painted straight strokes. Triangular leaders must share
// their tip with the thin shaft immediately following the triangle.
function drawing(view:View,ops:Operators){
  const rails:Rail[]=[],arrows:{tip:Point;tail:Point;size:number}[]=[];
  const extent=Math.max(view.width,view.height);
  let m=view.transform,visible=true,opaque=true,width=1,dash=false;
  const stack:{m:number[];visible:boolean;opaque:boolean;width:number;dash:boolean}[]=[];
  let arrow:{tip:Point;base:Point;size:number;index:number}|undefined;
  for(let i=0;i<ops.fnArray.length;i++){
    const op=ops.fnArray[i],args=ops.argsArray[i];
    if(op===10||op===74||op===76){
      if(stack.length>=256)return;
      stack.push({m,visible,opaque,width,dash});
      if(op===74&&args[0])m=compose(m,args[0] as number[]);
    }else if(op===11||op===75||op===77){
      const s=stack.pop();if(s)({m,visible,opaque,width,dash}=s);
    }else if(op===12)m=compose(m,args as number[]);
    else if(op===2)width=Number(args[0]);
    else if(op===6)dash=!!(args[0] as number[])?.length;
    else if(op===58)visible=!/^#[a-f\d]{6}$/i.test(String(args[0]))||[1,3,5].some(j=>parseInt(String(args[0]).slice(j,j+2),16)<120);
    else if(op===92)visible=false;
    else if(op===9){
      for(const [key,value]of args[0] as [string,number][])if(key==='CA')opaque=value>=.5;
    }else if(op===91&&visible&&opaque&&!dash){
      const [paint,paths]=args as [number,ArrayLike<number>[]];
      if(paint!==20&&paint!==24&&paint!==25)continue;
      for(const p of paths){
        if(!p||p[0]!==0||p[3]!==1)continue;
        const read=(n:number)=>({x:m[0]*p[n]+m[2]*p[n+1]+m[4],y:m[1]*p[n]+m[3]*p[n+1]+m[5]});
        const a=read(1),b=read(4);
        if((p.length===13||p.length===12)&&p[6]===1&&p[9]===1&&distance(a,read(10))<extent*.0001){
          const c=read(7),base={x:(b.x+c.x)/2,y:(b.y+c.y)/2};
          const size=distance(base,a),ratio=distance(b,c)/size;
          if(size>.001*extent&&size<.01*extent&&ratio>.18&&ratio<.58&&Math.abs(distance(a,b)-distance(a,c))<.06*size)
            arrow={tip:a,base,size,index:i};
        }
        if(p.length!==6)continue;
        const len=distance(a,b);
        if(arrow&&i===arrow.index+1&&distance(a,arrow.tip)<arrow.size*.1&&len>arrow.size*1.5&&len<extent*.075&&
          distance(arrow.base,b)<len-.98*arrow.size){
          arrows.push({tip:a,tail:b,size:arrow.size});
          continue;
        }
        const pen=width*Math.hypot(m[0],m[1]);
        if(!(len>extent*.004&&pen>=extent*.00021&&pen<extent*.002))continue;
        const vertical=Math.abs(a.x-b.x)<Math.abs(a.y-b.y);
        if(Math.abs(axis(a,!vertical)-axis(b,!vertical))>extent*.00006)continue;
        const first=axis(a,vertical),last=axis(b,vertical);
        rails.push({vertical,at:axis(a,!vertical),lo:Math.min(first,last),hi:Math.max(first,last),pen});
        if(rails.length>12000||arrows.length>3000)return;
      }
    }
  }
  return {rails,arrows};
}

// A tagged duct has two parallel edges. Infer the drawing's width scale
// from several independent labels rather than assuming a plotting scale.
export function fitTechnicalRoutes(view:View,ops:Operators|undefined,sheet:SheetPixels|undefined,features:PlanFeature[]){
  const tags=features.filter(f=>f.kind==='network'&&!f.confirmed&&!f.candidate&&!f.reference);
  if(!ops||!sheet||tags.length<3||tags.length>160||ops.fnArray.length>600000||
     sheet.pixels.length!==sheet.width*sheet.height||!sheet.width||!sheet.height)return;
  const geometry=drawing(view,ops);
  if(!geometry)return;
  const {rails,arrows}=geometry,extent=Math.max(view.width,view.height);
  const local=(p:Point)=>({x:p.x*view.width/100,y:p.y*view.height/100});
  const project=(p:Point)=>({x:Math.round(p.x*100000/view.width)/1000,y:Math.round(p.y*100000/view.height)/1000});
  function dark(p:Point){
    const x=Math.floor(p.x*sheet!.width/view.width),y=Math.floor(p.y*sheet!.height/view.height);
    if(x<0||y<0||x>=sheet!.width||y>=sheet!.height)return false;
    const c=sheet!.pixels[x+y*sheet!.width];
    return !!(c>>>24)&&((c&255)+(c>>>8&255)+(c>>>16&255))<600;
  }
  function visible(r:Run){
    for(const rail of [r.a,r.b]){
      let n=0;
      for(let j=0;j<21;j++)if(dark(point(rail.vertical,r.lo+(r.hi-r.lo)*(j+.5)/21,rail.at)))n++;
      if(n<17)return false;
    }
    return true;
  }
  function candidates(anchor:Point){
    const nearby=rails.filter(a=>{
      const t=axis(anchor,a.vertical),offset=Math.abs(a.at-axis(anchor,!a.vertical));
      return a.lo<t&&t<a.hi&&offset<extent*.015&&offset>extent*.001;
    });
    const result:Run[]=[];
    if(nearby.length>80)return result;
    for(const a of nearby)for(const b of nearby){
      if(a.vertical!==b.vertical||a.at>=b.at||a.pen!==b.pen)continue;
      const gap=b.at-a.at,mid=axis(anchor,!a.vertical);
      if(Math.abs(mid-(a.at+b.at)/2)>.083*gap||gap<a.pen*5)continue;
      const lo=Math.max(a.lo,b.lo),hi=Math.min(a.hi,b.hi),t=axis(anchor,a.vertical);
      if(hi-lo<gap*.98||Math.min(t-lo,hi-t)<gap*.14)continue;
      const run={a,b,lo,hi};
      if(!visible(run))continue;
      const prior=result.find(o=>o.a.vertical===a.vertical&&o.a.at===a.at&&o.b.at===b.at);
      if(!prior)result.push(run);
      else if(hi-lo>prior.hi-prior.lo)Object.assign(prior,run);
    }
    return result;
  }
  const labels=tags.flatMap(f=>{
    const code=/^(?:[Ø⌀]\s*)?(\d{2,4})\s*(?:[X×]\s*\d{2,4}|[Ø⌀])\s*(?:MM\s*)?(?:[SREOFT]\/?A|SUPPLY|EXHAUST|RETURN|VMC|SOUFFLAGE|REPRISE)$/i.exec(f.label.trim());
    if(!code||!(Number(code[1])>0))return [];
    const size=Number(code[1]),p=local(f),runs=candidates(p);
    return [{f,size,p,runs}];
  });
  const samples=labels.flatMap(({f,size,runs})=>{
    if(f.polygon?.length!==2)return [];
    const same=runs.filter(r=>f.polygon!.every(p=>Math.abs(axis(local(p),!r.a.vertical)-center(r))<(r.b.at-r.a.at)*.13));
    return same.length===1?[{size,ratio:(same[0].b.at-same[0].a.at)/size}]:[];
  });
  const ratios=samples.map(s=>s.ratio).sort((a,b)=>a-b);
  const scale=ratios[Math.floor(ratios.length/2)];
  const agree=samples.filter(t=>Math.abs(t.ratio-scale)<.04*scale);
  if(agree.length<3||agree.length<samples.length*.7||new Set(agree.map(t=>t.size)).size<2)return;

  // At a bend require both edges of the perpendicular run to start at
  // the tangent, and check both concentric arcs on the underlying page.
  // Never connect intersecting lines just because the axes meet.
  function continuation(run:Run,direction:number):Point[]{
    const vertical=run.a.vertical,start=direction>0?run.hi:run.lo;
    const c=center(run),gap=run.b.at-run.a.at;
    if(Math.abs((direction>0?run.a.hi-run.b.hi:run.a.lo-run.b.lo))>gap*.035)return [];
    const nearby=rails.filter(a=>a.vertical!==vertical&&a.pen===run.a.pen&&
      (a.at-start)*direction>gap*.25&&(a.at-start)*direction<gap*3&&
      Math.min(Math.abs(a.lo-c),Math.abs(a.hi-c))<gap*3);
    if(nearby.length>50)return [];
    let follow:Point[]|undefined;
    for(const a of nearby)for(const b of nearby){
      if(Math.abs(b.at-a.at-gap)>.035*gap)continue;
      const half=(b.at-a.at)/2,r=Math.abs((a.at+b.at)/2-start);
      if(r<.89*gap||r>2.5*gap)continue;
      for(const turn of [-1,1]){
        const end=c+turn*r,lo=Math.max(a.lo,b.lo),hi=Math.min(a.hi,b.hi);
        if(hi-lo<gap*1.35||[a,b].some(o=>Math.abs((turn===1?o.lo:o.hi)-end)>.035*gap))continue;
        if(!visible({a,b,lo,hi}))continue;
        const arc=(angle:number,radius:number)=>point(vertical,
          start+direction*radius*Math.sin(angle),end-turn*radius*Math.cos(angle));
        if([r-half,r+half].some(radius=>{
          let hits=0;
          for(let j=1;j<=13;j++)if(dark(arc(j*Math.PI/28,radius)))hits++;
          return hits<11;
        }))continue;
        const tip=point(!vertical,turn===1?hi:lo,(a.at+b.at)/2);
        if(follow){
          // A plotter may emit both a clipped side and its complete
          // stroke. Only take the longer one along the very same axis.
          const prev=follow[follow.length-1];
          if(Math.abs(axis(tip,vertical)-axis(prev,vertical))>gap*.015||
             Math.sign(axis(prev,!vertical)-end)!==turn)return [];
          if((axis(prev,!vertical)-axis(tip,!vertical))*turn>=0)continue;
        }
        follow=[...Array.from({length:6},(_,k)=>arc((k+1)*Math.PI/12,r)),tip];
      }
    }
    return follow??[];
  }
  for(const {f,size,p,runs} of labels){
    const fits=(r:Run)=>Math.abs((r.b.at-r.a.at)/size/scale-1)<.045;
    let valid=runs.filter(fits);
    if(!valid.length&&!f.polygon){
      const heads=arrows.filter(({tip,tail,size:h})=>{
        const length=distance(tip,tail),reach=distance(p,tail);
        return reach>h*.35&&reach<h*3.4&&distance(p,tip)>length+reach*.95;
      });
      if(heads.length===1)valid=candidates(heads[0].tip).filter(fits);
    }
    if(valid.length!==1)continue;
    const run=valid[0],vertical=run.a.vertical,c=center(run);
    const before=continuation(run,-1),after=continuation(run,1);
    if(f.polygon&&(!before.length&&!after.length||f.polygon.length!==2||
       !f.polygon.every(q=>Math.abs(axis(local(q),!vertical)-c)<size*scale*.13)))continue;
    const route=[...before.reverse(),point(vertical,run.lo,c),point(vertical,run.hi,c),...after];
    if(route.every(p=>p.x>0&&p.x<view.width&&p.y>0&&p.y<view.height))
      f.polygon=route.map(project);
  }
}
