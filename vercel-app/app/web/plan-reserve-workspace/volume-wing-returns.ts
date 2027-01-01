import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';
type Point=WallTrace['a'];

// At a recessed entry the two internal jambs stop at a common line.
// Require that line, two parallel returns, an exterior slab corner and
// double printed faces. Keep the recess between the jambs open.
export function wingReturns(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width:w,height:h}=sheet,{structuralWalls:walls,footprints:rings}=level;
  if(level.purpose||!walls?.length||walls.length>480||!rings?.length||rings.length>64||
    rings.reduce((n,r)=>n+r.length,0)>4096||Math.min(w,h)<600||Math.max(w,h)>2400||
    w*h!==pixels.length||!(Math.abs(w*level.height/(h*level.width)-1)<.005))return level;
  const fixed=[...level.rails??[],...level.openings??[],...level.sliders??[],...level.doors??[],
    ...level.passages??[],...level.thresholds??[],...level.jambs??[],...level.halls??[],...level.sideAccess??[],
    ...level.suiteAccess??[],...level.slidingAccess??[],...level.posts??[],...level.panelTracks??[],...level.swingPairs??[]];
  const objects=[...level.stairs??[],...level.beds??[],...level.baths??[],...level.toilets??[],
    ...level.basins??[],...level.sofas??[],...level.chairs??[],...level.tables??[],...level.decks??[],
    ...level.fittings?.map(f=>f.ring)??[]];
  if(fixed.length>500||objects.length>512)return level;
  const extra:WallTrace[]=[];
  let budget=180;
  for(const first of walls)for(const start of [first.a,first.b]){
    const end=start===first.a?first.b:first.a;
    const ox=start.x*w/100,oy=start.y*h/100,dx=end.x*w/100-ox,dy=end.y*h/100-oy,L=Math.hypot(dx,dy);
    if(!(L>=25&&L<=90))continue;
    const c=dx/L,s=dy/L;
    // Search only tilted perimeters, independently of page orientation.
    if(Math.min(Math.abs(c),Math.abs(s))<.035)continue;
    if(--budget<0)return level;
    const point=(x:number,y:number)=>({x:(ox+c*x-s*y)*100/w,y:(oy+s*x+c*y)*100/h});
    const xy=(p:Point)=>{
      const x=p.x*w/100-ox,y=p.y*h/100-oy;
      return {x:x*c+y*s,y:y*c-x*s};
    };
    const box=(line:WallTrace)=>{
      const a=xy(line.a),b=xy(line.b);
      return {line,l:Math.min(a.x,b.x),r:Math.max(a.x,b.x),t:Math.min(a.y,b.y),b:Math.max(a.y,b.y)};
    };
    const local=walls.map(box);
    const uprights=local.filter(p=>p.r-p.l<1.5&&p.b-p.t>30);
    const mate=uprights.filter(p=>Math.abs(p.t)<3&&p.l>=L&&p.l<L+8&&p.b>L*1.6&&p.b<L*3.2);
    if(mate.length!==1)continue;
    const depth=mate[0].b;
    const jamb=uprights.filter(p=>p.l>L*.2&&p.l<L*.8&&Math.abs(p.b-depth)<1.5&&p.t>depth*.25&&p.t<depth*.65);
    if(jamb.length!==1)continue;
    const returns=local.filter(p=>p.b-p.t<1.5&&p.t>depth+20&&p.t<depth+54&&
      p.l<-.6*L&&p.l> -1.6*L&&p.r>jamb[0].l&&p.r<mate[0].r);
    if(returns.length!==1)continue;
    const rim=returns[0],x=rim.l,y=rim.t;
    const side=uprights.filter(p=>Math.abs(p.l-x)<1&&p.t>y+8&&p.t<y+32);
    if(side.length!==1)continue;
    const host=rings.filter(r=>{
      const q=r.map(xy);
      return q.some(p=>Math.abs(p.x-x)<3&&Math.abs(p.y)<7)&&
        q.filter(p=>Math.abs(p.x-x)<3&&p.y>0&&p.y<depth).length>=6&&
        q.some(p=>Math.abs(p.x-x)<3&&Math.abs(p.y-y)<5);
    });
    if(host.length!==1)continue;
    const ink=(i:number,j:number)=>{
      const a=Math.floor(ox+c*i-s*j),b=Math.floor(oy+s*i+c*j);
      if(a<0||b<0||a>=w||b>=h)return false;
      const v=pixels[b*w+a];
      return Math.max(v&255,v>>>8&255,v>>>16&255)<165;
    };
    const pass=(start:number,end:number,d:number,horizontal:boolean)=>{
      const marks=[0,0,0,0,0];
      for(let i=0;i<end-start;i++){
        let count=0;
        for(let j=0;j<=4;j++)if(horizontal?ink(start+i,d-j):ink(d+j,start+i)){
          marks[j]++;count++;
        }
        if(count<2)return false;
      }
      return marks.some((n,i)=>n>.8*(end-start)&&marks.some((m,j)=>Math.abs(i-j)>=2&&m>.75*(end-start)));
    };
    if(!pass(x,0,0,true)||!pass(0,depth,x,false)||!pass(y,side[0].t,x,false))continue;
    const busy=(p:ReturnType<typeof box>)=>p.l<2&&p.r>x-4&&p.t<4&&p.b> -6||
      p.r>x-3&&p.l<x+5&&(p.t<depth+1&&p.b> -2||p.t<side[0].t+1&&p.b>y-2);
    if(fixed.some(l=>busy(box(l)))||objects.some(r=>r.some((a,i)=>busy(box({a,b:r[(i+1)%r.length]}))))||
      [...local,...extra.map(box)].some(p=>![first,rim.line,side[0].line].includes(p.line)&&busy(p)))continue;
    const corner=point(x,0),tip=point(x,depth),base=point(x,y),join=point(side[0].l,side[0].t);
    if([corner,tip,base,join].some(p=>!(p.x>0&&p.x<100&&p.y>0&&p.y<100)))continue;
    extra.push({a:corner,b:start},{a:corner,b:tip},{a:base,b:join});
    // A very short remaining gap to the return at the other end of the
    // stroke needs the same print evidence and its own opening veto.
    const short=(p:ReturnType<typeof box>)=>p.r>L&&p.l<mate[0].l&&p.b>-6&&p.t<3;
    if(mate[0].l-L>2&&pass(L,mate[0].l,0,true)&&
      !local.some(p=>p.line!==first&&p.line!==mate[0].line&&short(p))&&
      !fixed.some(p=>short(box(p)))&&!objects.some(q=>q.some((a,i)=>short(box({a,b:q[(i+1)%q.length]})))))
      extra.push({a:end,b:point(mate[0].l,mate[0].t)});
    if(extra.length>12)return level;
  }
  return extra.length?{...level,structuralWalls:[...walls,...extra]}:level;
}
