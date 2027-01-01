import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import type {WallTrace} from './volume-walls';

const {abs,min,max,hypot,floor}=Math;

// Work along a measured track, in hundredths of its span. The print may be
// rotated. Never join separate facades by proximity alone.
function trackFrame(sheet:SheetPixels,bay:WallTrace){
  const {pixels,width:w,height:h}=sheet;
  const dx=(bay.b.x-bay.a.x)*w/100,dy=(bay.b.y-bay.a.y)*h/100;
  const length=hypot(dx,dy);
  if(!(length>96&&length<300))return;
  const u=dx/100,v=dy/100,d=u*u+v*v;
  const point=(x:number,y:number)=>({x:bay.a.x+(x*u-y*v)*100/w,y:bay.a.y+(x*v+y*u)*100/h});
  const local=(p:Point)=>{
    const x=(p.x-bay.a.x)*w/100,y=(p.y-bay.a.y)*h/100;
    return {x:(x*u+y*v)/d,y:(y*u-x*v)/d};
  };
  const bounds=(t:WallTrace&{widthPct?:number})=>{
    const a=local(t.a),b=local(t.b);
    return {t,l:min(a.x,b.x),r:max(a.x,b.x),top:min(a.y,b.y),end:max(a.y,b.y)};
  };
  const ink=(x:number,y:number)=>{
    const i=floor(bay.a.x*w/100+x*u-y*v),j=floor(bay.a.y*h/100+x*v+y*u);
    if(i<0||i>=w||j<0||j>=h)return 0;
    const c=pixels[j*w+i];
    return c>>>24<230?0:255-max(c&255,c>>>8&255,c>>>16&255);
  };
  const mean=(sample:(t:number)=>number)=>{
    let sum=0;for(let i=0;i<32;i++)sum+=sample((i+.5)/32);return sum/32;
  };
  const row=(x:number,r:number,y:number)=>mean(t=>ink(x+t*(r-x),y));
  const col=(x:number,a:number,b:number)=>mean(t=>ink(x,a+t*(b-a)));
  const peak=(lo:number,hi:number,test:(i:number)=>number,required:number)=>{
    let best=required,at=NaN;
    for(let i=lo;i<=hi;i+=.2){const n=test(i);if(n>best){best=n;at=i;}}
    return at;
  };
  const line=(x:number,y:number,r:number,b:number,thickness=2.2)=>({
    a:point(x,y),b:point(r,b),widthPct:thickness*length/w,
  });
  return {local,bounds,ink,mean,row,col,peak,line};
}

export function offsetEntry(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {structuralWalls:walls,sliders,kitchens}=level;
  const {width:w,height:h,pixels}=sheet;
  if(!walls?.length||walls.length>900||!sliders?.length||sliders.length>80||level.cover||level.purpose||
     !kitchens?.length||kitchens.length>32||!level.footprints?.length||min(w,h)<200||
     max(w,h)>2400||pixels.length!==w*h)return level;
  const occupied=[...level.doors??[],...level.openings??[],...level.passages??[],...level.halls??[],
    ...level.slidingAccess??[],...level.panelTracks??[],...level.suiteAccess??[],...level.sideAccess??[],
    ...level.thresholds??[],...level.rails??[],...sliders];
  for(const bay of sliders){
    if(bay.panels!==4)continue;
    const f=trackFrame(sheet,bay);
    if(!f)continue;
    const {bounds,local,col,row,mean,peak,line,ink}=f;
    if(!kitchens.some(q=>q.top.length===4&&q.sink?.length&&q.hob?.length&&
      q.top.map(local).every(t=>t.x>8&&t.x<84&&t.y>15&&t.y<50)))continue;
    const perimeter=walls.map(bounds);
    const next=perimeter.filter(t=>t.l>101&&t.r<106&&t.top>94&&t.top<116&&t.end>180&&t.r-t.l<1.6);
    if(next.length!==1)continue;
    const join=next[0],flank=(join.l+join.r)/2;
    const crossing=(t:ReturnType<typeof bounds>)=>t.l<109&&t.r>90&&t.end>4&&t.top<join.top-1;
    if(perimeter.some(t=>t!==join&&crossing(t))||occupied.some(t=>crossing(bounds(t))))continue;
    // Two separated flanks, two returns, a narrow recessed jamb, and a
    // complete leaf plus swing. The long dashed grid through the recess
    // is deliberately excluded from the wall path.
    const outer=peak(102,107,x=>min(col(x,4,47),col(x,81,join.top-2)),160);
    const jamb=peak(90,95,x=>col(x,53,75),170);
    if(!Number.isFinite(outer+jamb)||abs(outer-flank)>3)continue;
    const top=peak(46,54,y=>row(jamb+1,outer-1,y),168);
    const base=peak(73,82,y=>row(jamb+1,outer-1,y),130);
    const leaf=peak(top+3,top+9,y=>row(jamb-14,jamb-2,y),85);
    if(!Number.isFinite(leaf+base)||base-leaf<17||base-leaf>23||
       col(jamb+3,top+3,base-3)>65||col(outer,top+3,base-3)>90||
       row(jamb-13,jamb-3,leaf+2)>55||row(jamb-13,jamb-3,leaf-2)>55)continue;
    const radius=peak(13,17,r=>mean(t=>{
      const a=t*Math.PI/2;
      return max(...[-.4,0,.4].map(v=>ink(jamb-(r+v)*Math.cos(a),leaf+(r+v)*Math.sin(a))));
    }),135);
    if(!Number.isFinite(radius)||base-leaf-radius<1.5||base-leaf-radius>7)continue;
    const end=local(join.t.a).y<local(join.t.b).y?join.t.a:join.t.b;
    const side=local(end).x;
    return {...level,structuralWalls:[...walls,line(100,0,side,0),line(side,0,side,top),
      line(side,top,jamb,top),line(jamb,top,jamb,leaf),line(jamb,leaf+radius,jamb,base),
      line(jamb,base,side,base),{...line(side,base,side,join.top),b:end}],
      doors:[...level.doors??[],line(jamb,leaf,jamb,leaf+radius)]};
  }
  return level;
}

