import type { PlanFeature,Point } from '../plan-intelligence';
import type { SheetPixels } from '../plan-extract-raster';
import { compose,type Operators } from '../plan-extract-vector';

export type TechnicalLink={type:'transition'|'equipment'|'branch';from:string;to:string;path:Point[]};
type Stroke={a:Point;b:Point;pen:number};
type Port={f:PlanFeature;vertical:boolean;out:number;at:Point;anchor:Point;gap:number;pen:number;system:string};
type View={width:number;height:number;transform:number[]};
type Rail={vertical:boolean;at:number;lo:number;hi:number;pen:number};
type Run={a:Rail;b:Rail;lo:number;hi:number};
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const axis=(p:Point,vertical:boolean)=>vertical?p.y:p.x;
const point=(vertical:boolean,t:number,d:number)=>vertical?{x:d,y:t}:{x:t,y:d};
const center=(r:Run)=>(r.a.at+r.b.at)/2;

// Read only actual painted straight strokes. Triangular leaders must share
// their tip with the thin shaft immediately following the triangle.
export function pipeDrawing(view:View,ops:Operators){
  return drawing(view,ops,true,true)?.strokes;
}
function drawing(view:View,ops:Operators,links:boolean,pipes=false){
  const strokes:Stroke[]=[];
  const rails:Rail[]=[],arrows:{tip:Point;tail:Point;size:number}[]=[];
  const extent=Math.max(view.width,view.height);
  let m=view.transform,visible=true,opaque=true,width=1,dash=false;
  const stack:{m:number[];visible:boolean;opaque:boolean;width:number;dash:boolean}[]=[];
  const optional:boolean[]=[];
  let arrow:{tip:Point;base:Point;size:number;index:number}|undefined;
  for(let i=0;i<ops.fnArray.length;i++){
    const op=ops.fnArray[i],args=ops.argsArray[i];
    if(pipes&&(op===69||op===70)){
      if(optional.length>=128)return;
      optional.push(!!optional[optional.length-1]||args?.[0]==='OC');
    }else if(pipes&&op===71)optional.pop();
    else if(op===10||op===74||op===76){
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
    }else if(op===91&&visible&&opaque&&!dash&&!optional[optional.length-1]){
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
        if(links&&len>extent*.00035&&len<extent*(pipes ? .24 : .06)&&pen>=extent*.00021&&pen<extent*.002&&strokes.length<24000)
          strokes.push({a,b,pen});
        if(!(len>extent*.004&&pen>=extent*.00021&&pen<extent*.002))continue;
        const vertical=Math.abs(a.x-b.x)<Math.abs(a.y-b.y);
        if(Math.abs(axis(a,!vertical)-axis(b,!vertical))>extent*.00006)continue;
        const first=axis(a,vertical),last=axis(b,vertical);
        rails.push({vertical,at:axis(a,!vertical),lo:Math.min(first,last),hi:Math.max(first,last),pen});
        if(rails.length>12000||arrows.length>3000)return;
      }
    }
  }
  return {rails,arrows,strokes};
}

