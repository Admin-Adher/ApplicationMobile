import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { insideRoom, type VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

// Inspect the back of a hand basin only when a single pan faces it across
// a short aisle. Work in the symbol's axes, in pixels at the tracing scale.
export function basinWalls(sheet:SheetPixels,level:VolumeLevel):WallTrace[]{
  const walls=level.structuralWalls??[],rings=level.footprints??[];
  const {width:w,height:h,pixels}=sheet,scale=Math.max(w,h)/2000;
  const basins=level.basins??[],pans=level.toilets??[];
  if(!(scale>=.75&&scale<=1.2&&w>0&&h>0&&w*h===pixels.length)||!rings.length||
     !basins.length||!pans.length||walls.length>512||basins.length>96||pans.length>96)return walls;
  const fixed=[level.doors,level.passages,level.halls,level.sideAccess,level.suiteAccess,
    level.slidingAccess,level.openings,level.sliders,level.thresholds,level.rails,level.posts].flatMap(a=>a??[]);
  const obstacles=[level.stairs,level.beds,level.decks,level.baths,level.bidets,level.sofas].flatMap(a=>a??[]);
  const edges=(q:Point[])=>q.map((a,i)=>({a,b:q[(i+1)%q.length]}));
  const cuts=rings.flatMap(edges);
  if(cuts.length>4096||fixed.length>512||obstacles.length>512)return walls;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const changes=new Map<WallTrace,WallTrace[]>();
  for(const basin of basins){
    if(basin.length!==4)continue;
    const a=px(basin[0]),b=px(basin[3]),c=px(basin[2]);
    const len=Math.hypot(b.x-a.x,b.y-a.y),width=Math.hypot(c.x-b.x,c.y-b.y);
    if(!(len>=6&&len<=11&&width>=9&&width<=16))continue;
    const u=(b.x-a.x)/len,v=(b.y-a.y)/len,x=(a.x+c.x)/2,y=(a.y+c.y)/2;
    const along=(p:Point)=>(px(p).x-x)*u+(px(p).y-y)*v;
    const across=(p:Point)=>(px(p).y-y)*u-(px(p).x-x)*v;
    const at=(t:number,d:number)=>({x:(x+t*u-d*v)*scale*100/w,y:(y+t*v+d*u)*scale*100/h});
    const facing=pans.filter(q=>q.length===4&&along(q[0])-along(q[3])>=8&&
      Math.abs(across(q[0])-across(q[3]))<2&&Math.abs(across(q[0])+across(q[2]))<8&&
      along(q[0])+along(q[2])>46&&along(q[0])+along(q[2])<84);
    if(facing.length!==1||basins.some(q=>q!==basin&&q.length===4&&
      Math.abs(along(q[0])+along(q[2]))<12&&Math.abs(across(q[0])+across(q[2]))<54))continue;
    const order=(line:WallTrace,axis:typeof along)=>axis(line.a)<axis(line.b)?
      {line,p:line.a,q:line.b}:{line,p:line.b,q:line.a};
    const returns=walls.map(l=>order(l,along)).filter(({p,q})=>along(p)>=-15&&along(p)<-2&&
      along(q)>=25&&Math.abs(across(p)-across(q))<3&&Math.abs(across(p))>=11&&Math.abs(across(p))<=21);
    const top=returns.find(r=>across(r.p)<0),bottom=returns.find(r=>across(r.p)>0);
    if(returns.length!==2||!top||!bottom)continue;
    const lo=across(top.p),hi=across(bottom.p);
    const vertical=walls.map(l=>order(l,across)).filter(({p,q})=>
      Math.abs(along(p)-along(q))<.1*(across(q)-across(p))&&across(p)<0&&across(q)>0);
    const xAt=({p,q}:typeof top,d:number)=>along(p)+(along(q)-along(p))*(d-across(p))/(across(q)-across(p));
    const backing=vertical.filter(r=>xAt(r,0)<-8&&xAt(r,0)>-14&&
      [top,bottom].some(z=>Math.abs(xAt(r,across(z.p))-along(z.p))<1.6));
    if(backing.length!==1)continue;
    const wall=backing[0],left=xAt(wall,0);
    // Keep every known opening and the slab boundary outside the work area.
    const near=({a,b}:WallTrace)=>Math.min(along(a),along(b))<5&&Math.max(along(a),along(b))>left-1&&
      Math.min(across(a),across(b))<hi&&Math.max(across(a),across(b))>lo;
    if(!rings.reduce((inSlab,r)=>inSlab!==insideRoom(at(left,0),r),false)||
      [...cuts,...fixed].some(near)||obstacles.some(q=>insideRoom(at(left,0),q)||edges(q).some(near)))continue;
    const dark=(t:number,d:number,limit=125)=>{
      const i=Math.floor((x+t*u-d*v)*scale),j=Math.floor((y+t*v+d*u)*scale);
      if(i<0||j<0||i>=w||j>=h)return false;
      const k=pixels[j*w+i];
      return (k&255)+(k>>>8&255)+(k>>>16&255)<3*limit;
    };
    // Recheck the projecting tap, the free lip and both clear pockets
    // on this raster before touching any trace from the level.
    let rim=0;
    for(let j=-4;j<=4;j++)if(dark(4,j)||dark(3.5,j))rim++;
    if(rim<8||![-2,-1,0].every(t=>dark(t,0,145))||![-1,1].every(sign=>{
      let light=0;
      for(let t=-2;t<=2;t++)for(const d of [1.5,2,3])if(!dark(t,d*sign,165))light++;
      return light>=4;
    }))continue;
    // Require a continuous printed stroke behind both corners of the basin.
    // A counter edge, faucet or hatch inside the bowl cannot serve as a wall.
    let axis:number|undefined;
    for(let t=Math.ceil(left);t<=-6;t+=.5){
      let hits=0,heavy=0,miss=false;
      for(let j=0;j<30;j++){
        const d=lo+1+(hi-lo-2)*j/29;
        if(dark(t,d)){hits++;miss=false;}
        else if(miss){hits=0;break;}
        else miss=true;
        if(dark(t-.8,d)&&dark(t+.8,d))heavy++;
      }
      if(hits>=28&&heavy>=12){axis=t;break;}
    }
    if(axis===undefined)continue;
    const start=across(wall.p),end=across(wall.q);
    if(start>lo+2||end<hi-2){
      // One return stops short and the old backing ends inside the wall
      // thickness. Join the returns on the observed stroke only when ink
      // also spans the entire missing corner.
      const up=start>lo+2,short=up?top:bottom,anchor=up?bottom:top;
      const d=across(short.p),gap=along(short.p)-axis;
      if(gap<1||gap>7||Math.abs(xAt(wall,across(anchor.p))-along(anchor.p))>1||
         (up?end-hi:lo-start)<4||Math.abs(up?start:end)<3||axis-left>5.5)continue;
      if(!Array.from({length:10},(_,i)=>axis+gap*i/9).every(t=>dark(t,d)||dark(t,d-.6)||dark(t,d+.6)))continue;
      const onReturn=(r:typeof top)=>at(axis,across(r.p)+(axis-along(r.p))*
        (across(r.q)-across(r.p))/(along(r.q)-along(r.p)));
      const corner=onReturn(short),other=onReturn(anchor);
      changes.set(wall.line,[{a:up?wall.q:wall.p,b:anchor.p},{a:other,b:corner}]);
      changes.set(short.line,[{a:corner,b:short.q}]);
      continue;
    }
    // A short false return crossing the basin ends on the backing. Keep
    // its outside portion. Trim any doubled trace only inside this cubicle.
    const meet=(r:typeof top,s:typeof top)=>{
      const x=along(s.p),y=across(s.p),dx=along(s.q)-x,dy=across(s.q)-y;
      const t=(xAt(r,y)-x)/(dx+xAt(r,y)-xAt(r,y+dy));
      return at(x+t*dx,y+t*dy);
    };
    for(const line of walls){
      const {p,q}=order(line,along);
      if(along(p)<left-1&&along(p)>left-8&&along(q)>0&&along(q)<=len*.6&&
        Math.abs(across(q))<width*.45&&Math.abs(across(p)-across(q))<1.5)
        changes.set(line,[{a:p,b:meet(wall,{line,p,q})}]);
    }
    for(const r of vertical){
      const t=xAt(r,0);
      if(r===wall||t<left+2||t> -2||t< -7.5)continue;
      const up=across(r.p)>lo+3,down=across(r.q)<hi-3;
      if(up===down||Math.abs(across(up?r.p:r.q))>width*.8)continue;
      const d=up?hi:lo;
      if((up?across(r.q)-hi:lo-across(r.p))<5||xAt(r,d)<left+1)continue;
      changes.set(r.line,[{a:up?r.q:r.p,b:meet(r,up?bottom:top)}]);
    }
  }
  if(!changes.size||walls.length+changes.size>512)return walls;
  return walls.flatMap(l=>changes.get(l)??[l]);
}