// A narrow wet room can have two short swing doors at opposite ends,
// flanking a sliding corridor entrance. Clipped swing arcs sometimes
// survive as diagonal walls. Require both leaves and both printed arcs.
export function twinReturns(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {width:w,height:h,pixels}=sheet,{structuralWalls:walls,sliders}=level;
  if(!walls?.length||walls.length>900||!sliders?.length||sliders.length>80||level.cover||level.purpose||
     !level.terracePools?.length||!level.footprints?.length||min(w,h)<200||max(w,h)>2400||
     pixels.length!==w*h)return level;
  const fixed=[...level.doors??[],...level.openings??[],...level.passages??[],...level.halls??[],
    ...level.slidingAccess??[],...level.panelTracks??[],...level.suiteAccess??[],...level.sideAccess??[],
    ...level.thresholds??[],...level.rails??[],...sliders];
  for(const bay of sliders){
    if(bay.panels!==4)continue;
    const f=trackFrame(sheet,bay);
    if(!f)continue;
    const {bounds,ink,row,col,mean,line,local,peak}=f;
    if(!level.terracePools.some(r=>r.length===4&&r.map(local).every(p=>p.x>0&&p.x<100&&p.y>38&&p.y<100)))continue;
    const ts=walls.map(bounds);
    // Identify an entire erroneous chain and its two genuine jambs.
    const skew=ts.filter(t=>t.l> -16&&t.r<1&&t.r-t.l>2&&t.r-t.l<6&&
      t.top> -16&&t.top<2&&t.end>6&&t.end<24&&t.end-t.top>16);
    const cross=ts.filter(t=>t.l> -36&&t.l< -25&&t.r> -4&&t.r<1&&t.top>12&&t.end<25&&t.end-t.top>3);
    const left=ts.filter(t=>t.l> -33&&t.r< -26&&t.r-t.l<1&&t.top< -16&&t.top> -22&&t.end>17&&t.end<25);
    const right=ts.filter(t=>t.l> -4&&t.r<1&&t.top>12&&t.top<20&&t.end>56&&t.r-t.l<1);
    const stubs=ts.filter(t=>t.l> -17&&t.l< -5&&t.r> -2&&t.r<1&&t.end-t.top<1&&
      (abs(t.top)<2||abs(t.top+22)<2));
    if(skew.length!==2||left.length!==1||right.length!==1||cross.length!==1||
       stubs.length!==2||abs(stubs[0].top-stubs[1].top)<18)continue;
    const west=left[0].l,east=right[0].r;
    const remove=new Set([...skew,...cross,...stubs,...left].map(q=>q.t));
    if(ts.some(t=>!remove.has(t.t)&&t!==right[0]&&t.r>west+2&&t.l<east-1&&t.top<22&&t.end> -22)||
       fixed.some(q=>{const t=bounds(q);return t.r>west-1&&t.l<east-1&&t.top<23&&t.end> -23;}))continue;
    const ends=stubs.map(t=>{
      const y=peak(t.top-1,t.top+1,i=>row(west+6,west+13,i),155);
      const sign=y> -10?1:-1;
      const x=peak(west+3,west+7,i=>col(i,y+sign,y+sign*8),100);
      const radius=peak(8.5,11.5,r=>mean(u=>{
        const a=.1+u*1.35;
        return max(...[-.4,0,.4].map(v=>ink(x+(r+v)*Math.sin(a),y+sign*(r+v)*Math.cos(a))));
      }),130);
      return {x,y,r:x+radius};
    });
    if(!ends.every(t=>Number.isFinite(t.x+t.r+t.y))||abs(ends[0].x-ends[1].x)>1)continue;
    const bottom=peak(16,21,y=>min(row(west+2,east-4,y),row(west+2,east-4,y+2)),115);
    const pocket=peak(-17,-13,y=>row(west-1.6,west+1.6,y)-row(west-1.6,west+1.6,y+2),50);
    const start=pocket+1.5;
    const stop=peak(-6,-3,y=>row(west-1.6,west+1.6,y)-row(west-1.6,west+1.6,y-1.5),55);
    if(!Number.isFinite(bottom+start+stop)||stop-start<8||col(east,2,bottom)<110||
       col(west,start+1,stop-1)<90||col(west-2.2,start+2,stop-2)>80||
       col(west+1.7,start+2,stop-2)>80)continue;
    const seat=bottom+1,slide=line(west,start,west,stop,1.8);
    const lower=right[0].t,joint=local(lower.a).y<local(lower.b).y?lower.b:lower.a;
    return {...level,structuralWalls:[...walls.filter(q=>!remove.has(q)&&q!==lower),
      line(west,left[0].top,west,start),line(west,stop,west,seat),line(west,seat,east,seat,4),
      {...line(east,-2,east,seat),b:joint,widthPct:lower.widthPct},
      ...ends.flatMap(t=>[line(west,t.y,t.x,t.y),line(t.r,t.y,east,t.y)])],
      doors:[...level.doors??[],...ends.map(t=>line(t.x,t.y,t.r,t.y))],
      slidingAccess:[...level.slidingAccess??[],slide],thresholds:[...level.thresholds??[],slide]};
  }
  return level;
}