// A tagged duct has two parallel edges. Infer the drawing's width scale
// from several independent labels rather than assuming a plotting scale.
export function fitTechnicalRoutes(view:View,ops:Operators|undefined,sheet:SheetPixels|undefined,features:PlanFeature[],output?:TechnicalLink[]){
  const tags=features.filter(f=>f.kind==='network'&&!f.confirmed&&!f.candidate&&!f.reference);
  if(!tags.some(f=>/(?:[SREOFT]\/?A|SUPPLY|EXHAUST|RETURN|VMC|SOUFFLAGE|REPRISE)$/i.test(f.label.trim())))return;
  if(!ops||!sheet||tags.length<3||tags.length>160||ops.fnArray.length>600000||
     sheet.pixels.length!==sheet.width*sheet.height||!sheet.width||!sheet.height)return;
  const geometry=drawing(view,ops,!!output);
  if(!geometry)return;
  const {rails,arrows,strokes}=geometry,extent=Math.max(view.width,view.height);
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

  if(!output||strokes.length>=24000||labels.length>80)return;
  // Recover the exact two wall ends close to each approximate centreline
  // endpoint. A crossing or a nearby name cannot supply a missing port.
  const ports:Port[]=[];
  for(const {f,size} of labels){
    const path=f.polygon;
    if(!path||path.length<2)continue;
    const gap=size*scale,system=f.label.toUpperCase().replace(/.*[0-9Ø⌀]\s*(?:MM\s*)?/,'').replace('/','');
    for(const k of [0,path.length-1]){
      const p=local(path[k]),q=local(path[k? k-1:1]);
      const vertical=Math.abs(p.x-q.x)<Math.abs(p.y-q.y);
      if(Math.abs(axis(p,!vertical)-axis(q,!vertical))>gap*.02)continue;
      const out=Math.sign(axis(p,vertical)-axis(q,vertical));
      if(!out)continue;
      const end=(t:Rail)=>out>0?t.hi:t.lo;
      const nearby=rails.filter(t=>t.vertical===vertical&&Math.abs(end(t)-axis(p,vertical))<gap*.2&&
        Math.abs(Math.abs(t.at-axis(p,!vertical))-gap/2)<gap*.14);
      if(nearby.length>25)continue;
      let selected:Port|undefined,ambiguous=false;
      for(const a of nearby)for(const b of nearby){
        if(a.pen!==b.pen||Math.abs(b.at-a.at-gap)>gap*.04||Math.abs(end(a)-end(b))>gap*.035)continue;
        const at=point(vertical,(end(a)+end(b))/2,(a.at+b.at)/2);
        if(selected&&distance(selected.at,at)>.04*gap)ambiguous=true;
        selected={f,vertical,out,at,anchor:p,gap:b.at-a.at,pen:a.pen,system};
      }
      if(selected&&!ambiguous)ports.push(selected);
    }
  }
  const link=(type:TechnicalLink['type'],a:Port,b:PlanFeature,path:Point[])=>{
    if(path.every(p=>p.x>0&&p.x<view.width&&p.y>0&&p.y<view.height))
      output.push({type,from:a.f.id,to:b.id,path:path.map(project)});
  };
  // Only accept a single use of each port. A branch reaches the
  // centreline of a main duct without consuming a main end port.
  type Match={type:TechnicalLink['type'];a:Port;b?:Port;to:PlanFeature;path:Point[]};
  const possible:Match[]=[];
  const onStroke=(a:Point,b:Point)=>{
    let n=0;
    for(let i=1;i<=9;i++)if(dark({x:a.x+(b.x-a.x)*i/10,y:a.y+(b.y-a.y)*i/10}))n++;
    return n>=7;
  };
  for(const a of ports){
    const {at,vertical:v,gap:g,out:d}=a;
    const t=axis(at,v),u=axis(at,!v);
    const targets=ports.filter(b=>a.f!==b.f&&a.system===b.system&&a.pen===b.pen);
    if(!targets.length)continue;
    // Require two plotted sides at the mouth, including the straight
    // side of any eccentric or bevelled fitting.
    const corners=[-1,1].map(side=>{
      const start=point(v,t,u+side*g/2),ends:Point[]=[];
      for(const s of strokes){
        if(s.pen!==a.pen)continue;
        const end=distance(start,s.a)<g*.025?s.b:distance(start,s.b)<g*.025?s.a:undefined;
        if(!end)continue;
        const advance=(axis(end,v)-t)*d,inset=(axis(start,!v)-axis(end,!v))*side;
        if(advance<g*.08||advance>2*g||Math.abs(inset)>1.3*advance||
           ends.some(p=>distance(p,end)<g*.01)||!onStroke(start,end))continue;
        ends.push(end);
      }
      return ends;
    });
    if(corners.some(s=>s.length>8))continue;
    for(const left of corners[0])for(const right of corners[1]){
      if(Math.abs(axis(left,v)-axis(right,v))>g*.03)continue;
      const lo=axis(left,!v),hi=axis(right,!v),width=hi-lo;
      const neck={x:(left.x+right.x)/2,y:(left.y+right.y)/2};
      const advance=(axis(neck,v)-t)*d;
      const offsets=[u-g/2-lo,hi-u-g/2].sort((a,b)=>a-b);
      // A takeoff has one flared edge, an explicit closing stroke on
      // the main's wall, and a continuous receiving duct on both sides.
      if(advance<.4*g&&Math.abs(offsets[0])<.025*g&&Math.abs(offsets[1]-advance)<.04*g&&
         onStroke(left,right)&&strokes.some(s=>s.pen===a.pen&&(
           distance(s.a,left)<.025*g&&distance(s.b,right)<.025*g||
           distance(s.b,left)<.025*g&&distance(s.a,right)<.025*g))){
        for(const b of targets){
          if(b.vertical===v||b.out!==-1||b.gap<.95*g||b.f.polygon?.length!==2)continue;
          const other=targets.find(c=>c.f===b.f&&c.vertical===b.vertical&&c.out===1);
          if(!other||axis(b.at,!v)>lo||axis(other.at,!v)<hi||
             Math.abs(axis(b.at,v)-axis(neck,v)-d*b.gap/2)>.03*g||
             Math.abs(axis(other.at,v)-axis(b.at,v))>.03*g)continue;
          const at=axis(b.anchor,v)+(axis(other.anchor,v)-axis(b.anchor,v))*
            (u-axis(b.anchor,!v))/(axis(other.anchor,!v)-axis(b.anchor,!v));
          possible.push({type:'branch',a,to:b.f,path:[a.anchor,point(v,at,u)]});
        }
      }
      for(const b of targets){
        if(Math.abs(width-b.gap)>.04*b.gap||Math.min(g,width)<.25*Math.max(g,width)||
           Math.abs(width-g)<g*.05)continue;
        if(v===b.vertical){
          if(g>width&&d===-b.out&&distance(b.at,neck)<b.gap*.05)
            possible.push({type:'transition',a,b,to:b.f,path:[a.anchor,b.anchor]});
          continue;
        }
        // Perpendicular tangents determine the turn. If a straight leg
        // intervenes, both walls must start at the neck and at least
        // one must reach the tangent without any break.
        const r=(axis(neck,!v)-axis(b.at,!v))*b.out;
        const length=(axis(b.at,v)-axis(neck,v))*d-r;
        if(r<.85*width||r>2.6*width||length<-.04*width||length>12*width)continue;
        const start=axis(b.at,v)-d*r;
        if(length>.04*width){
          const sides=[lo,hi].map(x=>rails.filter(s=>s.vertical===v&&s.pen===a.pen&&Math.abs(s.at-x)<.025*width&&
            Math.abs((d>0?s.lo:s.hi)-axis(neck,v))<.03*width));
          if(sides.some(side=>!side.length)||!sides.some(side=>side.some(s=>Math.abs((d>0?s.hi:s.lo)-start)<.03*width))||
             [lo,hi].some(x=>!onStroke(point(v,axis(neck,v),x),point(v,start,x))))continue;
        }
        const arc=(angle:number,radius:number)=>point(v,start+d*radius*Math.sin(angle),
          axis(b.at,!v)+b.out*radius*Math.cos(angle));
        if([r-width/2,r+width/2].some(radius=>{
          let hits=0;
          for(let i=1;i<=13;i++)if(dark(arc(Math.PI*i/28,radius)))hits++;
          return hits<11;
        }))continue;
        const path=[a.anchor,neck,...(length>.04*width?[arc(0,r)]:[]),
          ...Array.from({length:5},(_,i)=>arc(Math.PI*(i+1)/12,r)),b.anchor];
        possible.push({type:'transition',a,b,to:b.f,path});
      }
    }
  }
  // Stop at the near face of an enclosed, labelled unit. Proximity
  // alone is insufficient: require a flange or two parallel collars.
  const units=features.filter(f=>f.kind==='equipment'&&!f.confirmed&&!f.candidate&&!f.reference&&
    /^(?:FCU|ERV|AHU|RTU|VAV|DHU|EF|EXF|CU|SF|RF|HP|FAN|AC|PAC|CTA|MAU|FAHU)[- .]?\d+[A-Z]?$/i.test(f.label.trim()));
  if(units.length<=64)for(const f of units){
    const p=local(f);
    const nearby=rails.filter(s=>Math.abs(s.at-axis(p,!s.vertical))<.045*extent&&
      s.hi-s.lo>.008*extent&&Math.abs((s.lo+s.hi)/2-axis(p,s.vertical))<.15*(s.hi-s.lo));
    if(nearby.length>50)continue;
    const boxes=new Map<string,{x:number;y:number;right:number;bottom:number;pen:number}>();
    for(const top of nearby)for(const base of nearby){
      const {pen,lo:x,hi:right,at:y}=top,bottom=base.at;
      if(top.vertical||base.vertical||pen!==base.pen||bottom-y<extent*.008||
         Math.abs(p.y-(bottom+y)/2)>.15*(bottom-y)||
         Math.abs(base.lo-x)>.4*pen||Math.abs(base.hi-right)>.4*pen)continue;
      if(![x,right].every(u=>nearby.some(s=>s.vertical&&s.pen===pen&&Math.abs(s.at-u)<.4*pen&&
         Math.abs(s.lo-y)<.4*pen&&Math.abs(s.hi-bottom)<.4*pen)&&onStroke({x:u,y},{x:u,y:bottom}))||
         ![y,bottom].every(v=>onStroke({x,y:v},{x:right,y:v})))continue;
      boxes.set([x,right,y,bottom].join(','),{x,right,y,bottom,pen});
    }
    if(boxes.size!==1)continue;
    const [{x,right,y,bottom,pen}]=Array.from(boxes.values());
    for(const a of ports){
      const {at,vertical:v,gap:g,out:d}=a;
      const t=axis(at,v),u=axis(at,!v);
      const face=v?(d>0?y:bottom):(d>0?x:right),advance=(face-t)*d;
      if(a.pen!==pen||advance<=0||advance>.85*g||u-.47*g<(v?x:y)||u+.47*g>(v?right:bottom))continue;
      const flange=advance<.14*g&&rails.some(s=>s.vertical!==v&&s.pen===pen&&
        Math.abs(s.lo-u+g/2)<.05*g&&Math.abs(s.hi-u-g/2)<.05*g&&
        (s.at-t)*d>0&&(face-s.at)*d>.4*pen&&onStroke(point(v,s.at,s.lo),point(v,s.at,s.hi)));
      const collar=advance>.27*g&&[-1,1].every(side=>strokes.some(s=>{
        if(s.pen!==pen)return false;
        const h=(axis(s.a,!v)-u)*side;
        if(h<.46*g||h>.61*g||Math.abs(axis(s.a,!v)-axis(s.b,!v))>.02*g)return false;
        const e=(face-axis(s.a,v))*d,j=(face-axis(s.b,v))*d;
        return Math.abs(Math.min(e,j))<.03*g&&Math.max(e,j)>.27*g&&
          Math.abs(advance-Math.max(e,j))<.32*g&&onStroke(s.a,s.b);
      }));
      if(flange||collar)possible.push({type:'equipment',a,to:f,path:[a.anchor,point(v,face,u)]});
    }
  }
  const uses=new Map<Port,number>();
  for(const {a,b} of possible){
    uses.set(a,(uses.get(a)??0)+1);
    if(b)uses.set(b,(uses.get(b)??0)+1);
  }
  for(const {type,a,b,to,path} of possible){
    if(uses.get(a)!==1||b&&uses.get(b)!==1)continue;
    link(type,a,to,path);
  }
}
